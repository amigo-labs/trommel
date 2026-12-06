import type { AudioEngineConfig, Interpolation, TrackSettings } from '../types/engine.js';
import { AudioEngineError, VoiceLoadError } from '../types/errors.js';
import type { InstanceId, MixerConfig, ParamValue, VoiceTriggerParams } from '../types/voice.js';
import { BaseAudioEngine } from './base.js';
import type { MainToWorklet } from './protocol.js';

/** Engine messages without the ones that carry bytes or request ids. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type IpcMessage = DistributiveOmit<Exclude<MainToWorklet, { type: 'load_sample' }>, 'requestId'>;

/** State pushed by the native host (about 30 times per second). */
export interface NativeAudioUpdate {
  peakLeft: number;
  peakRight: number;
  activeInstances: number;
  /** Engine frames rendered so far (the engine clock). */
  frame: number;
  sampleRate: number;
  /** Bumped when the native engine was recreated and must be reloaded. */
  generation: number;
  running: boolean;
  device: string | null;
  error: string | null;
  /** Errors from the audio thread since the last update. */
  errors: string[];
}

/** How the engine reaches the native host (Tauri commands and events). */
export interface AudioIpcTransport {
  /** Sends one engine message; rejects when the host refuses it. */
  send(message: IpcMessage): Promise<void>;
  loadSample(key: string, bytes: Uint8Array): Promise<void>;
  /** Subscribes to host updates; returns an unsubscribe function. */
  subscribe(listener: (update: NativeAudioUpdate) => void): () => void;
  /** Current host status (sample rate and generation at start). */
  status(): Promise<Pick<NativeAudioUpdate, 'sampleRate' | 'generation' | 'running' | 'device' | 'error'>>;
}

const now = (): number => (typeof performance === 'undefined' ? Date.now() : performance.now());

/**
 * Engine whose DSP runs natively (desktop app): messages go over IPC to
 * `amigo-trommel-native-audio`. The engine clock is extrapolated from the
 * host's frame counter. Everything loaded is remembered and sent again when
 * the host recreates its engine (e.g. an output device with another sample
 * rate), so callers never notice.
 */
export class IpcAudioEngine extends BaseAudioEngine {
  #sampleRate: number;
  #generation: number;
  #clock = { frame: 0, at: now() };
  #lastTime = 0;
  #status: Omit<NativeAudioUpdate, 'errors' | 'peakLeft' | 'peakRight' | 'activeInstances' | 'frame'>;
  readonly #unsubscribe: () => void;
  readonly #statusListeners = new Set<(status: IpcAudioEngine['status']) => void>();
  // Replay log.
  readonly #samples = new Map<string, Uint8Array>();
  readonly #voices = new Map<string, string>();
  readonly #tracks = new Map<string, TrackSettings>();
  #mixer: string | undefined;
  #tempo: number | undefined;
  #masterGain: number | undefined;
  #interpolation: Interpolation | undefined;

  private constructor(
    private readonly transport: AudioIpcTransport,
    status: Awaited<ReturnType<AudioIpcTransport['status']>>,
  ) {
    super();
    this.#sampleRate = status.sampleRate;
    this.#generation = status.generation;
    this.#status = { ...status };
    this.#unsubscribe = transport.subscribe((u) => this.#onUpdate(u));
  }

  static async create(transport: AudioIpcTransport, _config: AudioEngineConfig = {}): Promise<IpcAudioEngine> {
    return new IpcAudioEngine(transport, await transport.status());
  }

  get sampleRate(): number {
    return this.#sampleRate;
  }

  /** Engine clock in seconds (monotonic). */
  get currentTime(): number {
    const t = this.#clock.frame / this.#sampleRate + (this.#status.running ? (now() - this.#clock.at) / 1000 : 0);
    this.#lastTime = Math.max(this.#lastTime, t);
    return this.#lastTime;
  }

  /** Output device state, for a status indicator. */
  get status(): { running: boolean; device: string | null; error: string | null; sampleRate: number } {
    const { running, device, error, sampleRate } = this.#status;
    return { running, device, error, sampleRate };
  }

