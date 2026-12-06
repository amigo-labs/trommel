// AudioWorklet processor running amigo-audio-core as WASM.
// The main thread compiles the WASM module and passes it in
// `processorOptions.module` (WebAssembly.Module is structured-cloneable).

import './polyfill.js';
import { WebAudioEngine, initSync } from '../../wasm/amigo_audio_core.js';
import type { MainToWorklet } from '../protocol.js';
import { WorkletCore } from './core.js';

export const PROCESSOR_NAME = 'trommel-processor';

interface ProcessorOptions {
  module: WebAssembly.Module;
  bufferSize: number;
}

class TrommelProcessor extends AudioWorkletProcessor {
  readonly #core: WorkletCore;
  #scratch = new Float32Array(128);

  constructor(options: AudioWorkletNodeOptions) {
    super(options);
    const { module, bufferSize } = options.processorOptions as ProcessorOptions;
    initSync({ module });
    const engine = new WebAudioEngine(sampleRate, bufferSize);
    this.#core = new WorkletCore(engine, (m) => this.port.postMessage(m), sampleRate);
    this.port.onmessage = (event: MessageEvent<MainToWorklet>) => this.#core.handle(event.data);
    this.port.postMessage({ type: 'ready' });
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    const left = output?.[0];
    if (!output || !left) return true;
    let right = output[1];
    if (!right) {
      if (this.#scratch.length !== left.length) this.#scratch = new Float32Array(left.length);
      right = this.#scratch;
    }
    this.#core.process(left, right, currentFrame);
    return true;
  }
}

registerProcessor(PROCESSOR_NAME, TrommelProcessor);
