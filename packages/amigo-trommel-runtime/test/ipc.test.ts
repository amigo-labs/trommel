import { describe, expect, it, vi } from 'vitest';
import {
  IpcAudioEngine,
  sample,
  type AudioIpcTransport,
  type IpcMessage,
  type NativeAudioUpdate,
  type VoiceDefinition,
} from '../src/index.js';

function fakeTransport() {
  const sent: IpcMessage[] = [];
  const samples: string[] = [];
  let listener: ((u: NativeAudioUpdate) => void) | undefined;
  const transport: AudioIpcTransport = {
    send: async (m) => {
      if (m.type === 'load_voice' && m.id === 'bad') throw new Error('invalid voice');
      sent.push(m);
    },
    loadSample: async (key) => {
      samples.push(key);
    },
    subscribe: (l) => {
      listener = l;
      return () => (listener = undefined);
    },
    status: async () => ({ sampleRate: 48000, generation: 0, running: true, device: 'Speakers', error: null }),
  };
  const update = (u: Partial<NativeAudioUpdate>) =>
    listener?.({
      peakLeft: 0,
      peakRight: 0,
      activeInstances: 0,
      frame: 0,
      sampleRate: 48000,
      generation: 0,
      running: true,
      device: 'Speakers',
      error: null,
      errors: [],
      ...u,
    });
  return { transport, sent, samples, update };
}

const voice: VoiceDefinition = { source: sample({ file: 'kick.wav' }) };

describe('IpcAudioEngine', () => {
  it('sends worklet-protocol messages over IPC', async () => {
    const { transport, sent } = fakeTransport();
    const engine = await IpcAudioEngine.create(transport);
    await engine.loadVoice('kick', voice);
    const id = engine.trigger('kick', { velocity: 0.5 }, 1.5);
    engine.setTrack('kick', { gain: 0.5 });
    await Promise.resolve();
    expect(sent.map((m) => m.type)).toEqual(['load_voice', 'trigger', 'set_track']);
    expect(sent[1]).toMatchObject({ voiceId: 'kick', instanceId: id, time: 1.5, params: '{"velocity":0.5}' });
    await expect(engine.loadVoice('bad', voice)).rejects.toThrow('invalid voice');
  });

  it('extrapolates the engine clock from host frames and emits meters', async () => {
    const { transport, update } = fakeTransport();
    const engine = await IpcAudioEngine.create(transport);
    const meter = vi.fn();
    engine.onMeter(meter);
    update({ frame: 48000, peakLeft: 0.5 });
    expect(engine.currentTime).toBeGreaterThanOrEqual(1);
    expect(engine.currentTime).toBeLessThan(1.5);
    expect(meter).toHaveBeenCalledWith({ peakLeft: 0.5, peakRight: 0, activeInstances: 0 });
    // Never runs backwards.
    const t = engine.currentTime;
    update({ frame: 47000 });
    expect(engine.currentTime).toBeGreaterThanOrEqual(t);
  });

  it('reloads everything when the host recreates its engine', async () => {
    const { transport, sent, samples, update } = fakeTransport();
    const engine = await IpcAudioEngine.create(transport);
    await engine.loadSample('kick.wav', new Uint8Array([1, 2, 3]));
    await engine.loadVoice('kick', voice);
    await engine.applyMixer({ master: { gain: 0.8 } });
    engine.setTempo(128);
    sent.length = 0;
    samples.length = 0;
    update({ generation: 1, sampleRate: 44100 });
    await new Promise((r) => setTimeout(r, 0));
    expect(samples).toEqual(['kick.wav']);
    expect(sent.map((m) => m.type)).toEqual(['load_voice', 'apply_mixer', 'set_tempo']);
    expect(engine.sampleRate).toBe(44100);
  });

  it('reports device status changes', async () => {
    const { transport, update } = fakeTransport();
    const engine = await IpcAudioEngine.create(transport);
    const status = vi.fn();
    engine.onStatus(status);
    update({ running: false, device: null, error: 'no audio output device' });
    expect(status).toHaveBeenCalledWith({ running: false, device: null, error: 'no audio output device', sampleRate: 48000 });
  });
});
