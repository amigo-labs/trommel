/** Analysis results (mirror amigo-audio-core's serde output). */

export interface BeatMarker {
  timeSeconds: number;
  strength: number;
}

export interface BeatAnalysis {
  bpm: number;
  confidence: number;
  beats: BeatMarker[];
  /** Indices into `beats`; empty when unsure. */
  downbeats: number[];
}

export interface OnsetMarker {
  timeSeconds: number;
  strength: number;
  /** Hz; rough hint (< 500 kick, 500–2000 snare/tom, > 2000 hats). */
  spectralCentroid: number;
}

export interface OnsetAnalysis {
  onsets: OnsetMarker[];
}

export type LoopMethod = 'zeroCrossing' | 'amplitudeMatch' | 'spectralMatch' | 'beatAligned';

export interface LoopPointPair {
  startSeconds: number;
  endSeconds: number;
  quality: number;
  method: LoopMethod;
}

export interface LoopPointSuggestions {
  suggestions: LoopPointPair[];
}

export interface SilenceRegion {
  startSeconds: number;
  endSeconds: number;
}

export interface SilenceAnalysis {
  leadingSilence: number;
  trailingSilence: number;
  internalSilence: SilenceRegion[];
}

export interface FullAnalysis {
  beats: BeatAnalysis;
  onsets: OnsetAnalysis;
  loops: LoopPointSuggestions;
  silence: SilenceAnalysis;
}

/** Encoded audio file bytes, or decoded mono samples. */
export type AnalysisInput = ArrayBuffer | Uint8Array | { samples: Float32Array; sampleRate: number };
