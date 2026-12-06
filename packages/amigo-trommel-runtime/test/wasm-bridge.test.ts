import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WorkletCore } from '../src/engine-bridge/worklet/core.js';
import type { WorkletToMain } from '../src/engine-bridge/protocol.js';
import {
  AudioEngineError,
  VoiceLoadError,
  WebAudioEngine,
  defineVoice,
  delay,
  distortion,
  envelope,
  filter,
  lfo,
  limiter,
  reverb,
  sample,
  serializeVoiceDefinition,
} from '../src/index.js';
import { Utf8Decoder, Utf8Encoder } from '../src/engine-bridge/worklet/polyfill.js';
import { fixture, installFakeWebAudio, newWasmEngine, renderPeak } from './helpers.js';

const kick = defineVoice({
  source: sample({ file: 'kick-808.wav' }),
  modulation: [envelope({ target: 'amp', attack: 0, decay: 0.3, sustain: 0, release: 0.1 })],
  externalParams: ['punch'],
});

function coreWithLog(): { core: WorkletCore; log: WorkletToMain[] } {
  const log: WorkletToMain[] = [];
  const core = new WorkletCore(newWasmEngine(), (m) => log.push(m), 48000);
  return { core, log };
}

describe('WorkletCore with the real WASM engine', () => {
  it('loads TS-defined voices and renders them', () => {
    const { core, log } = coreWithLog();
    core.handle({ type: 'load_sample', requestId: 1, key: 'kick-808.wav', bytes: fixture('kick-808.wav').buffer as ArrayBuffer });
    core.handle({ type: 'load_voice', requestId: 2, id: 'kick', definition: serializeVoiceDefinition(kick) });
    expect(log).toEqual([
      { type: 'ack', requestId: 1 },
      { type: 'ack', requestId: 2 },
    ]);
    expect(renderPeak(core, 4)).toBe(0);
    core.handle({ type: 'trigger', voiceId: 'kick', instanceId: 1, params: '{"velocity":0.8,"punch":0.5}' });
    expect(renderPeak(core, 20)).toBeGreaterThan(0.1);
  });

  it('reports errors with the request id', () => {
    const { core, log } = coreWithLog();
    core.handle({ type: 'load_voice', requestId: 7, id: 'kick', definition: serializeVoiceDefinition(kick) });
    expect(log[0]).toMatchObject({ type: 'error', requestId: 7 });
    expect((log[0] as { message: string }).message).toMatch(/not loaded/);
    core.handle({ type: 'trigger', voiceId: 'nope', instanceId: 1, params: '{}' });
    expect(log[1]).toMatchObject({ type: 'error', requestId: undefined });
  });

  it('schedules triggers by context time', () => {
    const { core } = coreWithLog();
    core.handle({ type: 'load_sample', requestId: 1, key: 'kick-808.wav', bytes: fixture('kick-808.wav').buffer as ArrayBuffer });
    core.handle({ type: 'load_voice', requestId: 2, id: 'kick', definition: serializeVoiceDefinition(kick) });
    // Worklet clock starts at context frame 48000 (t = 1 s).
    expect(renderPeak(core, 1, 48000)).toBe(0);
    core.handle({ type: 'trigger', voiceId: 'kick', instanceId: 5, params: '{}', time: 1.1 });
    // 0.1 s = 4800 frames = 37.5 blocks of silence first.
    expect(renderPeak(core, 36, 48128)).toBe(0);
    expect(renderPeak(core, 10, 48128 + 36 * 128)).toBeGreaterThan(0.1);
  });

  it('applies track settings and sends meters', () => {
    const { core, log } = coreWithLog();
    core.handle({ type: 'load_sample', requestId: 1, key: 'kick-808.wav', bytes: fixture('kick-808.wav').buffer as ArrayBuffer });
    core.handle({ type: 'load_voice', requestId: 2, id: 'kick', definition: serializeVoiceDefinition(kick) });
    core.handle({ type: 'set_track', trackId: 'kick', mute: true });
    core.handle({ type: 'trigger', voiceId: 'kick', instanceId: 1, params: '{}' });
    expect(renderPeak(core, 20)).toBe(0);
    expect(log.some((m) => m.type === 'meter' && m.activeInstances === 1)).toBe(true);
  });
});

