<script lang="ts">
  import { compressor, eq3, limiter, reverb, delay, type MixerFxConfig } from '@amigo/trommel';
  import { patterns } from '../pattern/pattern-state.svelte.js';
  import Section from './Section.svelte';

  const FX: Record<string, () => MixerFxConfig> = {
    compressor: () => compressor(),
    eq3: () => eq3({ low: 0, mid: 0, high: 0 }),
    reverb: () => reverb(),
    delay: () => delay({ time: '1/8', feedback: 0.3, mix: 0.2 }),
    limiter: () => limiter(),
  };
  const voices = $derived([...new Set(patterns.tracks.flatMap((t) => (t.voice ? [t.voice] : [])))]);
  const mixer = $derived(patterns.def?.mixer);
  let trackFx = $state('compressor');
  let masterFx = $state('limiter');

  function num(e: Event) {
    return Number((e.currentTarget as HTMLInputElement).value);
  }
</script>

<Section title="Mixer">
  <div class="rows">
    {#each voices as voice (voice)}
      {@const t = mixer?.tracks?.[voice] ?? {}}
      <div class="row" data-testid="mixer-{voice}">
        <strong>{voice}</strong>
        <label>Gain <input type="range" min="0" max="2" step="0.01" value={t.gain ?? 1} onchange={(e) => patterns.setTrackMix(voice, { gain: num(e) })} /></label>
        <label>Pan <input type="range" min="-1" max="1" step="0.01" value={t.pan ?? 0} onchange={(e) => patterns.setTrackMix(voice, { pan: num(e) || undefined })} /></label>
        <button class:active={t.solo} onclick={() => patterns.setTrackMix(voice, { solo: t.solo ? undefined : true })}>S</button>
        <button class:active={t.mute} onclick={() => patterns.setTrackMix(voice, { mute: t.mute ? undefined : true })} data-testid="mute-{voice}">M</button>
        <span class="fx">
          {#each t.fx ?? [] as fx, i (i)}
            <span class="chip">{fx.kind}<button onclick={() => patterns.setTrackMix(voice, { fx: (t.fx ?? []).filter((_, j) => j !== i) })}>×</button></span>
          {/each}
          <select bind:value={trackFx}>{#each Object.keys(FX) as k (k)}<option value={k}>{k}</option>{/each}</select>
          <button onclick={() => patterns.setTrackMix(voice, { fx: [...(t.fx ?? []), FX[trackFx]!()] })}>+ FX</button>
        </span>
      </div>
    {/each}
    <div class="row">
      <strong>Master</strong>
      <label>Gain <input type="range" min="0" max="2" step="0.01" value={mixer?.master?.gain ?? 1}
        onchange={(e) => patterns.updateMixer((m) => (m.master = { ...m.master, gain: num(e) }))} /></label>
      <span class="fx">
        {#each mixer?.master?.fx ?? [] as fx, i (i)}
          <span class="chip">{fx.kind}<button onclick={() => patterns.setMasterFx((mixer?.master?.fx ?? []).filter((_, j) => j !== i))}>×</button></span>
        {/each}
        <select bind:value={masterFx}>{#each Object.keys(FX) as k (k)}<option value={k}>{k}</option>{/each}</select>
        <button onclick={() => patterns.setMasterFx([...(mixer?.master?.fx ?? []), FX[masterFx]!()])}>+ FX</button>
      </span>
    </div>
  </div>
  <p class="hint">FX-Parameter und Send-Busse werden im Code bearbeitet (<code>mixer</code> in <code>definePattern</code>).</p>
</Section>

<style>
  .rows { display: flex; flex-direction: column; gap: 6px; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .row strong { width: 70px; }
  label { display: flex; gap: 4px; align-items: center; color: var(--muted); font-size: 12px; }
  label input { width: 90px; }
  .row > button { padding: 1px 8px; }
  .fx { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
  .chip { background: var(--panel-2); border: 1px solid var(--line); border-radius: 10px; padding: 0 2px 0 8px; font-size: 12px; }
  .chip button { border: none; background: none; padding: 0 4px; }
  select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; font: inherit; font-size: 12px; }
  .fx > button { padding: 1px 6px; font-size: 12px; }
  .hint { color: var(--muted); font-size: 12px; margin: 0; }
</style>
