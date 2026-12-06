import type { AudioEngine, AudioEngineConfig, EngineMeter, Interpolation, TrackSettings } from '../types/engine.js';
import type { InstanceId, MixerConfig, ParamValue, Voice, VoiceDefinition, VoiceTriggerParams } from '../types/voice.js';
import { bindVoice, isVoice } from '../voice/define-voice.js';
import { serializeVoiceDefinition } from '../voice/serialize.js';

export const DEFAULT_SAMPLE_RATE = 48000;
export const DEFAULT_BUFFER_SIZE = 128;

/** Shared bookkeeping of all engine bridges (ids, voice binding, meters). */
export abstract class BaseAudioEngine implements AudioEngine {
  abstract readonly sampleRate: number;
  abstract readonly currentTime: number;
  #nextInstanceId = 1;
  readonly #meterListeners = new Set<(meter: EngineMeter) => void>();

  protected allocateInstanceId(): InstanceId {
    return this.#nextInstanceId++;
  }

  protected emitMeter(meter: EngineMeter): void {
    for (const listener of this.#meterListeners) listener(meter);
  }

  onMeter(listener: (meter: EngineMeter) => void): () => void {
    this.#meterListeners.add(listener);
    return () => this.#meterListeners.delete(listener);
  }

  async loadVoice<TParams extends string>(id: string, voice: Voice<TParams> | VoiceDefinition<TParams>): Promise<void> {
    await this.loadVoiceJson(id, serializeVoiceDefinition(voice));
    if (isVoice(voice)) bindVoice(voice, this, id);
  }

  protected abstract loadVoiceJson(id: string, json: string): Promise<void>;
  abstract loadSample(key: string, bytes: ArrayBuffer | Uint8Array): Promise<void>;
  abstract unloadVoice(id: string): void;
  abstract trigger(voiceId: string, params?: VoiceTriggerParams, time?: number): InstanceId;
  abstract release(instanceId: InstanceId, time?: number): void;
  abstract stop(instanceId: InstanceId): void;
  abstract stopAll(): void;
  abstract setInstanceParam(instanceId: InstanceId, name: string, value: ParamValue): void;
  abstract setTrack(trackId: string, settings: TrackSettings): void;
  abstract setMasterGain(gain: number): void;
  abstract applyMixer(config: MixerConfig): Promise<void>;
  abstract setTempo(bpm: number): void;
  abstract setInterpolation(quality: Interpolation): void;
  abstract close(): Promise<void>;
}

export function resolveConfig(config: AudioEngineConfig = {}): Required<AudioEngineConfig> {
  return {
    sampleRate: config.sampleRate ?? DEFAULT_SAMPLE_RATE,
    bufferSize: config.bufferSize ?? DEFAULT_BUFFER_SIZE,
  };
}

/** Copies bytes into a standalone ArrayBuffer (transferable). */
export function toArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes.slice(0);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
