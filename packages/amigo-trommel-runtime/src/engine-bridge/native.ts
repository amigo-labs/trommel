import type { AudioEngineConfig, EngineMeter, Interpolation, TrackSettings } from '../types/engine.js';
import { AudioEngineError, VoiceLoadError } from '../types/errors.js';
import type { InstanceId, MixerConfig, ParamValue, VoiceTriggerParams } from '../types/voice.js';
import { BaseAudioEngine } from './base.js';

/**
 * Functions the native host (Tauri app / amigo-engine) registers on
 * `globalThis.__trommel_native__` via rquickjs. All structured values cross
 * the boundary as JSON strings; failures throw.
 */
export interface TrommelNativeBridge {
  readonly sampleRate: number;
  currentTime(): number;
  loadSample(key: string, bytes: Uint8Array): void;
  loadVoice(id: string, definitionJson: string): void;
  unloadVoice(id: string): void;
  /** Returns the instance id. `time` < 0 means "now". */
  trigger(voiceId: string, paramsJson: string, time: number): number;
  release(instanceId: number, time: number): void;
  stop(instanceId: number): void;
  stopAll(): void;
  setInstanceParam(instanceId: number, name: string, valueJson: string): void;
  setTrack(trackId: string, settingsJson: string): void;
  setMasterGain(gain: number): void;
  applyMixer(configJson: string): void;
  setTempo(bpm: number): void;
  setInterpolation(quality: string): void;
  /** JSON of {@link EngineMeter}; optional. */
  meter?(): string;
}

declare global {
  var __trommel_native__: TrommelNativeBridge | undefined;
}

export function nativeBridge(): TrommelNativeBridge | undefined {
  return globalThis.__trommel_native__;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Engine running inside QuickJS (Tauri desktop app, amigo-engine). */
export class NativeAudioEngine extends BaseAudioEngine {
  readonly #bridge: TrommelNativeBridge;

  constructor(bridge: TrommelNativeBridge | undefined = nativeBridge(), _config: AudioEngineConfig = {}) {
    super();
    if (!bridge) throw new AudioEngineError('no native bridge (globalThis.__trommel_native__) available');
    this.#bridge = bridge;
  }

  get sampleRate(): number {
    return this.#bridge.sampleRate;
  }

  get currentTime(): number {
    return this.#bridge.currentTime();
  }

  async loadSample(key: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
    try {
      this.#bridge.loadSample(key, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    } catch (err) {
      throw new AudioEngineError(`sample "${key}": ${message(err)}`);
    }
  }

  protected async loadVoiceJson(id: string, json: string): Promise<void> {
    try {
      this.#bridge.loadVoice(id, json);
    } catch (err) {
      throw new VoiceLoadError(id, message(err));
    }
  }

  unloadVoice(id: string): void {
    this.#bridge.unloadVoice(id);
  }

  trigger(voiceId: string, params: VoiceTriggerParams = {}, time?: number): InstanceId {
    return this.#bridge.trigger(voiceId, JSON.stringify(params), time ?? -1);
  }

  release(instanceId: InstanceId, time?: number): void {
    this.#bridge.release(instanceId, time ?? -1);
  }

  stop(instanceId: InstanceId): void {
    this.#bridge.stop(instanceId);
  }

  stopAll(): void {
    this.#bridge.stopAll();
  }

  setInstanceParam(instanceId: InstanceId, name: string, value: ParamValue): void {
    this.#bridge.setInstanceParam(instanceId, name, JSON.stringify(value));
  }

  setTrack(trackId: string, settings: TrackSettings): void {
    this.#bridge.setTrack(trackId, JSON.stringify(settings));
  }

  setMasterGain(gain: number): void {
    this.#bridge.setMasterGain(gain);
  }

  async applyMixer(config: MixerConfig): Promise<void> {
    try {
      this.#bridge.applyMixer(JSON.stringify(config));
    } catch (err) {
      throw new AudioEngineError(`mixer: ${message(err)}`);
    }
  }

  setTempo(bpm: number): void {
    this.#bridge.setTempo(bpm);
  }

  setInterpolation(quality: Interpolation): void {
    this.#bridge.setInterpolation(quality);
  }

  /** Polls the native meter (hosts call this from their UI loop). */
  pollMeter(): EngineMeter | undefined {
    const json = this.#bridge.meter?.();
    if (!json) return undefined;
    const meter = JSON.parse(json) as EngineMeter;
    this.emitMeter(meter);
    return meter;
  }

  async close(): Promise<void> {
    this.#bridge.stopAll();
  }
}
