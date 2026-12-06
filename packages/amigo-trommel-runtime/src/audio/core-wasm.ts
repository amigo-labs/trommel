// Main-thread access to amigo-audio-core (decoding now, analysis later).
// The AudioWorklet has its own instance of the module.

import init, { decode_audio, filter_response, spectrogram_db } from '../wasm/amigo_audio_core.js';
import type { FilterConfig } from '../types/voice.js';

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

export interface SpectrogramData {
  frames: number;
  bins: number;
  hop: number;
  sampleRate: number;
  /** `frames × bins` magnitudes in dBFS, row-major by frame. */
  data: Float32Array;
}

/** STFT magnitudes (Rust, deterministic scalar FFT). */
export async function computeSpectrogram(
  samples: Float32Array,
  sampleRate: number,
  fftSize = 1024,
  hop = 0,
): Promise<SpectrogramData> {
  await initCoreWasm();
  const raw = spectrogram_db(samples, sampleRate, fftSize, hop);
  const size = Math.max(16, 2 ** Math.ceil(Math.log2(fftSize)));
  return {
    frames: raw[0] ?? 0,
    bins: raw[1] ?? 0,
    hop: hop || size / 4,
    sampleRate,
    data: raw.subarray(2),
  };
}

/** Linear magnitude response of a filter at the given frequencies. */
export async function filterResponse(
  config: FilterConfig,
  sampleRate: number,
  freqs: Float32Array,
): Promise<Float32Array> {
  await initCoreWasm();
  return filter_response(JSON.stringify(config), sampleRate, freqs);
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
