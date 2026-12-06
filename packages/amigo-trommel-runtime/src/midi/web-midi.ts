/** MIDI devices via the Web MIDI API (browser). */

type Listener = (a: number, b: number, channel: number) => void;
type EventName = 'noteOn' | 'noteOff' | 'cc';

export interface MidiInput {
  on(event: EventName, listener: Listener): () => void;
  close(): void;
}

export interface MidiOutput {
  readonly name: string;
  /** `timestamp` in `performance.now()` milliseconds (scheduled sending). */
  sendNoteOn(note: number, velocity: number, channel: number, timestamp?: number): void;
  sendNoteOff(note: number, channel: number, timestamp?: number): void;
  sendCC(controller: number, value: number, channel: number, timestamp?: number): void;
  allNotesOff(): void;
}

export interface MidiDevice {
  id: string;
  name: string;
}

interface MidiPortLike {
  id: string;
  name?: string | null;
}
interface MidiInputLike extends MidiPortLike {
  onmidimessage: ((e: { data: Uint8Array | null }) => void) | null;
}
interface MidiOutputLike extends MidiPortLike {
  send(data: number[], timestamp?: number): void;
}
/** The subset of `MIDIAccess` used here (injectable for tests). */
export interface MidiAccessLike {
  inputs: { values(): Iterable<MidiInputLike> };
  outputs: { values(): Iterable<MidiOutputLike> };
}

export class MidiUnavailableError extends Error {}

async function access(given?: MidiAccessLike): Promise<MidiAccessLike> {
  if (given) return given;
  // `requestMIDIAccess` is not in every lib.dom version, hence the cast.
  const nav = (globalThis as unknown as { navigator?: { requestMIDIAccess?: () => Promise<MidiAccessLike> } }).navigator;
  if (!nav?.requestMIDIAccess) throw new MidiUnavailableError('Web MIDI is not available in this environment');
  return nav.requestMIDIAccess();
}

export async function listMidiDevices(given?: MidiAccessLike): Promise<{ inputs: MidiDevice[]; outputs: MidiDevice[] }> {
  const a = await access(given);
  const map = (p: MidiPortLike) => ({ id: p.id, name: p.name ?? p.id });
  return { inputs: [...a.inputs.values()].map(map), outputs: [...a.outputs.values()].map(map) };
}

/** Listens to one input (by id) or all inputs. */
export async function createMidiInput(options: { deviceId?: string; access?: MidiAccessLike } = {}): Promise<MidiInput> {
  const a = await access(options.access);
  const ports = [...a.inputs.values()].filter((p) => !options.deviceId || p.id === options.deviceId);
  const listeners: Record<EventName, Set<Listener>> = { noteOn: new Set(), noteOff: new Set(), cc: new Set() };
  const emit = (name: EventName, x: number, y: number, ch: number) => listeners[name].forEach((l) => l(x, y, ch));
  for (const port of ports) {
    port.onmidimessage = (e) => {
      const d = e.data;
      if (!d || d.length < 3) return;
      const status = (d[0] ?? 0) & 0xf0;
      const channel = (d[0] ?? 0) & 0x0f;
      const x = d[1] ?? 0;
      const y = d[2] ?? 0;
      if (status === 0x90 && y > 0) emit('noteOn', x, y, channel);
      else if (status === 0x80 || status === 0x90) emit('noteOff', x, y, channel);
      else if (status === 0xb0) emit('cc', x, y, channel);
    };
  }
  return {
    on(event, listener) {
      listeners[event].add(listener);
      return () => listeners[event].delete(listener);
    },
    close() {
      for (const port of ports) port.onmidimessage = null;
    },
  };
}

/** Opens an output (by id, or the first one). */
export async function createMidiOutput(options: { deviceId?: string; access?: MidiAccessLike } = {}): Promise<MidiOutput> {
  const a = await access(options.access);
  const port = [...a.outputs.values()].find((p) => !options.deviceId || p.id === options.deviceId);
  if (!port) throw new MidiUnavailableError('no MIDI output available');
  const clamp = (v: number) => Math.max(0, Math.min(127, Math.round(v)));
  return {
    name: port.name ?? port.id,
    sendNoteOn: (note, velocity, ch, ts) => port.send([0x90 | (ch & 15), clamp(note), Math.max(1, clamp(velocity))], ts),
    sendNoteOff: (note, ch, ts) => port.send([0x80 | (ch & 15), clamp(note), 0], ts),
    sendCC: (cc, value, ch, ts) => port.send([0xb0 | (ch & 15), clamp(cc), clamp(value)], ts),
    allNotesOff: () => {
      for (let ch = 0; ch < 16; ch++) port.send([0xb0 | ch, 123, 0]);
    },
  };
}
