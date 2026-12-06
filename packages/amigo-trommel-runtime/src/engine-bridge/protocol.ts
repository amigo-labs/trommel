/** Messages between the main thread and the AudioWorklet processor. */

import type { ParamValue } from '../types/voice.js';

export type MainToWorklet =
  | { type: 'load_sample'; requestId: number; key: string; bytes: ArrayBuffer }
  | { type: 'load_voice'; requestId: number; id: string; definition: string }
  | { type: 'unload_voice'; id: string }
  | {
      type: 'trigger';
      voiceId: string;
      instanceId: number;
      /** JSON of the trigger params. */
      params: string;
      /** AudioContext time in seconds; omitted = as soon as possible. */
      time?: number;
    }
  | { type: 'release'; instanceId: number; time?: number }
  | { type: 'stop'; instanceId: number }
  | { type: 'stop_all' }
  | { type: 'set_param'; instanceId: number; name: string; value: ParamValue }
  | { type: 'set_track'; trackId: string; gain?: number; pan?: number; mute?: boolean; solo?: boolean }
  | { type: 'set_master_gain'; gain: number }
  | { type: 'apply_mixer'; requestId: number; config: string }
  | { type: 'set_tempo'; bpm: number }
  | { type: 'set_interpolation'; quality: string };

export type WorkletToMain =
  | { type: 'ready' }
  | { type: 'ack'; requestId: number }
  | { type: 'error'; requestId?: number; message: string }
  | { type: 'meter'; peakLeft: number; peakRight: number; activeInstances: number };

/** The subset of the wasm-bindgen `WebAudioEngine` used by the worklet. */
export interface WasmEngineLike {
  load_sample(key: string, bytes: Uint8Array): void;
  load_voice_json(id: string, json: string): void;
  unload_voice(id: string): void;
  trigger_with_id(voiceId: string, paramsJson: string, instanceId: number): void;
  schedule_trigger(frame: number, voiceId: string, paramsJson: string, instanceId: number): void;
  schedule_release(frame: number, instanceId: number): void;
  release(instanceId: number): void;
  stop(instanceId: number): void;
  stop_all(): void;
  set_instance_param(instanceId: number, name: string, valueJson: string): void;
  set_track_gain(trackId: string, gain: number): void;
  set_track_pan(trackId: string, pan: number): void;
  set_track_mute(trackId: string, mute: boolean): void;
  set_track_solo(trackId: string, solo: boolean): void;
  set_master_gain(gain: number): void;
  apply_mixer_json(json: string): void;
  set_tempo(bpm: number): void;
  set_interpolation(quality: string): void;
  process_planar(left: Float32Array, right: Float32Array): void;
  current_frame(): number;
  active_instances(): number;
}
