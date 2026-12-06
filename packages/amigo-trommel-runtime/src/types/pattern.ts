import type { Pattern } from '@strudel/core';
import type { MixerConfig, ParamValue } from './voice.js';

/** Strudel's pattern type (re-exported). */
export type StrudelPattern = Pattern;

export interface PatternDefinition {
  pattern: StrudelPattern;
  /** BPM; one cycle = one 4/4 bar. Default 120. */
  tempo?: number;
  mixer?: MixerConfig;
  /** 0..1: delays off-beat 16ths, 1 = triplet feel. Default 0. */
  swing?: number;
  /** Random timing variation in ms (deterministic). Default 0. */
  humanize?: number;
}

/** A pattern as exported from a pattern file. */
export interface TrommelPattern {
  readonly __patternDefinition: PatternDefinition;
}

/** A trigger produced by evaluating a pattern. */
export interface PatternEvent {
  /** Seconds from the pattern start. */
  time: number;
  voice: string;
  params: Record<string, ParamValue>;
  /** Note length in seconds. */
  duration: number;
}

/** JSON event stream (see import-export-formats.md). */
export interface EventStream {
  tempo: number;
  duration: number;
  events: PatternEvent[];
}
