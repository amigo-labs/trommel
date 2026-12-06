import type { AudioEngine } from '../types/engine.js';
import { NativeAudioEngine, nativeBridge } from './native.js';
import { WebAudioEngine, type WebAudioEngineOptions } from './web.js';

/**
 * Creates the engine for the current platform: the native QuickJS bridge
 * when `globalThis.__trommel_native__` exists, the AudioWorklet engine
 * otherwise.
 */
export async function createAudioEngine(options: WebAudioEngineOptions = {}): Promise<AudioEngine> {
  const bridge = nativeBridge();
  if (bridge) return new NativeAudioEngine(bridge, options);
  return WebAudioEngine.create(options);
}
