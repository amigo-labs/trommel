import { s, stack, note } from '@strudel/core';
import { describe, expect, it } from 'vitest';
import {
  createMidiInput,
  createMidiOutput,
  defineVoice,
  initStrudel,
  listMidiDevices,
  midiChannels,
  midiToStepTracks,
  MidiFileError,
  parseMidiFile,
  patternToMidi,
  sample,
  suggestDrumVoice,
  voicePool,
  writeMidiFile,
  type MidiAccessLike,
  type MidiNote,
} from '../src/index.js';

initStrudel();

const pool = voicePool({
  kick: defineVoice({ source: sample({ file: 'k.wav' }) }).__voiceDefinition,
  snare: defineVoice({ source: sample({ file: 's.wav' }) }).__voiceDefinition,
  bass: defineVoice({ source: sample({ file: 'b.wav', rootNote: 'C2' }) }).__voiceDefinition,
});

describe('SMF', () => {
  it('round-trips notes, tempo and track names', () => {
    const file = {
      ppq: 96,
      tempos: [{ tick: 0, bpm: 128 }],
      tracks: [
        {
          name: 'drums',
          notes: [
            { tick: 0, duration: 24, channel: 9, note: 36, velocity: 100 },
            { tick: 0, duration: 24, channel: 9, note: 42, velocity: 60 },
            { tick: 200, duration: 500, channel: 9, note: 38, velocity: 127 },
          ],
          controllers: [{ tick: 10, channel: 9, controller: 7, value: 90 }],
        },
      ],
    };
    const parsed = parseMidiFile(writeMidiFile(file));
    expect(parsed.ppq).toBe(96);
    expect(parsed.tempos[0]?.bpm).toBeCloseTo(128, 3);
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0]).toEqual(file.tracks[0]);
  });

  it('handles running status and note-on with velocity 0', () => {
    // Format 0, ppq 96, one track: on C4, (running) on E4, on C4 vel 0, end.
    const track = [0x00, 0x90, 60, 100, 0x00, 64, 90, 0x60, 60, 0x00, 0x00, 0x80, 64, 0, 0x00, 0xff, 0x2f, 0x00];
    const bytes = new Uint8Array([
      ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96],
      ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length],
      ...track,
    ]);
    const f = parseMidiFile(bytes);
    expect(f.tracks[0]?.notes.map((n) => [n.note, n.tick, n.duration, n.velocity])).toEqual([
      [60, 0, 96, 100],
      [64, 0, 96, 90],
    ]);
    expect(() => parseMidiFile(new Uint8Array([1, 2, 3, 4]))).toThrow(MidiFileError);
  });
});

describe('SMF with overlapping notes', () => {
  it('keeps both notes when a pitch is struck again before its note-off', () => {
    // on C4 (100), on C4 (90) at 48, off at 96, off at 144.
    const track = [0x00, 0x90, 60, 100, 48, 0x90, 60, 90, 48, 0x80, 60, 0, 48, 0x80, 60, 0, 0x00, 0xff, 0x2f, 0x00];
    const f = parseMidiFile(
      new Uint8Array([
        ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96],
        ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length],
        ...track,
      ]),
    );
    expect(f.tracks[0]?.notes.map((n) => [n.tick, n.duration, n.velocity])).toEqual([
      [0, 96, 100],
      [48, 96, 90],
    ]);
  });
});

