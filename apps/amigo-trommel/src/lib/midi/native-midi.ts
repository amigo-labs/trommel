/**
 * `MidiAccessLike` backed by the desktop shell's midir commands (WebKit has
 * no Web MIDI). Output timestamps (`performance.now()` ms) become delays
 * that the native MIDI thread schedules.
 */

import type { MidiAccessLike } from '@amigo/trommel';

interface Device {
  id: string;
  name: string;
}

type Handler = (e: { data: Uint8Array | null }) => void;

let cached: Promise<MidiAccessLike> | undefined;

export function tauriMidiAccess(): Promise<MidiAccessLike> {
  cached ??= (async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');
    const devices = await invoke<{ inputs: Device[]; outputs: Device[] }>('midi_devices');
    const handlers = new Map<string, Handler>();
    await listen<{ id: string; data: number[] }>('trommel://midi-in', (e) =>
      handlers.get(e.payload.id)?.({ data: new Uint8Array(e.payload.data) }),
    );
    const inputs = devices.inputs.map((d) => ({
      id: d.id,
      name: d.name,
      get onmidimessage(): Handler | null {
        return handlers.get(d.id) ?? null;
      },
      set onmidimessage(handler: Handler | null) {
        if (handler) {
          handlers.set(d.id, handler);
          void invoke('midi_open_input', { id: d.id });
        } else {
          handlers.delete(d.id);
          void invoke('midi_close_input', { id: d.id });
        }
      },
    }));
    const outputs = devices.outputs.map((d) => ({
      id: d.id,
      name: d.name,
      send(data: number[], timestamp?: number) {
        const delayMs = timestamp === undefined ? 0 : Math.max(0, timestamp - performance.now());
        void invoke('midi_send', { id: d.id, data, delayMs });
      },
    }));
    return { inputs: { values: () => inputs }, outputs: { values: () => outputs } };
  })();
  cached.catch(() => (cached = undefined));
  return cached;
}