describe('voices with modulation, filter and FX through WASM', () => {
  it('render and honour mixer config', () => {
    const lead = defineVoice({
      source: sample({ file: 'kick-808.wav', loop: true }),
      modulation: [
        envelope({ target: 'amp', attack: 0.01, decay: 0.1, sustain: 0.5, release: 0.2 }),
        lfo({ target: 'filter.cutoff', waveform: 'sine', rate: 4, amount: 1 }),
      ],
      filter: filter({ type: 'lowpass', cutoff: 1200, resonance: 0.4 }),
      fx: [distortion({ drive: 0.3 }), delay({ time: '1/8', feedback: 0.3, mix: 0.2 }), reverb()],
    });
    const { core, log } = coreWithLog();
    core.handle({ type: 'load_sample', requestId: 1, key: 'kick-808.wav', bytes: fixture('kick-808.wav').buffer as ArrayBuffer });
    core.handle({ type: 'load_voice', requestId: 2, id: 'lead', definition: serializeVoiceDefinition(lead) });
    core.handle({
      type: 'apply_mixer',
      requestId: 3,
      config: JSON.stringify({ busses: { verb: { fx: [reverb({ mix: 1 })] } }, master: { fx: [limiter({ ceiling: -6 })] } }),
    });
    core.handle({ type: 'set_tempo', bpm: 140 });
    core.handle({ type: 'set_interpolation', quality: 'sinc' });
    expect(log.map((m) => m.type)).toEqual(['ack', 'ack', 'ack']);
    core.handle({ type: 'trigger', voiceId: 'lead', instanceId: 1, params: '{}' });
    const peak = renderPeak(core, 40);
    expect(peak).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(0.5013);
    core.handle({ type: 'apply_mixer', requestId: 4, config: '{"master":{"fx":[{"kind":"limiter","ceiling":9}]}}' });
    expect(log.at(-1)).toMatchObject({ type: 'error', requestId: 4 });
  });
});

describe('WebAudioEngine (fake AudioContext, real worklet core)', () => {
  let fake: ReturnType<typeof installFakeWebAudio>;
  beforeAll(() => {
    fake = installFakeWebAudio();
  });
  afterAll(() => fake.restore());

  it('loads voices, binds them and triggers through the voice object', async () => {
    const wasm = new WebAssembly.Module(minimalModule());
    const engine = await WebAudioEngine.create({ sampleRate: 48000, workletUrl: 'x', wasm });
    await engine.loadSample('kick-808.wav', fixture('kick-808.wav'));
    await engine.loadVoice('kick', kick);
    expect(kick.__voiceId).toBe('kick');

    const node = kick.trigger({ velocity: 0.9, punch: 1 });
    expect(node.voiceId).toBe('kick');
    expect(node.instanceId).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    const core = fake.cores.at(-1);
    expect(core).toBeDefined();
    expect(renderPeak(core as WorkletCore, 10)).toBeGreaterThan(0.1);
    node.release();
    kick.release();
    await engine.close();
  });

  it('rejects voices with missing samples as VoiceLoadError', async () => {
    const engine = await WebAudioEngine.create({ workletUrl: 'x', wasm: new WebAssembly.Module(minimalModule()) });
    await expect(engine.loadVoice('kick', kick)).rejects.toBeInstanceOf(VoiceLoadError);
    await expect(engine.loadSample('broken.wav', new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(
      AudioEngineError,
    );
    await engine.close();
  });
});

describe('worklet TextEncoder/TextDecoder polyfill', () => {
  it('round-trips UTF-8 like the platform implementation', () => {
    const text = 'kick – drum 🥁 ä';
    const encoded = new Utf8Encoder().encode(text);
    expect(Array.from(encoded)).toEqual(Array.from(new TextEncoder().encode(text)));
    expect(new Utf8Decoder().decode(encoded)).toBe(text);
  });
});

/** The smallest valid WASM module (only used as an opaque handle). */
function minimalModule(): ArrayBuffer {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]).buffer;
}
