import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebAudioEngine as WasmEngine, initSync } from '../src/wasm/amigo_audio_core.js';
import { WorkletCore } from '../src/engine-bridge/worklet/core.js';
import type { MainToWorklet, WorkletToMain } from '../src/engine-bridge/protocol.js';

const wasmPath = fileURLToPath(new URL('../src/wasm/amigo_audio_core_bg.wasm', import.meta.url));
const fixtures = fileURLToPath(new URL('../../../crates/amigo-audio-core/tests/fixtures/', import.meta.url));

let initialised = false;
export function initWasm(): void {
  if (!initialised) {
    initSync({ module: readFileSync(wasmPath) });
    initialised = true;
  }
}

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fixtures + name));
}

export function newWasmEngine(sampleRate = 48000, bufferSize = 128): WasmEngine {
  initWasm();
  return new WasmEngine(sampleRate, bufferSize);
}

/** Renders `blocks` blocks of 128 frames and returns the peak level. */
export function renderPeak(core: WorkletCore, blocks: number, startFrame = 0): number {
  const l = new Float32Array(128);
  const r = new Float32Array(128);
  let peak = 0;
  for (let b = 0; b < blocks; b++) {
    core.process(l, r, startFrame + b * 128);
    for (let i = 0; i < 128; i++) peak = Math.max(peak, Math.abs(l[i] ?? 0), Math.abs(r[i] ?? 0));
  }
  return peak;
}

/**
 * Installs minimal fakes of AudioContext / AudioWorkletNode whose worklet
 * side runs a real WorkletCore with the real WASM engine.
 */
export function installFakeWebAudio(): { cores: WorkletCore[]; restore: () => void } {
  const cores: WorkletCore[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { AudioContext: g.AudioContext, AudioWorkletNode: g.AudioWorkletNode };

  class FakeAudioContext {
    sampleRate: number;
    currentTime = 0;
    destination = {};
    audioWorklet = { addModule: async () => undefined };
    constructor(opts: { sampleRate?: number } = {}) {
      this.sampleRate = opts.sampleRate ?? 48000;
    }
    async close() {}
  }

  class FakeAudioWorkletNode {
    port: MessagePort;
    constructor(context: FakeAudioContext, _name: string, options: { processorOptions: { bufferSize: number } }) {
      const channel = new MessageChannel();
      this.port = channel.port1;
      const workletPort = channel.port2;
      const core = new WorkletCore(
        newWasmEngine(context.sampleRate, options.processorOptions.bufferSize),
        (m: WorkletToMain) => workletPort.postMessage(m),
        context.sampleRate,
      );
      cores.push(core);
      workletPort.onmessage = (e: MessageEvent<MainToWorklet>) => core.handle(e.data);
      queueMicrotask(() => workletPort.postMessage({ type: 'ready' }));
    }
    connect() {}
    disconnect() {}
  }

  g.AudioContext = FakeAudioContext;
  g.AudioWorkletNode = FakeAudioWorkletNode;
  return {
    cores,
    restore: () => {
      g.AudioContext = saved.AudioContext;
      g.AudioWorkletNode = saved.AudioWorkletNode;
    },
  };
}
