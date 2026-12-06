<script lang="ts">
  import { filter, filterResponse, type FilterType } from '@amigo/trommel';
  import { app } from '../project/app-state.svelte.js';
  import NumberField from './NumberField.svelte';
  import Section from './Section.svelte';

  const W = 260;
  const H = 70;
  const FREQS = new Float32Array(Array.from({ length: W }, (_, i) => 20 * Math.pow(1000, i / (W - 1))));
  let curve = $state('');

  const type = $derived<FilterType>(app.draft?.filter?.type ?? 'bypass');

  function setType(t: FilterType) {
    const d = app.draft;
    if (!d) return;
    if (t === 'bypass') delete d.filter;
    else d.filter = d.filter ? { ...d.filter, type: t } : filter({ type: t, cutoff: 1000 });
  }

  $effect(() => {
    const f = app.draft?.filter;
    if (!f) {
      curve = '';
      return;
    }
    const config = { ...f };
    void filterResponse(config, 48000, FREQS).then((mags) => {
      const y = (m: number) => {
        const db = 20 * Math.log10(Math.max(1e-6, m));
        return Math.min(H, Math.max(0, H / 2 - (db / 24) * (H / 2)));
      };
      curve = `M${Array.from(mags, (m, i) => `${i},${y(m).toFixed(1)}`).join(' L')}`;
    });
  });
</script>

{#if app.draft}
  <Section title="Filter">
    <div class="row">
      <label class="field"><span>Typ</span>
        <select value={type} onchange={(e) => setType(e.currentTarget.value as FilterType)} data-testid="filter-type">
          {#each ['bypass', 'lowpass', 'highpass', 'bandpass', 'notch'] as t (t)}<option value={t}>{t}</option>{/each}
        </select>
      </label>
      {#if curve}
        <svg width={W} height={H} viewBox="0 0 {W} {H}" aria-label="Frequenzgang" data-testid="filter-curve">
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="var(--line)" />
          <path d={curve} fill="none" stroke="var(--accent)" stroke-width="1.5" />
        </svg>
      {/if}
    </div>
    {#if app.draft.filter}
      {@const f = app.draft.filter}
      <div class="params">
        <NumberField label="Cutoff" bind:value={f.cutoff} min={20} max={20000} step={1} unit="Hz" />
        <NumberField label="Resonance" bind:value={f.resonance} min={0} max={1} />
        <NumberField label="Drive" bind:value={f.drive} min={0} max={1} />
      </div>
    {/if}
  </Section>
{/if}

<style>
  .row { display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  svg { background: #111118; border-radius: 4px; }
  .params { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 8px 12px; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { color: var(--muted); font-size: 12px; }
  select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
</style>
