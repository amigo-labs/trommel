/** Standard MIDI File (SMF) reading and writing (format 0 and 1). */

export interface MidiNote {
  /** Start in ticks. */
  tick: number;
  /** Length in ticks. */
  duration: number;
  /** 0..15 */
  channel: number;
  note: number;
  /** 1..127 */
  velocity: number;
}

export interface MidiTrack {
  name?: string;
  notes: MidiNote[];
  controllers?: { tick: number; channel: number; controller: number; value: number }[];
}

export interface MidiFile {
  /** Ticks per quarter note. */
  ppq: number;
  /** Tempo changes (microseconds per quarter); first entry is the start tempo. */
  tempos: { tick: number; bpm: number }[];
  tracks: MidiTrack[];
}

export class MidiFileError extends Error {}

// ---------------------------------------------------------------- writer

function vlq(n: number): number[] {
  const bytes = [n & 0x7f];
  for (n >>>= 7; n > 0; n >>>= 7) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}

function chunk(type: string, data: number[]): number[] {
  const len = data.length;
  return [...type].map((c) => c.charCodeAt(0)).concat([(len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255], data);
}

function trackData(events: { tick: number; order: number; bytes: number[] }[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const out: number[] = [];
  let last = 0;
  for (const e of events) {
    out.push(...vlq(e.tick - last), ...e.bytes);
    last = e.tick;
  }
  out.push(0, 0xff, 0x2f, 0x00);
  return out;
}

const text = (s: string) => [...new TextEncoder().encode(s)];

/** Writes a format-1 SMF (track 0 = tempo map). */
export function writeMidiFile(file: MidiFile): Uint8Array {
  const tempoTrack = trackData(
    (file.tempos.length ? file.tempos : [{ tick: 0, bpm: 120 }]).map((t) => {
      const us = Math.round(60_000_000 / t.bpm);
      return { tick: t.tick, order: 0, bytes: [0xff, 0x51, 0x03, (us >>> 16) & 255, (us >>> 8) & 255, us & 255] };
    }),
  );
  const tracks = file.tracks.map((t) => {
    const events: { tick: number; order: number; bytes: number[] }[] = [];
    if (t.name) {
      const name = text(t.name);
      events.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...vlq(name.length), ...name] });
    }
    for (const c of t.controllers ?? []) {
      events.push({ tick: c.tick, order: 1, bytes: [0xb0 | (c.channel & 15), c.controller & 127, c.value & 127] });
    }
    for (const n of t.notes) {
      // Note-offs sort before note-ons at the same tick.
      events.push({ tick: n.tick + Math.max(1, n.duration), order: 0, bytes: [0x80 | (n.channel & 15), n.note & 127, 0] });
      events.push({ tick: n.tick, order: 2, bytes: [0x90 | (n.channel & 15), n.note & 127, Math.max(1, Math.min(127, n.velocity))] });
    }
    return trackData(events);
  });
  const count = tracks.length + 1;
  const header = chunk('MThd', [0, 1, (count >> 8) & 255, count & 255, (file.ppq >> 8) & 255, file.ppq & 255]);
  return new Uint8Array([...header, ...chunk('MTrk', tempoTrack), ...tracks.flatMap((t) => chunk('MTrk', t))]);
}

// ---------------------------------------------------------------- reader

/** Parses an SMF (format 0 or 1; SMPTE time division is not supported). */
export function parseMidiFile(bytes: Uint8Array): MidiFile {
  let pos = 0;
  const u8 = () => {
    if (pos >= bytes.length) throw new MidiFileError('unexpected end of file');
    return bytes[pos++] as number;
  };
  const u16 = () => (u8() << 8) | u8();
  const u32 = () => ((u8() << 24) | (u8() << 16) | (u8() << 8) | u8()) >>> 0;
  const tag = () => String.fromCharCode(u8(), u8(), u8(), u8());
  const readVlq = () => {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const b = u8();
      n = (n << 7) | (b & 0x7f);
      if (!(b & 0x80)) return n;
    }
    throw new MidiFileError('invalid variable-length quantity');
  };

  if (tag() !== 'MThd') throw new MidiFileError('not a MIDI file');
  const headerLen = u32();
  const format = u16();
  const ntracks = u16();
  const division = u16();
  pos += headerLen - 6;
  if (format > 1) throw new MidiFileError(`MIDI format ${format} is not supported`);
  if (division & 0x8000) throw new MidiFileError('SMPTE time division is not supported');

  const file: MidiFile = { ppq: division, tempos: [], tracks: [] };
  for (let t = 0; t < ntracks && pos < bytes.length; t++) {
    const type = tag();
    const len = u32();
    const end = pos + len;
    if (type !== 'MTrk') {
      pos = end;
      continue;
    }
    const track: MidiTrack = { notes: [], controllers: [] };
    const open = new Map<number, { tick: number; velocity: number }>();
    let tick = 0;
    let status = 0;
    while (pos < end) {
      tick += readVlq();
      let b = u8();
      if (b === 0xff) {
        const meta = u8();
        const mlen = readVlq();
        const data = bytes.subarray(pos, pos + mlen);
        pos += mlen;
        if (meta === 0x51 && mlen === 3) {
          const us = ((data[0] ?? 0) << 16) | ((data[1] ?? 0) << 8) | (data[2] ?? 0);
          file.tempos.push({ tick, bpm: 60_000_000 / us });
        } else if (meta === 0x03) track.name = new TextDecoder().decode(data);
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        pos += readVlq();
        continue;
      }
      let first: number;
      if (b & 0x80) {
        status = b;
        first = u8();
      } else {
        if (!status) throw new MidiFileError('running status without status byte');
        first = b;
        b = status;
      }
      const kind = status & 0xf0;
      const channel = status & 0x0f;
      const second = kind === 0xc0 || kind === 0xd0 ? 0 : u8();
      const key = channel * 128 + first;
      if (kind === 0x90 && second > 0) {
        open.set(key, { tick, velocity: second });
      } else if (kind === 0x80 || (kind === 0x90 && second === 0)) {
        const on = open.get(key);
        if (on) {
          track.notes.push({ tick: on.tick, duration: tick - on.tick, channel, note: first, velocity: on.velocity });
          open.delete(key);
        }
      } else if (kind === 0xb0) {
        track.controllers?.push({ tick, channel, controller: first, value: second });
      }
    }
    for (const [key, on] of open) {
      track.notes.push({ tick: on.tick, duration: tick - on.tick, channel: Math.floor(key / 128), note: key % 128, velocity: on.velocity });
    }
    track.notes.sort((a, c) => a.tick - c.tick || a.note - c.note);
    pos = end;
    // Skip conductor tracks that only carry tempo/meta events.
    if (track.notes.length || track.controllers?.length || track.name) file.tracks.push(track);
  }
  file.tempos.sort((a, c) => a.tick - c.tick);
  return file;
}
