import { note, s, stack } from '@strudel/core';
import { describe, expect, it } from 'vitest';
import {
  defineVoice,
  definePattern,
  hapToTrigger,
  initStrudel,
  noteToMidi,
  PatternPlayer,
  patternDefinitionOf,
  patternToEventStream,
  queryEvents,
  sample,
  serializeVoiceDefinition,
  voicePool,
  type AudioEngine,
  type VoiceDefinition,
} from '../src/index.js';
import { newWasmEngine, fixture } from './helpers.js';

initStrudel();

const voices: Record<string, VoiceDefinition> = {
  kick: defineVoice({ source: sample({ file: 'kick-808.wav' }) }).__voiceDefinition,
  snare: defineVoice({ source: sample({ file: 'snare.wav' }) }).__voiceDefinition,
  bass: defineVoice({ source: sample({ file: 'kick-808.wav', rootNote: 'C2' }), externalParams: ['cutoff'] })
    .__voiceDefinition,
};
const pool = voicePool(voices);

describe('notes', () => {
  it('converts names to MIDI like the Rust core', () => {
    expect(noteToMidi('C4')).toBe(60);
    expect(noteToMidi('c2')).toBe(36);
    expect(noteToMidi('f#2')).toBe(42);
    expect(noteToMidi('eb3')).toBe(51);
    expect(noteToMidi('a')).toBe(57);
    expect(noteToMidi('x9')).toBeUndefined();
  });
});

describe('Strudel output target', () => {
  it('maps hap values to voice triggers', () => {
    expect(hapToTrigger({ s: 'bd' }, pool)).toEqual({ voice: 'kick', params: {} });
    expect(hapToTrigger({ s: 'snare', gain: 0.5, velocity: 0.5, pan: 1 }, pool)).toEqual({
      voice: 'snare',
      params: { velocity: 0.25, pan: 1 },
    });
    expect(hapToTrigger({ s: 'bass', note: 'e2', cutoff: 0.7, other: 1 }, pool)).toEqual({
      voice: 'bass',
      params: { pitch: 4, cutoff: 0.7 },
    });
    expect(hapToTrigger({ s: 'hh' }, pool)).toBeUndefined();
    expect(hapToTrigger(42, pool)).toBeUndefined();
  });

  it('evaluates a pattern into timed events', () => {
    const def = definePattern({ pattern: stack(s('bd*4').gain(0.8), s('~ sd ~ sd'), s('hh*8')), tempo: 120 })
      .__patternDefinition;
    const unknown = new Set<string>();
    const events = queryEvents(def, 0, 1, pool, unknown);
    expect(unknown).toEqual(new Set(['hh']));
    expect(events.map((e) => [e.time, e.voice, e.duration])).toEqual([
      [0, 'kick', 0.5],
      [0.5, 'kick', 0.5],
      [0.5, 'snare', 0.5],
      [1, 'kick', 0.5],
      [1.5, 'kick', 0.5],
      [1.5, 'snare', 0.5],
    ]);
    expect(events[0]?.params).toEqual({ velocity: 0.8 });
  });

  it('pre-evaluates static event streams and probabilities deterministically', () => {
    const def = { pattern: stack(s('bd? sd? bd? sd?'), note('c2 g2').s('bass').slow(2)), tempo: 90 };
    const a = patternToEventStream(def, pool, 4);
    const b = patternToEventStream(def, pool, 4);
    expect(a).toEqual(b);
    expect(a.tempo).toBe(90);
    expect(a.duration).toBeCloseTo((4 * 240) / 90);
    expect(a.events.filter((e) => e.voice === 'bass').map((e) => e.params.pitch)).toEqual([0, 7, 0, 7]);
    const drums = a.events.filter((e) => e.voice !== 'bass').length;
    expect(drums).toBeGreaterThan(0);
    expect(drums).toBeLessThan(16);
  });

  it('applies swing to off-beat sixteenths', () => {
    const straight = queryEvents({ pattern: s('bd*16'), tempo: 120 }, 0, 1, pool).map((e) => e.time);
    const swung = queryEvents({ pattern: s('bd*16'), tempo: 120, swing: 1 }, 0, 1, pool).map((e) => e.time);
    expect(swung[0]).toBe(straight[0]);
    expect(swung[1]! - straight[1]!).toBeCloseTo(0.125 / 3);
    expect(swung[2]).toBe(straight[2]);
  });

  it('accepts bare Strudel patterns and validates definitions', () => {
    expect(patternDefinitionOf(s('bd'))?.tempo).toBe(120);
    expect(patternDefinitionOf(42)).toBeUndefined();
    expect(() => definePattern({ pattern: 'bd' as never })).toThrow(/Strudel pattern/);
    expect(() => definePattern({ pattern: s('bd'), swing: 2 })).toThrow(/swing/);
  });
});

