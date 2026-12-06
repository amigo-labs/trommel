import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NativeAudioEngine,
  VoiceLoadError,
  createAudioEngine,
  defineVoice,
  sample,
  type TrommelNativeBridge,
} from '../src/index.js';

function fakeBridge(): TrommelNativeBridge & { calls: unknown[][] } {
  const calls: unknown[][] = [];
  let next = 100;
  return {
    calls,
    sampleRate: 44100,
    currentTime: () => 1.5,
    loadSample: (...a) => void calls.push(['loadSample', ...a]),
    loadVoice: (id, json) => {
      if (id === 'bad') throw new Error('sample `x` is not loaded');
      calls.push(['loadVoice', id, JSON.parse(json)]);
    },
    unloadVoice: (...a) => void calls.push(['unloadVoice', ...a]),
    trigger: (...a) => {
      calls.push(['trigger', ...a]);
      return next++;
    },
    release: (...a) => void calls.push(['release', ...a]),
    stop: (...a) => void calls.push(['stop', ...a]),
    stopAll: () => void calls.push(['stopAll']),
    setInstanceParam: (...a) => void calls.push(['setInstanceParam', ...a]),
    setTrack: (...a) => void calls.push(['setTrack', ...a]),
    setMasterGain: (...a) => void calls.push(['setMasterGain', ...a]),
    applyMixer: (...a) => void calls.push(['applyMixer', ...a]),
    setTempo: (...a) => void calls.push(['setTempo', ...a]),
    setInterpolation: (...a) => void calls.push(['setInterpolation', ...a]),
    meter: () => JSON.stringify({ peakLeft: 0.5, peakRight: 0.25, activeInstances: 2 }),
  };
}

afterEach(() => {
  globalThis.__trommel_native__ = undefined;
});

describe('NativeAudioEngine', () => {
  it('forwards calls as JSON to the QuickJS bridge', async () => {
    const bridge = fakeBridge();
    globalThis.__trommel_native__ = bridge;
    const engine = await createAudioEngine();
    expect(engine).toBeInstanceOf(NativeAudioEngine);
    expect(engine.sampleRate).toBe(44100);
    expect(engine.currentTime).toBe(1.5);

    const hat = defineVoice({ source: sample({ file: 'hat.wav' }), externalParams: ['open'] });
    await engine.loadVoice('hat', hat);
    const node = hat.trigger({ open: true });
    expect(node.instanceId).toBe(100);
    node.setParam('open', false);
    engine.release(node.instanceId, 2);
    engine.setTrack('hat', { gain: 0.5 });

    expect(bridge.calls).toEqual([
      ['loadVoice', 'hat', hat.__voiceDefinition],
      ['trigger', 'hat', '{"open":true}', -1],
      ['setInstanceParam', 100, 'open', 'false'],
      ['release', 100, 2],
      ['setTrack', 'hat', '{"gain":0.5}'],
    ]);

    const listener = vi.fn();
    engine.onMeter(listener);
    (engine as NativeAudioEngine).pollMeter();
    expect(listener).toHaveBeenCalledWith({ peakLeft: 0.5, peakRight: 0.25, activeInstances: 2 });
  });

  it('wraps bridge failures in typed errors', async () => {
    const engine = new NativeAudioEngine(fakeBridge());
    await expect(engine.loadVoice('bad', { source: sample({ file: 'x' }) })).rejects.toBeInstanceOf(VoiceLoadError);
  });

  it('requires a bridge', () => {
    expect(() => new NativeAudioEngine(undefined)).toThrow(/native bridge/);
  });
});
