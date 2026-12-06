<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import Section from './Section.svelte';

  let threshold = $state(0.3);
  const a = $derived(app.analysis);
  const bpm = $derived(app.bpmOverride ?? a?.beats.bpm ?? 0);
  const unsure = $derived((a?.beats.confidence ?? 0) < 0.5);
  const strongOnsets = $derived(a?.onsets.onsets.filter((o) => o.strength >= threshold) ?? []);
  const METHOD: Record<string, string> = {
    zeroCrossing: 'Zero-Crossing',
    amplitudeMatch: 'Amplitude',
    spectralMatch: 'Spektral',
    beatAligned: 'Beat',
  };
</script>

<Section title="Analyse">
  {#snippet actions()}
    <label class="toggle"><input type="checkbox" bind:checked={app.showMarkers.beats} /> Beats</label>
    <label class="toggle"><input type="checkbox" bind:checked={app.showMarkers.onsets} /> Onsets</label>
    <label class="toggle"><input type="checkbox" bind:checked={app.showMarkers.silence} /> Stille</label>
  {/snippet}
  {#if app.analysing && !a}
    <p class="muted">Analysiere …</p>
  {:else if a}
    <div class="stats" data-testid="analysis">
      <div>
        <span>BPM</span>
        <strong data-testid="bpm">{bpm > 0 ? bpm.toFixed(1) : '–'}</strong>
        <em class:unsure>{app.bpmOverride ? 'manuell' : `Konfidenz ${a.beats.confidence.toFixed(2)}${unsure ? ' · unsicher' : ''}`}</em>
      </div>
      <label>
        <span>BPM überschreiben</span>
        <input class="num" type="number" min="20" max="400" step="0.1" value={app.bpmOverride ?? ''} placeholder="auto"
          onchange={(e) => app.setBpm(e.currentTarget.value ? Number(e.currentTarget.value) : null)} />
      </label>
      <div><span>Beats</span><strong>{a.beats.beats.length}</strong></div>
      <div><span>Onsets</span><strong data-testid="onset-count">{a.onsets.onsets.length}</strong></div>
      <div>
        <span>Stille</span>
        <strong>{a.silence.leadingSilence.toFixed(3)} s / {a.silence.trailingSilence.toFixed(3)} s</strong>
        <button onclick={() => app.autoTrim()} disabled={a.silence.leadingSilence <= 0} data-testid="auto-trim">Auto-Trim</button>
      </div>
    </div>
    {#if a.loops.suggestions.length}
      <div class="loops">
        <span class="muted">Loop-Vorschläge</span>
        {#each a.loops.suggestions as l, i (i)}
          <button class="loop" onclick={() => app.applyLoop(l.startSeconds, l.endSeconds)} data-testid="loop-suggestion-{i}">
            {l.startSeconds.toFixed(3)}–{l.endSeconds.toFixed(3)} s
            <meter min="0" max="1" value={l.quality}></meter>
            <em>{METHOD[l.method]}</em>
          </button>
        {/each}
      </div>
    {/if}
    <div class="slices">
      <span class="muted">Slicen</span>
      <button onclick={() => app.slice(a.beats.beats.map((b) => b.timeSeconds))} disabled={!app.project?.writable || a.beats.beats.length < 2}>
        an Beats ({a.beats.beats.length})
      </button>
      <button onclick={() => app.slice(strongOnsets.map((o) => o.timeSeconds))} disabled={!app.project?.writable || strongOnsets.length < 1} data-testid="slice-onsets">
        an Onsets ({strongOnsets.length})
      </button>
      <label class="muted">Stärke ≥ <input type="range" min="0" max="1" step="0.05" bind:value={threshold} /> {threshold.toFixed(2)}</label>
      <button onclick={() => app.selection && app.slice([app.selection.start, app.selection.end]).then(() => undefined)} disabled={!app.project?.writable || !app.selection}>
        Auswahl
      </button>
    </div>
  {/if}
</Section>

<style>
  .stats { display: flex; gap: 24px; flex-wrap: wrap; align-items: flex-end; }
  .stats div, .stats label { display: flex; flex-direction: column; gap: 2px; }
  span, .muted { color: var(--muted); font-size: 12px; }
  em { font-style: normal; font-size: 12px; color: var(--muted); }
  em.unsure { color: var(--accent); }
  .num { width: 80px; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 2px 4px; font: inherit; }
  .loops, .slices { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .loop { display: flex; gap: 6px; align-items: center; font-size: 12px; padding: 2px 8px; }
  meter { width: 50px; }
  .toggle { display: flex; gap: 4px; align-items: center; font-size: 12px; color: var(--muted); }
  .slices label { flex-direction: row; display: flex; gap: 4px; align-items: center; }
</style>
