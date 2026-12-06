// Main-thread access to amigo-audio-core (decoding now, analysis later).
// The AudioWorklet has its own instance of the module.

import init, { decode_audio } from '../wasm/amigo_audio_core.js';

let ready: Promise<void> | undefined;

/**
 * Initialises the WASM module on the main thread. Pass a URL, bytes or a
 * compiled module; defaults to the `.wasm` shipped with this package.
 */
export function initCoreWasm(
  source: string | URL | BufferSource | WebAssembly.Module = new URL('../wasm/amigo_audio_core_bg.wasm', import.meta.url),
): Promise<void> {
  ready ??= init({ module_or_path: source }).then(() => undefined);
  return ready;
}

export interface DecodedAudio {
  sampleRate: number;
  channels: number;
  frames: number;
  /** Mono mixdown. */
  mono: Float32Array;
  /** Interleaved samples. */
  interleaved: Float32Array;
  /** Duration in seconds. */
  duration: number;
}

/** Decodes WAV/FLAC/AIFF/OGG/MP3 with the Rust decoder (symphonia). */
export async function decodeAudio(bytes: ArrayBuffer | Uint8Array): Promise<DecodedAudio> {
  await initCoreWasm();
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const decoded = decode_audio(data);
  try {
    return {
      sampleRate: decoded.sample_rate,
      channels: decoded.channels,
      frames: decoded.frames,
      mono: decoded.mono(),
      interleaved: decoded.interleaved(),
      duration: decoded.frames / decoded.sample_rate,
    };
  } finally {
    decoded.free();
  }
}
