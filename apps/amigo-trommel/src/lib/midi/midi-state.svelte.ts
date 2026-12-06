import {
  createMidiInput,
  createMidiOutput,
  gmNoteOf,
  GM_DRUM_CHANNEL,
  listMidiDevices,
  noteToMidi,
  suggestDrumVoice,
  type MidiAccessLike,
  type MidiDevice,
  type MidiInput,
  type MidiOutput,
  type PatternEvent,
} from '@amigo/trommel';
import { app } from '../project/app-state.svelte.js';
import { isTauri } from '../project/fs.js';
import { tauriMidiAccess } from './native-midi.js';

/** Native midir in the desktop app, Web MIDI in the browser. */
const midiAccess = (): Promise<MidiAccessLike | undefined> =>
  isTauri() ? tauriMidiAccess() : Promise.resolve(undefined);

/** MIDI in/out for the editor (Web MIDI, or midir in the desktop app). */
export class MidiState {
  enabled = $state(false);
  error = $state('');
  inputs = $state.raw<MidiDevice[]>([]);
  outputs = $state.raw<MidiDevice[]>([]);
  outputId = $state<string>('');
  /** 'voice': notes play the selected voice; 'pads': GM drum notes trigger voices. */
  inputMode = $state<'voice' | 'pads'>('voice');
  lastNote = $state<string>('');

  #input: MidiInput | null = null;
  #output: MidiOutput | null = null;

  async toggle(): Promise<void> {
    if (this.enabled) {
      this.#input?.close();
      this.#input = null;
      this.#output = null;
      this.enabled = false;
      return;
    }
    try {
      const access = await midiAccess();
      const devices = await listMidiDevices(access);
      this.inputs = devices.inputs;
      this.outputs = devices.outputs;
      this.#input = await createMidiInput({ access });
      this.#input.on('noteOn', (note, velocity, channel) => void this.#onNote(note, velocity, channel));
      if (this.outputs.length) await this.selectOutput(this.outputId || this.outputs[0]?.id || '');
      this.enabled = true;
      this.error = '';
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  async selectOutput(id: string): Promise<void> {
    this.outputId = id;
    this.#output = id ? await createMidiOutput({ deviceId: id, access: await midiAccess() }) : null;
  }

  /** Voice for an incoming note in pad mode (GM mapping, aliases). */
  padVoice(note: number): string | undefined {
    const name = suggestDrumVoice(note);
    return name && app.voices.some((v) => v.id === name) ? name : undefined;
  }

  async #onNote(note: number, velocity: number, channel: number): Promise<void> {
    const engine = await app.engine();
    const pad = this.inputMode === 'pads' || channel === GM_DRUM_CHANNEL ? this.padVoice(note) : undefined;
    if (pad) {
      engine.trigger(pad, { velocity: velocity / 127 });
      this.lastNote = `${note} → ${pad}`;
      return;
    }
    const voice = app.selected;
    if (!voice) return;
    const root = noteToMidi(voice.definition.source.rootNote) ?? 60;
    engine.trigger(voice.id, { velocity: velocity / 127, pitch: note - root });
    this.lastNote = `${note} → ${voice.id}`;
  }

  /** Mirrors a pattern event to MIDI out (scheduled by engine time). */
  sendEvent(event: PatternEvent, time: number, engineNow: number): void {
    const out = this.#output;
    if (!out) return;
    const at = performance.now() + Math.max(0, time - engineNow) * 1000;
    const gm = gmNoteOf(event.voice);
    const channel = gm === undefined ? 0 : GM_DRUM_CHANNEL;
    const root = app.voices.find((v) => v.id === event.voice)?.definition.source.rootNote;
    const pitch = typeof event.params.pitch === 'number' ? event.params.pitch : 0;
    const note = gm ?? (noteToMidi(root ?? 'C4') ?? 60) + pitch;
    const velocity = typeof event.params.velocity === 'number' ? event.params.velocity : 1;
    out.sendNoteOn(note, velocity * 127, channel, at);
    out.sendNoteOff(note, channel, at + event.duration * 1000);
  }

  allNotesOff(): void {
    this.#output?.allNotesOff();
  }
}

export const midi = new MidiState();
