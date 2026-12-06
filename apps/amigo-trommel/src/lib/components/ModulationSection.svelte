<script lang="ts">
  import { envelope, lfo, type ModulationSlot } from '@amigo/trommel';
  import { app } from '../project/app-state.svelte.js';
  import EnvelopeGraph from './EnvelopeGraph.svelte';
  import NumberField from './NumberField.svelte';
  import Section from './Section.svelte';

  const BASE_TARGETS = ['amp', 'pitch', 'filter.cutoff', 'filter.resonance', 'pan'];
  const FX_PARAMS: Record<string, string[]> = {
    distortion: ['drive', 'mix'],
    delay: ['time', 'feedback', 'mix'],
    reverb: ['decay', 'mix'],
    chorus: ['rate', 'depth', 'mix'],
    bitcrusher: ['bits', 'sampleRate', 'mix'],
    eq3: ['low', 'mid', 'high'],
  };
  const targets = $derived([
    ...BASE_TARGETS,
    ...[...new Set((app.draft?.fx ?? []).map((f) => f.kind))].flatMap((k) => (FX_PARAMS[k] ?? []).map((p) => `fx.${k}.${p}`)),
  ]);

  function add(kind: 'envelope' | 'lfo') {
    const d = app.draft;
    if (!d) return;
    const slot: ModulationSlot =
      kind === 'envelope'
        ? envelope({ target: 'amp', attack: 0.005, decay: 0.3, sustain: 0.5, release: 0.2 })
        : lfo({ target: 'pan', waveform: 'sine', rate: 2, amount: 0.5 });
    d.modulation = [...(d.modulation ?? []), slot];
  }

  function remove(i: number) {
    const d = app.draft;
    if (!d?.modulation) return;
    d.modulation = d.modulation.filter((_, j) => j !== i);
  }
</script>

{#if app.draft}
  <Section title="Modulation">
    {#snippet actions()}
      <button onclick={() => add('envelope')} data-testid="add-envelope">+ Envelope</button>
      <button onclick={() => add('lfo')}>+ LFO</button>
    {/snippet}
    {#each app.draft.modulation ?? [] as slot, i (i)}
      <div class="slot">
        <div class="head">
          <strong>{slot.kind === 'envelope' ? 'Envelope' : 'LFO'}</strong>
          <select bind:value={slot.target}>
            {#if !targets.includes(slot.target)}<option value={slot.target}>{slot.target}</option>{/if}
            {#each targets as t (t)}<option value={t}>{t}</option>{/each}
          </select>
          <button class="remove" onclick={() => remove(i)} title="Entfernen">×</button>
        </div>
        {#if slot.kind === 'envelope'}
          <div class="body">
            <EnvelopeGraph env={slot} />
            <div class="params">
              <NumberField label="Attack" bind:value={slot.attack} min={0} max={5} step={0.001} unit="s" />
              <NumberField label="Decay" bind:value={slot.decay} min={0} max={5} step={0.001} unit="s" />
              <NumberField label="Sustain" bind:value={slot.sustain} min={0} max={1} />
              <NumberField label="Release" bind:value={slot.release} min={0} max={10} step={0.001} unit="s" />
              <NumberField label="Amount" bind:value={slot.amount} min={-4} max={4} />
              <label class="field"><span>Kurve</span>
                <select bind:value={slot.curve}>
                  <option value="exp">exp</option><option value="linear">linear</option><option value="log">log</option>
                </select>
              </label>
            </div>
          </div>
        {:else}
          <div class="params">
            <label class="field"><span>Wellenform</span>
              <select bind:value={slot.waveform}>
                {#each ['sine', 'triangle', 'square', 'sawtooth', 'random'] as w (w)}<option value={w}>{w}</option>{/each}
              </select>
            </label>
            <NumberField label={slot.sync === 'tempo' ? 'Rate (Beats)' : 'Rate'} bind:value={slot.rate} min={0} max={20} unit={slot.sync === 'tempo' ? 'beats' : 'Hz'} />
            <NumberField label="Amount" bind:value={slot.amount} min={-4} max={4} />
            <NumberField label="Phase" bind:value={slot.phase} min={0} max={1} />
            <label class="field"><span>Sync</span>
              <select bind:value={slot.sync}><option value="free">free</option><option value="tempo">tempo</option></select>
            </label>
          </div>
        {/if}
      </div>
    {:else}
      <p class="empty">Keine Modulation.</p>
    {/each}
  </Section>
{/if}

<style>
  .slot { border: 1px solid var(--line); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
  .head { display: flex; gap: 8px; align-items: center; }
  .remove { margin-left: auto; padding: 0 8px; }
  .body { display: flex; gap: 12px; align-items: flex-start; flex-wrap: wrap; }
  .params { flex: 1; display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px 12px; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { color: var(--muted); font-size: 12px; }
  select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
  .empty { color: var(--muted); margin: 0; }
</style>