describe('pattern ↔ MIDI', () => {
  it('keeps a note played just before the bar line', () => {
    const note = (tick: number): MidiNote => ({ tick, duration: 24, channel: 9, note: 36, velocity: 100 });
    const file = { ppq: 96, tempos: [], tracks: [{ notes: [note(0), note(380)] }] };
    const imported = midiToStepTracks(file, () => 'kick');
    expect(imported.bars).toBe(2);
    expect(imported.tracks[0]?.steps.flatMap((st, i) => (st.on ? [i] : []))).toEqual([0, 16]);
  });

  it('exports drums on channel 10 with GM notes and melodic voices with pitch', () => {
    const midi = patternToMidi(
      { pattern: stack(s('bd*2').gain(0.5), s('~ sd'), note('c2 g2').s('bass')), tempo: 120 },
      pool,
      { ppq: 480 },
    );
    const byName: Record<string, MidiNote[]> = Object.fromEntries(midi.tracks.map((t) => [t.name ?? '', t.notes]));
    expect(byName.kick?.map((n) => [n.tick, n.channel, n.note, n.velocity])).toEqual([
      [0, 9, 36, 64],
      [960, 9, 36, 64],
    ]);
    expect(byName.snare?.[0]).toMatchObject({ tick: 960, channel: 9, note: 38 });
    expect(byName.bass?.map((n) => [n.channel, n.note])).toEqual([
      [0, 36],
      [0, 43],
    ]);
  });

  it('imports a MIDI file as step tracks with GM suggestions', () => {
    const file = parseMidiFile(
      writeMidiFile(patternToMidi({ pattern: stack(s('bd ~ bd ~'), s('~ sd')), tempo: 100 }, pool, { cycles: 2 })),
    );
    const channels = midiChannels(file);
    expect(channels.every((c) => c.isDrums)).toBe(true);
    expect(suggestDrumVoice(36)).toBe('kick');
    const imported = midiToStepTracks(file, (n) => suggestDrumVoice(n.note));
    expect(imported.tempo).toBe(100);
    expect(imported.bars).toBe(2);
    expect(imported.offGrid).toBe(0);
    const kick = imported.tracks.find((t) => t.voice === 'kick');
    expect(kick?.steps.flatMap((st, i) => (st.on ? [i] : []))).toEqual([0, 8, 16, 24]);
  });
});

describe('Web MIDI', () => {
  function fakeAccess() {
    const sent: number[][] = [];
    const input = { id: 'in1', name: 'Pads', onmidimessage: null as ((e: { data: Uint8Array | null }) => void) | null };
    const output = { id: 'out1', name: 'Synth', send: (d: number[]) => void sent.push(d) };
    const access: MidiAccessLike = { inputs: { values: () => [input] }, outputs: { values: () => [output] } };
    return { access, input, sent };
  }

  it('dispatches note and cc events and sends messages', async () => {
    const { access, input, sent } = fakeAccess();
    expect(await listMidiDevices(access)).toEqual({
      inputs: [{ id: 'in1', name: 'Pads' }],
      outputs: [{ id: 'out1', name: 'Synth' }],
    });
    const midiIn = await createMidiInput({ access });
    const seen: unknown[] = [];
    midiIn.on('noteOn', (n, v, c) => seen.push(['on', n, v, c]));
    midiIn.on('noteOff', (n, _v, c) => seen.push(['off', n, c]));
    midiIn.on('cc', (cc, v) => seen.push(['cc', cc, v]));
    input.onmidimessage?.({ data: new Uint8Array([0x99, 36, 100]) });
    input.onmidimessage?.({ data: new Uint8Array([0x99, 36, 0]) });
    input.onmidimessage?.({ data: new Uint8Array([0xb0, 1, 64]) });
    expect(seen).toEqual([['on', 36, 100, 9], ['off', 36, 9], ['cc', 1, 64]]);
    midiIn.close();
    expect(input.onmidimessage).toBeNull();

    const out = await createMidiOutput({ access });
    out.sendNoteOn(60, 200, 0);
    out.sendNoteOff(60, 0);
    expect(sent).toEqual([
      [0x90, 60, 127],
      [0x80, 60, 0],
    ]);
  });

  it('reports a missing Web MIDI API', async () => {
    await expect(createMidiInput()).rejects.toThrow(/not available/);
  });
});

describe('stepTrackCode', () => {
  it('generates drum and melodic tracks', async () => {
    const { stepTrackCode } = await import('../src/index.js');
    const on = (v = 1) => ({ on: true, velocity: v });
    const off = { on: false, velocity: 1 };
    expect(stepTrackCode({ voice: 'kick', steps: [on(), off, on(), off] }, 1)).toBe('s("kick ~ kick ~")');
    expect(stepTrackCode({ voice: 'bass', steps: [on(0.5), off], notes: [36, null] }, 2)).toBe(
      'note("36 ~").s("bass").gain(0.5).slow(2)',
    );
  });
});
