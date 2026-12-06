<script lang="ts">
  import { midiChannels, midiToStepTracks, parseMidiFile, stepTrackCode, suggestDrumVoice, type MidiFile } from '@amigo/trommel';
  import { app } from '../project/app-state.svelte.js';
  import { patterns } from '../pattern/pattern-state.svelte.js';
  import { gridToCode } from '../pattern/grid.js';
  import { onMount } from 'svelte';
  import { agent } from '../agent/agent.svelte.js';

  let { onclose }: { onclose: () => void } = $props();

  // Agent calls fail fast while this dialog is open.
  onMount(() => {
    agent.busy('a dialog is open');
    return () => agent.busy(null);
  });

  let file = $state.raw<MidiFile | null>(null);
  let name = $state('');
  let error = $state('');
  /** channel key → voice (melodic) ; `key:note` → voice (drums). */
  let assignment = $state<Record<string, string>>({});
  const channels = $derived(file ? midiChannels(file) : []);
  const voiceIds = $derived(app.voices.map((v) => v.id));

  async function load(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) return;
    try {
      file = parseMidiFile(new Uint8Array(await f.arrayBuffer()));
      name = f.name.replace(/\.midi?$/i, '');
      const next: Record<string, string> = {};
      for (const c of midiChannels(file)) {
        if (c.isDrums) {
          for (const n of c.noteNumbers) {
            const s = suggestDrumVoice(n);
            next[`${c.key}:${n}`] = s && voiceIds.includes(s) ? s : '';
          }
        } else next[c.key] = voiceIds[0] ?? '';
      }
      assignment = next;
      error = '';
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function importIt() {
    if (!file) return;
    const isDrums = new Map(channels.map((c) => [c.key, c.isDrums]));
    const result = midiToStepTracks(file, (n, key) =>
      (isDrums.get(key) ? assignment[`${key}:${n.note}`] : assignment[key]) || undefined,
    );
    const tracks = result.tracks.map((t) =>
      result.bars === 1 && !t.notes
        ? gridToCode({ sound: t.voice, steps: t.steps.map((st) => ({ ...st, probability: 1 })) })
        : stepTrackCode(t, result.bars),
    );
    await patterns.createPatternFromTracks(name || 'midi-import', tracks, result.tempo);
    if (result.offGrid) app.status = `${result.offGrid} Noten auf das 16tel-Raster quantisiert`;
    onclose();
  }
</script>

<div class="backdrop" role="presentation" onclick={(e) => e.target === e.currentTarget && onclose()}>
  <div class="dialog" role="dialog" aria-label="MIDI importieren">
    <h3>MIDI importieren</h3>
    <input type="file" accept=".mid,.midi,audio/midi" onchange={load} data-testid="midi-file" />
    {#if error}<p class="error">{error}</p>{/if}
    {#if file}
      <label>Pattern-Name <input class="text" bind:value={name} /></label>
      <p class="muted">Tempo {file.tempos[0]?.bpm.toFixed(1) ?? 120} BPM · {channels.length} Kanal/Kanäle</p>
      {#each channels as c (c.key)}
        <div class="channel">
          <strong>Kanal {c.channel + 1}{c.name ? ` – ${c.name}` : ''}{c.isDrums ? ' (Drums)' : ''}</strong>
          {#if c.isDrums}
            {#each c.noteNumbers as n (n)}
              <label>Note {n}
                <select bind:value={assignment[`${c.key}:${n}`]}>
                  <option value="">– ignorieren –</option>
                  {#each voiceIds as v (v)}<option value={v}>{v}</option>{/each}
                </select>
              </label>
            {/each}
          {:else}
            <label>Voice
              <select bind:value={assignment[c.key]}>
                <option value="">– ignorieren –</option>
                {#each voiceIds as v (v)}<option value={v}>{v}</option>{/each}
              </select>
            </label>
          {/if}
        </div>
      {/each}
    {/if}
    <div class="actions">
      <button onclick={onclose}>Abbrechen</button>
      <button class="primary" onclick={importIt} disabled={!file || !app.project?.writable} data-testid="midi-import-confirm">Importieren</button>
    </div>
  </div>
</div>

<style>
  .backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); display: grid; place-items: center; z-index: 10; }
  .dialog { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 16px; width: min(520px, 92vw); max-height: 80vh; overflow: auto; display: flex; flex-direction: column; gap: 10px; }
  h3 { margin: 0; }
  .channel { border: 1px solid var(--line); border-radius: 6px; padding: 8px; display: flex; flex-wrap: wrap; gap: 8px 14px; }
  .channel strong { width: 100%; }
  label { display: flex; gap: 6px; align-items: center; font-size: 12px; color: var(--muted); }
  select, .text { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 2px; font: inherit; }
  .actions { display: flex; gap: 8px; justify-content: flex-end; }
  .muted { color: var(--muted); margin: 0; font-size: 12px; }
  .error { color: var(--danger); margin: 0; }
</style>