  onStatus(listener: (status: IpcAudioEngine['status']) => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  #onUpdate(u: NativeAudioUpdate): void {
    const changed =
      u.running !== this.#status.running || u.device !== this.#status.device || u.error !== this.#status.error;
    this.#status = { sampleRate: u.sampleRate, generation: u.generation, running: u.running, device: u.device, error: u.error };
    if (u.generation !== this.#generation) {
      this.#generation = u.generation;
      this.#sampleRate = u.sampleRate;
      this.#lastTime = 0;
      void this.#replay();
    }
    this.#clock = { frame: u.frame, at: now() };
    for (const e of u.errors) console.warn(`[amigo-trommel] ${e}`);
    this.emitMeter({ peakLeft: u.peakLeft, peakRight: u.peakRight, activeInstances: u.activeInstances });
    if (changed) for (const l of this.#statusListeners) l(this.status);
  }

  async #replay(): Promise<void> {
    try {
      for (const [key, bytes] of this.#samples) await this.transport.loadSample(key, bytes);
      for (const [id, definition] of this.#voices) await this.transport.send({ type: 'load_voice', id, definition });
      if (this.#mixer !== undefined) await this.transport.send({ type: 'apply_mixer', config: this.#mixer });
      for (const [trackId, s] of this.#tracks) await this.transport.send({ type: 'set_track', trackId, ...s });
      if (this.#tempo !== undefined) await this.transport.send({ type: 'set_tempo', bpm: this.#tempo });
      if (this.#masterGain !== undefined) await this.transport.send({ type: 'set_master_gain', gain: this.#masterGain });
      if (this.#interpolation !== undefined)
        await this.transport.send({ type: 'set_interpolation', quality: this.#interpolation });
    } catch (err) {
      console.warn('[amigo-trommel] reloading the native engine failed', err);
    }
  }

  #fire(message: IpcMessage): void {
    this.transport.send(message).catch((err: unknown) => console.warn(`[amigo-trommel] ${String(err)}`));
  }

  async loadSample(key: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
    const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
    try {
      await this.transport.loadSample(key, copy);
    } catch (err) {
      throw new AudioEngineError(String(err));
    }
    this.#samples.set(key, copy);
  }

  protected async loadVoiceJson(id: string, json: string): Promise<void> {
    try {
      await this.transport.send({ type: 'load_voice', id, definition: json });
    } catch (err) {
      throw new VoiceLoadError(id, String(err));
    }
    this.#voices.set(id, json);
  }

  unloadVoice(id: string): void {
    this.#voices.delete(id);
    this.#fire({ type: 'unload_voice', id });
  }

  trigger(voiceId: string, params: VoiceTriggerParams = {}, time?: number): InstanceId {
    const instanceId = this.allocateInstanceId();
    this.#fire({ type: 'trigger', voiceId, instanceId, params: JSON.stringify(params), time });
    return instanceId;
  }

  release(instanceId: InstanceId, time?: number): void {
    this.#fire({ type: 'release', instanceId, time });
  }

  stop(instanceId: InstanceId): void {
    this.#fire({ type: 'stop', instanceId });
  }

  stopAll(): void {
    this.#fire({ type: 'stop_all' });
  }

  setInstanceParam(instanceId: InstanceId, name: string, value: ParamValue): void {
    this.#fire({ type: 'set_param', instanceId, name, value });
  }

  setTrack(trackId: string, settings: TrackSettings): void {
    this.#tracks.set(trackId, { ...this.#tracks.get(trackId), ...settings });
    this.#fire({ type: 'set_track', trackId, ...settings });
  }

  setMasterGain(gain: number): void {
    this.#masterGain = gain;
    this.#fire({ type: 'set_master_gain', gain });
  }

  async applyMixer(config: MixerConfig): Promise<void> {
    const json = JSON.stringify(config);
    try {
      await this.transport.send({ type: 'apply_mixer', config: json });
    } catch (err) {
      throw new AudioEngineError(String(err));
    }
    this.#mixer = json;
  }

  setTempo(bpm: number): void {
    this.#tempo = bpm;
    this.#fire({ type: 'set_tempo', bpm });
  }

  setInterpolation(quality: Interpolation): void {
    this.#interpolation = quality;
    this.#fire({ type: 'set_interpolation', quality });
  }

  async close(): Promise<void> {
    this.#unsubscribe();
    this.#statusListeners.clear();
    await this.transport.send({ type: 'stop_all' }).catch(() => undefined);
  }
}
