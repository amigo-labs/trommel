import { describe, expect, it } from 'vitest';
import {
  bitcrusher,
  chorus,
  compressor,
  limiter,
  defineVoice,
  delay,
  deserializeVoiceDefinition,
  distortion,
  envelope,
  eq3,
  filter,
  lfo,
  reverb,
  sample,
  serializeVoiceDefinition,
  VoiceDefinitionError,
  AudioEngineError,
} from '../src/index.js';

describe('sample()', () => {
  it('fills defaults', () => {
    expect(sample({ file: 'kick.wav' })).toEqual({
      kind: 'sample',
      file: 'kick.wav',
      rootNote: 'C4',
      loop: false,
      startOffset: 0,
      reverse: false,
      detune: 0,
    });
  });

  it('validates', () => {
    expect(() => sample({ file: '' })).toThrow(VoiceDefinitionError);
    expect(() => sample({ file: 'a.wav', detune: 200 })).toThrow(/source.detune/);
    expect(() => sample({ file: 'a.wav', rootNote: 'H4' as 'C4' })).toThrow(/invalid note/);
    expect(() => sample({ file: 'a.wav', loopStart: 2, loopEnd: 1 })).toThrow(/loopEnd/);
  });
});

describe('modulation, filter and fx builders', () => {
  it('produce tagged plain data with defaults', () => {
    expect(envelope({ target: 'amp', attack: 0, decay: 0.3, sustain: 0, release: 0.1 })).toEqual({
      kind: 'envelope',
      target: 'amp',
      attack: 0,
      decay: 0.3,
      sustain: 0,
      release: 0.1,
      amount: 1,
      curve: 'exp',
    });
    expect(lfo({ target: 'filter.cutoff', waveform: 'sine', rate: 2, amount: 0.5 })).toMatchObject({
      kind: 'lfo',
      phase: 0,
      sync: 'free',
    });
    expect(filter({ type: 'lowpass', cutoff: 800 })).toEqual({ type: 'lowpass', cutoff: 800, resonance: 0, drive: 0 });
    expect(distortion({ drive: 0.2 })).toEqual({ kind: 'distortion', type: 'soft', drive: 0.2, mix: 1 });
    expect(delay({ time: '1/8', feedback: 0.3, mix: 0.2 })).toMatchObject({ kind: 'delay', pingPong: false });
    expect(reverb()).toEqual({ kind: 'reverb', type: 'plate', size: 0.5, decay: 1.5, mix: 0.3 });
    expect(chorus({ rate: 1, depth: 0.5, mix: 0.5 }).kind).toBe('chorus');
    expect(bitcrusher({ bits: 8, sampleRate: 11025 }).mix).toBe(1);
    expect(eq3({ low: 3, mid: 0, high: -3 })).toMatchObject({ lowFreq: 250, highFreq: 4000 });
    expect(compressor()).toEqual({ kind: 'compressor', threshold: -18, ratio: 4, attack: 0.01, release: 0.1, makeup: 0 });
    expect(limiter()).toEqual({ kind: 'limiter', ceiling: -0.3, release: 0.05 });
    expect(() => limiter({ ceiling: 3 })).toThrow(/ceiling/);
  });

  it('reject out-of-range values', () => {
    expect(() => envelope({ target: 'amp', attack: -1, decay: 0, sustain: 0, release: 0 })).toThrow(/attack/);
    expect(() => filter({ type: 'lowpass', resonance: 2 })).toThrow(/resonance/);
    expect(() => delay({ time: '1/0', feedback: 0.3, mix: 0.2 })).toThrow(/beat notation/);
    expect(() => delay({ time: 0.1, feedback: 1.5, mix: 0.2 })).toThrow(/feedback/);
    expect(() => bitcrusher({ bits: 0, sampleRate: 8000 })).toThrow(/bits/);
    expect(() => eq3({ low: 0, mid: 0, high: 0, lowFreq: 5000, highFreq: 1000 })).toThrow(/highFreq/);
  });
});

describe('defineVoice()', () => {
  const kick = defineVoice({
    source: sample({ file: '../samples/kick-808.wav', rootNote: 'C2' }),
    modulation: [envelope({ target: 'amp', attack: 0, decay: 0.3, sustain: 0, release: 0.1 })],
    filter: filter({ type: 'lowpass', cutoff: 800, resonance: 0.3 }),
    fx: [distortion({ drive: 0.2 })],
    externalParams: ['pitch', 'punch'],
  });

  it('normalizes the definition', () => {
    expect(kick.__voiceId).toBe('');
    expect(kick.__voiceDefinition.polyphony).toBe('mono');
    expect(kick.__voiceDefinition.externalParams).toEqual(['pitch', 'punch']);
  });

  it('omits empty optional sections', () => {
    const v = defineVoice({ source: sample({ file: 'a.wav' }), fx: [], modulation: [] });
    expect(Object.keys(v.__voiceDefinition).sort()).toEqual(['polyphony', 'source']);
  });

  it('serializes losslessly', () => {
    const json = serializeVoiceDefinition(kick);
    expect(deserializeVoiceDefinition(json)).toEqual(kick.__voiceDefinition);
    expect(() => deserializeVoiceDefinition('{"foo":1}')).toThrow(VoiceDefinitionError);
  });

  it('validates params, bindings and polyphony', () => {
    const source = sample({ file: 'a.wav' });
    expect(() => defineVoice({ source, externalParams: ['a', 'a'] })).toThrow(/duplicate/);
    expect(() => defineVoice({ source, polyphony: { poly: 0 } })).toThrow(/polyphony.poly/);
    expect(defineVoice({ source, polyphony: { poly: 4 } }).__voiceDefinition.polyphony).toEqual({
      poly: 4,
      stealing: 'oldest',
    });
    expect(() =>
      defineVoice({
        source,
        externalParams: ['surface'],
        paramBindings: {
          surface: { type: 'enum', values: ['grass'], bindings: [{ when: 'stone', set: { 'filter.cutoff': 1 } }] },
        },
      }),
    ).toThrow(/stone/);
  });

  it('cannot trigger before being loaded', () => {
    expect(() => kick.trigger()).toThrow(AudioEngineError);
  });
});
