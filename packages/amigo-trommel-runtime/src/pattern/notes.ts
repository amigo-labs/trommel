/** Note names ↔ MIDI numbers (`C4` = 60), matching amigo-audio-core. */

import type { NoteName } from '../types/voice.js';

const BASE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NOTE_RE = /^([a-gA-G])((?:#|b|s)*)(-?\d+)?$/;

/** MIDI number of a note name (`'C4'`, `'f#2'`, `'eb3'`) or number. Octave defaults to 3 (Strudel). */
export function noteToMidi(note: NoteName | string | number): number | undefined {
  if (typeof note === 'number') return Number.isFinite(note) ? note : undefined;
  const m = NOTE_RE.exec(note.trim());
  if (!m) return undefined;
  const base = BASE[(m[1] ?? '').toLowerCase()];
  if (base === undefined) return undefined;
  let accidental = 0;
  for (const c of m[2] ?? '') accidental += c === 'b' ? -1 : 1;
  const octave = m[3] === undefined ? 3 : Number(m[3]);
  return (octave + 1) * 12 + base + accidental;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNote(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}
