import { AnalysisClient, createAudioEngine, initCoreWasm, type AudioEngine } from '@amigo/trommel';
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

/** Creates the audio engine on first use (must run inside a user gesture). */
export function getEngine(): Promise<AudioEngine> {
  engine ??= (async () => {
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
