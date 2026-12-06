import type { AudioEngineConfig, Interpolation, TrackSettings } from '../types/engine.js';
import { AudioEngineError, VoiceLoadError } from '../types/errors.js';
import type { InstanceId, MixerConfig, ParamValue, VoiceTriggerParams } from '../types/voice.js';
import { BaseAudioEngine, resolveConfig, toArrayBuffer } from './base.js';
import type { MainToWorklet, WorkletToMain } from './protocol.js';

export interface WebAudioEngineOptions extends AudioEngineConfig {
  /** URL of the bundled worklet processor (`@amigo/trommel/worklet`). */
  workletUrl?: string | URL;
  /** URL of `amigo_audio_core_bg.wasm`, or an already compiled module. */
  wasm?: string | URL | WebAssembly.Module;
  /** Reuse an existing context instead of creating one. */
  audioContext?: AudioContext;
}

interface Pending {
  resolve: () => void;
  reject: (error: Error) => void;
  voiceId?: string;
}

/** Browser engine: AudioWorklet + amigo-audio-core compiled to WASM. */
export class WebAudioEngine extends BaseAudioEngine {
  readonly #context: AudioContext;
  readonly #node: AudioWorkletNode;
  readonly #ownsContext: boolean;
  readonly #pending = new Map<number, Pending>();
  #nextRequestId = 1;

  private constructor(context: AudioContext, node: AudioWorkletNode, ownsContext: boolean) {
    super();
    this.#context = context;
    this.#node = node;
    this.#ownsContext = ownsContext;
    node.port.onmessage = (event: MessageEvent<WorkletToMain>) => this.#onMessage(event.data);
  }

  static async create(options: WebAudioEngineOptions = {}): Promise<WebAudioEngine> {
    const { sampleRate, bufferSize } = resolveConfig(options);
    const context = options.audioContext ?? new AudioContext({ sampleRate, latencyHint: 'interactive' });
    const workletUrl = options.workletUrl ?? new URL('./worklet/processor.js', import.meta.url);
    const wasm = options.wasm ?? new URL('../wasm/amigo_audio_core_bg.wasm', import.meta.url);
    const module =
      wasm instanceof WebAssembly.Module ? wasm : await WebAssembly.compileStreaming(fetch(wasm));
    await context.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(context, 'trommel-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { module, bufferSize },
    });
    node.connect(context.destination);
    const engine = new WebAudioEngine(context, node, !options.audioContext);
    await engine.#ready();
    return engine;
  }

  get sampleRate(): number {
    return this.#context.sampleRate;
  }

  get currentTime(): number {
    return this.#context.currentTime;
  }

  /** The underlying context (e.g. to `resume()` after a user gesture). */
  get audioContext(): AudioContext {
    return this.#context;
  }

  #readyResolve: (() => void) | undefined;

  #ready(): Promise<void> {
    return new Promise((resolve) => {
      this.#readyResolve = resolve;
    });
  }

  #post(message: MainToWorklet, transfer: Transferable[] = []): void {
    this.#node.port.postMessage(message, transfer);
  }

  #request(build: (requestId: number) => MainToWorklet, voiceId?: string, transfer?: Transferable[]): Promise<void> {
    const requestId = this.#nextRequestId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(requestId, { resolve, reject, voiceId });
      this.#post(build(requestId), transfer);
    });
  }

  #onMessage(message: WorkletToMain): void {
    switch (message.type) {
      case 'ready':
        this.#readyResolve?.();
        break;
      case 'ack':
        this.#pending.get(message.requestId)?.resolve();
        this.#pending.delete(message.requestId);
        break;
      case 'error': {
        const pending = message.requestId === undefined ? undefined : this.#pending.get(message.requestId);
        if (pending && message.requestId !== undefined) {
          this.#pending.delete(message.requestId);
          pending.reject(
            pending.voiceId !== undefined
              ? new VoiceLoadError(pending.voiceId, message.message)
              : new AudioEngineError(message.message),
          );
        } else {
          console.warn(`[amigo-trommel] ${message.message}`);
        }
        break;
      }
      case 'meter':
        this.emitMeter(message);
        break;
    }
  }

  loadSample(key: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
    const buffer = toArrayBuffer(bytes);
    return this.#request((requestId) => ({ type: 'load_sample', requestId, key, bytes: buffer }), undefined, [buffer]);
  }

  protected loadVoiceJson(id: string, json: string): Promise<void> {
    return this.#request((requestId) => ({ type: 'load_voice', requestId, id, definition: json }), id);
  }

  unloadVoice(id: string): void {
    this.#post({ type: 'unload_voice', id });
  }

  trigger(voiceId: string, params: VoiceTriggerParams = {}, time?: number): InstanceId {
    const instanceId = this.allocateInstanceId();
    this.#post({ type: 'trigger', voiceId, instanceId, params: JSON.stringify(params), time });
    return instanceId;
  }

  release(instanceId: InstanceId, time?: number): void {
    this.#post({ type: 'release', instanceId, time });
  }

  stop(instanceId: InstanceId): void {
    this.#post({ type: 'stop', instanceId });
  }

  stopAll(): void {
    this.#post({ type: 'stop_all' });
  }

  setInstanceParam(instanceId: InstanceId, name: string, value: ParamValue): void {
    this.#post({ type: 'set_param', instanceId, name, value });
  }

  setTrack(trackId: string, settings: TrackSettings): void {
    this.#post({ type: 'set_track', trackId, ...settings });
  }

  setMasterGain(gain: number): void {
    this.#post({ type: 'set_master_gain', gain });
  }

  applyMixer(config: MixerConfig): Promise<void> {
    return this.#request((requestId) => ({ type: 'apply_mixer', requestId, config: JSON.stringify(config) }));
  }

  setTempo(bpm: number): void {
    this.#post({ type: 'set_tempo', bpm });
  }

  setInterpolation(quality: Interpolation): void {
    this.#post({ type: 'set_interpolation', quality });
  }

  async close(): Promise<void> {
    this.#node.disconnect();
    this.#node.port.close();
    for (const p of this.#pending.values()) p.reject(new AudioEngineError('engine closed'));
    this.#pending.clear();
    if (this.#ownsContext) await this.#context.close();
  }
}
