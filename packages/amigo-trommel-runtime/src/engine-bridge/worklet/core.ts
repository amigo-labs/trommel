import type { MainToWorklet, WasmEngineLike, WorkletToMain } from '../protocol.js';

/** Meter updates per second sent to the main thread. */
const METER_RATE_HZ = 30;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Platform-free heart of the AudioWorklet processor: applies main-thread
 * messages to the WASM engine and renders blocks. Kept separate from the
 * `AudioWorkletProcessor` subclass so it can be tested in Node.
 */
export class WorkletCore {
  /** `contextFrame - engineFrame`, fixed after the first block. */
  #frameOffset: number | undefined;
  #meterInterval: number;
  #meterCountdown: number;
  #peakLeft = 0;
  #peakRight = 0;

  constructor(
    private readonly engine: WasmEngineLike,
    private readonly post: (message: WorkletToMain) => void,
    private readonly sampleRate: number,
  ) {
    this.#meterInterval = Math.max(1, Math.round(sampleRate / METER_RATE_HZ));
    this.#meterCountdown = this.#meterInterval;
  }

  /** Engine frame for an AudioContext time (seconds). */
  engineFrame(time: number): number {
    const contextFrame = Math.round(time * this.sampleRate);
    const offset = this.#frameOffset ?? 0;
    return Math.max(0, contextFrame - offset);
  }

  handle(message: MainToWorklet): void {
    const e = this.engine;
    try {
      switch (message.type) {
        case 'load_sample':
          e.load_sample(message.key, new Uint8Array(message.bytes));
          this.post({ type: 'ack', requestId: message.requestId });
          break;
        case 'load_voice':
          e.load_voice_json(message.id, message.definition);
          this.post({ type: 'ack', requestId: message.requestId });
          break;
        case 'unload_voice':
          e.unload_voice(message.id);
          break;
        case 'trigger':
          if (message.time === undefined) {
            e.trigger_with_id(message.voiceId, message.params, message.instanceId);
          } else {
            e.schedule_trigger(this.engineFrame(message.time), message.voiceId, message.params, message.instanceId);
          }
          break;
        case 'release':
          if (message.time === undefined) e.release(message.instanceId);
          else e.schedule_release(this.engineFrame(message.time), message.instanceId);
          break;
        case 'stop':
          e.stop(message.instanceId);
          break;
        case 'stop_all':
          e.stop_all();
          break;
        case 'set_param':
          e.set_instance_param(message.instanceId, message.name, JSON.stringify(message.value));
          break;
        case 'set_track':
          if (message.gain !== undefined) e.set_track_gain(message.trackId, message.gain);
          if (message.pan !== undefined) e.set_track_pan(message.trackId, message.pan);
          if (message.mute !== undefined) e.set_track_mute(message.trackId, message.mute);
          if (message.solo !== undefined) e.set_track_solo(message.trackId, message.solo);
          break;
        case 'set_master_gain':
          e.set_master_gain(message.gain);
          break;
        case 'apply_mixer':
          e.apply_mixer_json(message.config);
          this.post({ type: 'ack', requestId: message.requestId });
          break;
        case 'set_tempo':
          e.set_tempo(message.bpm);
          break;
        case 'set_interpolation':
          e.set_interpolation(message.quality);
          break;
      }
    } catch (err) {
      const requestId = 'requestId' in message ? message.requestId : undefined;
      this.post({ type: 'error', requestId, message: errorMessage(err) });
    }
  }

  /** Renders one block. `contextFrame` is the worklet's `currentFrame`. */
  process(left: Float32Array, right: Float32Array, contextFrame: number): void {
    if (this.#frameOffset === undefined) {
      this.#frameOffset = contextFrame - this.engine.current_frame();
    }
    this.engine.process_planar(left, right);
    for (let i = 0; i < left.length; i++) {
      const l = Math.abs(left[i] ?? 0);
      const r = Math.abs(right[i] ?? 0);
      if (l > this.#peakLeft) this.#peakLeft = l;
      if (r > this.#peakRight) this.#peakRight = r;
    }
    this.#meterCountdown -= left.length;
    if (this.#meterCountdown <= 0) {
      this.#meterCountdown += this.#meterInterval;
      this.post({
        type: 'meter',
        peakLeft: this.#peakLeft,
        peakRight: this.#peakRight,
        activeInstances: this.engine.active_instances(),
      });
      this.#peakLeft = 0;
      this.#peakRight = 0;
    }
  }
}