/** Engine fake with a controllable clock. */
function fakeEngine() {
  const calls: unknown[][] = [];
  let next = 1;
  const engine = {
    sampleRate: 48000,
    currentTime: 10,
    trigger: (voice: string, params: unknown, time?: number) => {
      calls.push(['trigger', voice, params, time]);
      return next++;
    },
    release: (id: number, time?: number) => void calls.push(['release', id, time]),
    stopAll: () => void calls.push(['stopAll']),
    setTempo: (bpm: number) => void calls.push(['tempo', bpm]),
    applyMixer: async () => void calls.push(['mixer']),
  };
  return { engine: engine as unknown as AudioEngine & { currentTime: number }, calls, raw: engine };
}

describe('PatternPlayer', () => {
  it('schedules with lookahead and keeps position across pattern changes', async () => {
    const { engine, calls, raw } = fakeEngine();
    const unknown: string[] = [];
    const player = new PatternPlayer(engine, pool, { interval: 0, onUnknownSound: (s) => unknown.push(s) });
    await player.play({ pattern: s('bd*4 hh'), tempo: 120, mixer: { master: { gain: 0.5 } } });
    expect(calls.slice(0, 2)).toEqual([['tempo', 120], ['mixer']]);
    // "bd*4 hh": four kicks in the first half of each 2 s cycle.
    // start = 10.05, lookahead 0.1 → only the first kick.
    expect(calls.filter((c) => c[0] === 'trigger').map((c) => c[3])).toEqual([10.05]);
    raw.currentTime = 11.0;
    player.tick();
    const kicks = calls.filter((c) => c[0] === 'trigger').map((c) => (c[3] as number).toFixed(3));
    expect(kicks).toEqual(['10.050', '10.300', '10.550', '10.800']);
    expect(unknown).toEqual(['hh']);
    expect(player.currentCycle).toBeCloseTo((11 - 10.05) / 2);

    await player.update({ pattern: s('sd'), tempo: 240 });
    raw.currentTime = 11.5;
    player.tick();
    expect(calls.some((c) => c[0] === 'trigger' && c[1] === 'snare')).toBe(true);
    player.stop();
    expect(calls.at(-1)).toEqual(['stopAll']);
    expect(player.playing).toBe(false);
  });
});

describe('pattern → WASM engine', () => {
  it('renders a pattern through the Rust core', () => {
    const engine = newWasmEngine(48000, 128);
    engine.load_sample('kick-808.wav', fixture('kick-808.wav'));
    engine.load_sample('snare.wav', fixture('snare.wav'));
    engine.load_voice_json('kick', serializeVoiceDefinition(voices.kick!));
    engine.load_voice_json('snare', serializeVoiceDefinition(voices.snare!));
    const stream = patternToEventStream({ pattern: stack(s('bd*2'), s('~ sd')), tempo: 120 }, pool, 1);
    stream.events.forEach((e, i) =>
      engine.schedule_trigger(Math.round(e.time * 48000), e.voice, JSON.stringify(e.params), i + 1),
    );
    const out = new Float32Array(Math.round(stream.duration * 48000) * 2);
    engine.process(out);
    const peakAt = (t: number) => {
      let p = 0;
      for (let i = Math.round(t * 48000) * 2; i < Math.round((t + 0.05) * 48000) * 2; i++) p = Math.max(p, Math.abs(out[i] ?? 0));
      return p;
    };
    expect(peakAt(0)).toBeGreaterThan(0.1);
    expect(peakAt(1)).toBeGreaterThan(0.1);
    expect(peakAt(1.95)).toBeLessThan(peakAt(1));
  });
});
