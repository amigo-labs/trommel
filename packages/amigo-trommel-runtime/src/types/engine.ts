import type { InstanceId, MixerConfig, ParamValue, Voice, VoiceDefinition, VoiceTriggerParams } from './voice.js';

/** Resampling quality of the engine. */
export type Interpolation = 'linear' | 'hermite' | 'sinc';

export interface AudioEngineConfig {
  /** Output sample rate (Hz). Default 48000. */
  sampleRate?: number;
  /** Render block size in frames. Default 128. */
  bufferSize?: number;
}

export interface TrackSettings {
  gain?: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
}

export interface EngineMeter {
  peakLeft: number;
  peakRight: number;
  activeInstances: number;
}

/**
 * Platform-independent engine API. Implemented by the browser bridge
 * (AudioWorklet + WASM) and the native bridge (QuickJS / Tauri).
 */
export interface AudioEngine {
  readonly sampleRate: number;

  /** Registers encoded audio (WAV/FLAC/OGG/MP3/AIFF) under a sample key. */
  loadSample(key: string, bytes: ArrayBuffer | Uint8Array): Promise<void>;

  /** Loads a voice. Binds `Voice` objects so `voice.trigger()` works. */
  loadVoice<TParams extends string>(
    id: string,
    voice: Voice<TParams> | VoiceDefinition<TParams>,
  ): Promise<void>;
  unloadVoice(id: string): void;

  /** Triggers a voice now. `time` (engine clock, seconds) schedules it. */
  trigger(voiceId: string, params?: VoiceTriggerParams, time?: number): InstanceId;
  release(instanceId: InstanceId, time?: number): void;
  stop(instanceId: InstanceId): void;
  stopAll(): void;
  setInstanceParam(instanceId: InstanceId, name: string, value: ParamValue): void;

  setTrack(trackId: string, settings: TrackSettings): void;
  setMasterGain(gain: number): void;
  /** Applies a mixer setup (busses, sends, track/bus/master FX). */
  applyMixer(config: MixerConfig): Promise<void>;
  /** Tempo in BPM for beat-synced delays and LFOs. */
  setTempo(bpm: number): void;
  setInterpolation(quality: Interpolation): void;

  /** Current time of the engine clock in seconds. */
  readonly currentTime: number;

  /** Subscribes to output level updates. Returns an unsubscribe function. */
  onMeter(listener: (meter: EngineMeter) => void): () => void;

  close(): Promise<void>;
}
