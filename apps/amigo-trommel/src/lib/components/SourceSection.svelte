<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import NumberField from './NumberField.svelte';
  import Section from './Section.svelte';

  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const ROOTS = Array.from({ length: 8 * 12 }, (_, i) => `${NOTES[i % 12]}${Math.floor(i / 12)}`);
  const duration = $derived(app.audio?.duration ?? 10);
</script>

{#if app.draft}
  {@const src = app.draft.source}
  <Section title="Source">
    <div class="grid">
      <label class="field">
        <span>Sample</span>
        <select bind:value={src.file}>
          {#if !app.samples.some((s) => src.file.endsWith(s.split('/').slice(1).join('/')))}
            <option value={src.file}>{src.file}</option>
          {/if}
          {#each app.samples as path (path)}
            {@const rel = app.selected ? relativeTo(app.selected.file, path) : path}
            <option value={rel}>{path}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Root-Note</span>
        <select bind:value={src.rootNote} data-testid="root-note">
          {#if !ROOTS.includes(String(src.rootNote))}<option value={src.rootNote}>{src.rootNote}</option>{/if}
          {#each ROOTS as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
      <NumberField label="Start-Offset" bind:value={src.startOffset} min={0} max={duration} step={0.001} unit="s" />
      <NumberField label="Detune" bind:value={src.detune} min={-100} max={100} step={1} unit="ct" />
      <label class="check"><input type="checkbox" bind:checked={src.reverse} /> Reverse</label>
      <label class="check"><input type="checkbox" bind:checked={src.loop} data-testid="loop-toggle" /> Loop</label>
      {#if src.loop}
        <NumberField label="Loop Start" bind:value={() => src.loopStart ?? 0, (v) => (src.loopStart = v)} min={0} max={duration} step={0.001} unit="s" />
        <NumberField label="Loop End" bind:value={() => src.loopEnd ?? duration, (v) => (src.loopEnd = v)} min={0} max={duration} step={0.001} unit="s" />
      {/if}
    </div>
  </Section>
{/if}

<script lang="ts" module>
  import { dirname, relative } from '../project/paths.js';
  function relativeTo(voiceFile: string, samplePath: string): string {
    return relative(dirname(voiceFile), samplePath);
  }
</script>

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px 16px; align-items: end; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { color: var(--muted); font-size: 12px; }
  .check { display: flex; gap: 6px; align-items: center; }
  select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
</style>
