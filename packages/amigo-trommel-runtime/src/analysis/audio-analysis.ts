import { analyze_audio, encode_wav16, suggest_loops } from '../wasm/amigo_audio_core.js';
import { decodeAudio, initCoreWasm } from '../audio/core-wasm.js';
import type {
  AnalysisInput,
  BeatAnalysis,
  FullAnalysis,
  LoopPointSuggestions,
  OnsetAnalysis,
  SilenceAnalysis,
} from './types.js';

async function mono(input: AnalysisInput): Promise<{ samples: Float32Array; sampleRate: number }> {
  if (input instanceof ArrayBuffer || input instanceof Uint8Array) {
    const decoded = await decodeAudio(input);
    return { samples: decoded.mono, sampleRate: decoded.sampleRate };
  }
  return input;
}

/** Beat, onset, loop and silence analysis in one pass (Rust, deterministic). */
export async function analyzeAudio(input: AnalysisInput): Promise<FullAnalysis> {
  const { samples, sampleRate } = await mono(input);
  await initCoreWasm();
  return JSON.parse(analyze_audio(samples, sampleRate)) as FullAnalysis;
}

export async function analyzeBeats(input: AnalysisInput): Promise<BeatAnalysis> {
  return (await analyzeAudio(input)).beats;
}

export async function analyzeOnsets(input: AnalysisInput): Promise<OnsetAnalysis> {
  return (await analyzeAudio(input)).onsets;
}

export async function analyzeSilence(input: AnalysisInput): Promise<SilenceAnalysis> {
  return (await analyzeAudio(input)).silence;
}

export async function suggestLoopPoints(input: AnalysisInput, bpm?: number): Promise<LoopPointSuggestions> {
  const { samples, sampleRate } = await mono(input);
  await initCoreWasm();
  return JSON.parse(suggest_loops(samples, sampleRate, bpm ?? 0)) as LoopPointSuggestions;
}

/** Encodes interleaved samples as 16-bit WAV (used for slices). */
export async function encodeWav(interleaved: Float32Array, channels: number, sampleRate: number): Promise<Uint8Array> {
  await initCoreWasm();
  return encode_wav16(interleaved, channels, sampleRate);
}

/** Cuts `[start, end)` seconds out of interleaved audio. */
export function sliceInterleaved(
  interleaved: Float32Array,
  channels: number,
  sampleRate: number,
  start: number,
  end: number,
): Float32Array {
  const a = Math.max(0, Math.round(start * sampleRate)) * channels;
  const b = Math.min(interleaved.length / channels, Math.round(end * sampleRate)) * channels;
  return interleaved.slice(a, Math.max(a, b));
}

/** Slice ranges between consecutive points (seconds). */
export function sliceRanges(points: number[], duration: number): [number, number][] {
  const sorted = [...new Set(points.filter((t) => t >= 0 && t < duration))].sort((a, b) => a - b);
  return sorted
    .map((t, i): [number, number] => [t, sorted[i + 1] ?? duration])
    .filter(([a, b]) => b - a > 0.005);
}
