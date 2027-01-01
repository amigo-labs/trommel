/** Pattern ↔ MIDI conversion (export to DAWs, import as step tracks). */

import { DEFAULT_TEMPO } from '../pattern/define-pattern.js';
import { queryEvents } from '../pattern/events.js';
import { STRUDEL_ALIASES, type VoicePool } from '../pattern/voice-output.js';
import type { PatternDefinition } from '../types/pattern.js';
import { GM_DRUM_CHANNEL, GM_DRUMS, GM_NOTE_FOR_VOICE } from './gm.js';
import type { MidiFile, MidiNote } from './smf.js';

export interface PatternToMidiOptions {
  /** Cycles (bars) to export. Default 1. */
  cycles?: number;
  /** Ticks per quarter note. Default 480. */
  ppq?: number;
}

/** GM note of a voice if it is a drum voice (by name or Strudel alias). */
export function gmNoteOf(voice: string): number | undefined {
  return GM_NOTE_FOR_VOICE[voice] ?? GM_NOTE_FOR_VOICE[STRUDEL_ALIASES[voice] ?? ''];
}

/**
 * Exports a pattern as SMF data: one track per voice; drum voices on
 * channel 10 with GM notes, other voices on their own channel with
 * `rootNote + pitch` as note number.
 */
export function patternToMidi(def: PatternDefinition, pool: VoicePool, options: PatternToMidiOptions = {}): MidiFile {
  const cycles = options.cycles ?? 1;
  const ppq = options.ppq ?? 480;
  const tempo = def.tempo ?? DEFAULT_TEMPO;
  const events = queryEvents({ ...def, humanize: 0 }, 0, cycles, pool);
  const toTick = (seconds: number) => Math.round(((seconds * tempo) / 60) * ppq);
  const byVoice = new Map<string, MidiNote[]>();
  let nextChannel = 0;
  const channels = new Map<string, number>();
  for (const e of events) {
    const gm = gmNoteOf(e.voice);
    let channel = GM_DRUM_CHANNEL;
    if (gm === undefined) {
      if (!channels.has(e.voice)) {
        if (nextChannel === GM_DRUM_CHANNEL) nextChannel++;
        channels.set(e.voice, Math.min(15, nextChannel++));
      }
      channel = channels.get(e.voice) ?? 0;
    }
    const root = pool.get(e.voice)?.rootMidi ?? 60;
    const pitch = typeof e.params.pitch === 'number' ? e.params.pitch : 0;
    const velocity = typeof e.params.velocity === 'number' ? e.params.velocity : 1;
    const note: MidiNote = {
      tick: toTick(e.time),
      duration: Math.max(1, toTick(e.duration)),
      channel,
      note: Math.max(0, Math.min(127, Math.round(gm ?? root + pitch))),
      velocity: Math.max(1, Math.min(127, Math.round(velocity * 127))),
    };
    byVoice.set(e.voice, [...(byVoice.get(e.voice) ?? []), note]);
  }
  return {
    ppq,
    tempos: [{ tick: 0, bpm: tempo }],
    tracks: [...byVoice].map(([name, notes]) => ({ name, notes })),
  };
}

export interface MidiChannelInfo {
  /** `track:channel` */
  key: string;
  track: number;
  channel: number;
  name?: string;
  notes: number;
  isDrums: boolean;
  /** Distinct note numbers used. */
  noteNumbers: number[];
}

/** Lists the channels of a MIDI file (for the voice-assignment dialog). */
export function midiChannels(file: MidiFile): MidiChannelInfo[] {
  const out = new Map<string, MidiChannelInfo>();
  file.tracks.forEach((t, track) => {
    for (const n of t.notes) {
      const key = `${track}:${n.channel}`;
      const info = out.get(key) ?? {
        key,
        track,
        channel: n.channel,
        name: t.name,
        notes: 0,
        isDrums: n.channel === GM_DRUM_CHANNEL,
        noteNumbers: [],
      };
      info.notes++;
      if (!info.noteNumbers.includes(n.note)) info.noteNumbers.push(n.note);
      out.set(key, info);
    }
  });
  return [...out.values()].map((c) => ({ ...c, noteNumbers: c.noteNumbers.sort((a, b) => a - b) }));
}

/** Suggested voice for a drum note (GM mapping), if any. */
export function suggestDrumVoice(note: number): string | undefined {
  return GM_DRUMS[note];
}

export interface StepTrack {
  voice: string;
  /** `stepsPerBar × bars` steps. */
  steps: { on: boolean; velocity: number }[];
  /** MIDI note per step for melodic (non-drum) channels; `null` = rest. */
  notes?: (number | null)[];
}

export interface MidiImport {
  tempo: number;
  bars: number;
  stepsPerBar: number;
  tracks: StepTrack[];
  /** Notes that did not fall exactly on a step (quantized anyway). */
  offGrid: number;
}

/**
 * Quantizes a MIDI file onto step tracks. `assign(note, channelKey)`
 * returns the voice for a note (or `undefined` to drop it). One bar
 * (= one Strudel cycle) is 4 quarter notes.
 */
export function midiToStepTracks(
  file: MidiFile,
  assign: (note: MidiNote, channelKey: string) => string | undefined,
  stepsPerBar = 16,
): MidiImport {
  const tempo = file.tempos[0]?.bpm ?? DEFAULT_TEMPO;
  const ticksPerBar = file.ppq * 4;
  const ticksPerStep = ticksPerBar / stepsPerBar;
  // From the rounded steps: a note just before a bar line lands on the next bar.
  let lastStep = 0;
  for (const t of file.tracks) for (const n of t.notes) lastStep = Math.max(lastStep, Math.round(n.tick / ticksPerStep));
  const bars = Math.ceil((lastStep + 1) / stepsPerBar);
  const total = bars * stepsPerBar;
  const tracks = new Map<string, StepTrack>();
  let offGrid = 0;
  file.tracks.forEach((t, track) => {
    for (const n of t.notes) {
      const voice = assign(n, `${track}:${n.channel}`);
      if (!voice) continue;
      const exact = n.tick / ticksPerStep;
      const step = Math.round(exact);
      if (Math.abs(exact - step) > 0.05) offGrid++;
      const st = tracks.get(voice) ?? {
        voice,
        steps: Array.from({ length: total }, () => ({ on: false, velocity: 1 })),
      };
      st.steps[step] = { on: true, velocity: Math.round((n.velocity / 127) * 100) / 100 };
      if (n.channel !== GM_DRUM_CHANNEL) {
        st.notes ??= Array.from({ length: total }, () => null);
        st.notes[step] = n.note;
      }
      tracks.set(voice, st);
    }
  });
  return { tempo: Math.round(tempo * 100) / 100, bars, stepsPerBar, tracks: [...tracks.values()], offGrid };
}

/** Strudel code of an imported step track (`s(...)` or `note(...).s(...)`). */
export function stepTrackCode(track: StepTrack, bars: number): string {
  const tokens = track.steps.map((st, i) =>
    st.on ? (track.notes ? String(track.notes[i] ?? 60) : track.voice) : '~',
  );
  const velocities = new Set(track.steps.filter((st) => st.on).map((st) => st.velocity));
  let code = track.notes ? `note("${tokens.join(' ')}").s("${track.voice}")` : `s("${tokens.join(' ')}")`;
  if (velocities.size > 1) code += `.gain("${track.steps.map((st) => (st.on ? st.velocity : 1)).join(' ')}")`;
  else if (velocities.size === 1 && !velocities.has(1)) code += `.gain(${[...velocities][0]})`;
  if (bars > 1) code += `.slow(${bars})`;
  return code;
}
