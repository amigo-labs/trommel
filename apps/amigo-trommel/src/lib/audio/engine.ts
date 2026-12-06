import { createAudioEngine, initCoreWasm, type AudioEngine } from '@amigo/trommel';
import workletUrl from '@amigo/trommel/worklet?worker&url';
import wasmUrl from '@amigo/trommel/wasm?url';

let engine: Promise<AudioEngine> | undefined;

/** Creates the audio engine on first use (must run inside a user gesture). */
export function getEngine(): Promise<AudioEngine> {
  engine ??= (async () => {
    const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
    await initCoreWasm(module);
    return createAudioEngine({ sampleRate: 48000, bufferSize: 128, workletUrl, wasm: module });
  })();
  return engine;
}

/** Resumes a suspended AudioContext (autoplay policies). */
export async function resumeAudio(e: AudioEngine): Promise<void> {
  const ctx = (e as { audioContext?: AudioContext }).audioContext;
  if (ctx && ctx.state !== 'running') await ctx.resume();
}
