import {
  AnalysisClient,
  createAudioEngine,
  initCoreWasm,
  IpcAudioEngine,
  type AudioEngine,
  type AudioIpcTransport,
  type NativeAudioUpdate,
} from '@amigo/trommel';
import { isTauri } from '../project/fs.js';
import workletUrl from '@amigo/trommel/worklet?worker&url';
import AnalysisWorker from '@amigo/trommel/analysis-worker?worker';
import wasmUrl from '@amigo/trommel/wasm?url';

let module: Promise<WebAssembly.Module> | undefined;
let engine: Promise<AudioEngine> | undefined;
let analysis: AnalysisClient | undefined;

/** The compiled amigo-audio-core module (shared by main thread, worklet and worker). */
export function coreModule(): Promise<WebAssembly.Module> {
  module ??= WebAssembly.compileStreaming(fetch(wasmUrl)).then(async (m) => {
    await initCoreWasm(m);
    return m;
  });
  return module;
}

/** Native audio of the desktop shell (cpal in the Tauri process). */
async function tauriTransport(): Promise<AudioIpcTransport> {
  const { invoke } = await import('@tauri-apps/api/core');
  const { listen } = await import('@tauri-apps/api/event');
  return {
    send: (message) => invoke('audio_message', { message: JSON.stringify(message) }),
    loadSample: (key, bytes) => invoke('audio_load_sample', bytes, { headers: { 'x-trommel-key': encodeURIComponent(key) } }),
    subscribe: (listener) => {
      const off = listen<NativeAudioUpdate>('trommel://audio', (e) => listener(e.payload));
      return () => void off.then((f) => f());
    },
    status: () => invoke('audio_status'),
  };
}

/**
 * Creates the audio engine on first use (must run inside a user gesture):
 * native output in the desktop app, AudioWorklet + WASM in the browser.
 */
export function getEngine(): Promise<AudioEngine> {
  engine ??= (async () => {
    if (isTauri()) return IpcAudioEngine.create(await tauriTransport());
    const wasm = await coreModule();
    return createAudioEngine({ sampleRate: 48000, bufferSize: 128, workletUrl, wasm });
  })();
  return engine;
}

/** Analysis in a Web Worker (does not block the UI). */
export async function getAnalysis(): Promise<AnalysisClient> {
  analysis ??= new AnalysisClient(new AnalysisWorker(), await coreModule());
  return analysis;
}

/** Resumes a suspended AudioContext (autoplay policies). */
export async function resumeAudio(e: AudioEngine): Promise<void> {
  const ctx = (e as { audioContext?: AudioContext }).audioContext;
  if (ctx && ctx.state !== 'running') await ctx.resume();
}
