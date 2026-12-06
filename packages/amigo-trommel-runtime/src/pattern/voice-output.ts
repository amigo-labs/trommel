/**
 * Strudel output target: turns haps into Trommel voice triggers.
 */

import type { ParamValue, VoiceDefinition } from '../types/voice.js';
import { noteToMidi } from './notes.js';

/** Strudel's standard drum aliases. */
export const STRUDEL_ALIASES: Readonly<Record<string, string>> = {
  bd: 'kick',
  sd: 'snare',
  hh: 'hihat',
  oh: 'openhat',
  cp: 'clap',
  rim: 'rimshot',
  lt: 'lowtom',
  mt: 'midtom',
  ht: 'hitom',
  cr: 'crash',
  rd: 'ride',
  cb: 'cowbell',
};

/** What the output target needs to know about each voice. */
export interface VoiceInfo {
  rootMidi: number;
  externalParams: readonly string[];
}

export type VoicePool = ReadonlyMap<string, VoiceInfo>;

export function voicePool(voices: Record<string, VoiceDefinition>): Map<string, VoiceInfo> {
  const pool = new Map<string, VoiceInfo>();
  for (const [id, def] of Object.entries(voices)) {
    pool.set(id, {
      rootMidi: noteToMidi(def.source.rootNote) ?? 60,
      externalParams: def.externalParams ?? [],
    });
  }
  return pool;
}

/** Resolves a Strudel sound name to a voice id (direct name, then alias). */
export function resolveVoice(sound: string, pool: VoicePool): string | undefined {
  if (pool.has(sound)) return sound;
  const alias = STRUDEL_ALIASES[sound];
  return alias !== undefined && pool.has(alias) ? alias : undefined;
}

export interface HapTrigger {
  voice: string;
  params: Record<string, ParamValue>;
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Maps a hap value (`{ s, gain, pan, note, ... }`) to a trigger:
 * `gain` × `velocity` → velocity, Strudel `pan` (0..1) → -1..1,
 * `note` → pitch relative to the voice's root note, declared external
 * params pass through. Returns `undefined` for unknown sounds.
 */
export function hapToTrigger(value: unknown, pool: VoicePool): HapTrigger | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const sound = typeof v.s === 'string' ? v.s : typeof v.sound === 'string' ? v.sound : undefined;
  if (sound === undefined) return undefined;
  const voice = resolveVoice(sound, pool);
  const info = voice === undefined ? undefined : pool.get(voice);
  if (voice === undefined || !info) return undefined;
  const params: Record<string, ParamValue> = {};
  const gain = isNumber(v.gain) ? v.gain : 1;
  const velocity = isNumber(v.velocity) ? v.velocity : 1;
  if (gain !== 1 || velocity !== 1) params.velocity = gain * velocity;
  if (isNumber(v.pan)) params.pan = v.pan * 2 - 1;
  if (v.note !== undefined) {
    const midi = noteToMidi(v.note as string | number);
    if (midi !== undefined) params.pitch = midi - info.rootMidi;
  }
  for (const name of info.externalParams) {
    const p = v[name];
    if (typeof p === 'number' || typeof p === 'string' || typeof p === 'boolean') params[name] = p;
  }
  return { voice, params };
}
