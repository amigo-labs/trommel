<script lang="ts">
  import { bitcrusher, chorus, delay, distortion, eq3, reverb, type FxSlot } from '@amigo/trommel';
  import { app } from '../project/app-state.svelte.js';
  import NumberField from './NumberField.svelte';
  import Section from './Section.svelte';

  const FACTORIES: Record<FxSlot['kind'], () => FxSlot> = {
    distortion: () => distortion({ drive: 0.3 }),
    delay: () => delay({ time: 0.25, feedback: 0.3, mix: 0.25 }),
    reverb: () => reverb(),
    chorus: () => chorus({ rate: 1, depth: 0.5, mix: 0.5 }),
    bitcrusher: () => bitcrusher({ bits: 8, sampleRate: 11025 }),
    eq3: () => eq3({ low: 0, mid: 0, high: 0 }),
  };
  let adding = $state<FxSlot['kind']>('distortion');
  let dragIndex: number | null = null;

  function add() {
    const d = app.draft;
    if (d) d.fx = [...(d.fx ?? []), FACTORIES[adding]()];
  }

  function remove(i: number) {
    const d = app.draft;
    if (d?.fx) d.fx = d.fx.filter((_, j) => j !== i);
  }

  function move(from: number, to: number) {
    const d = app.draft;
    if (!d?.fx || from === to || to < 0 || to >= d.fx.length) return;
    const fx = [...d.fx];
    const [item] = fx.splice(from, 1);
    if (item) fx.splice(to, 0, item);
    d.fx = fx;
  }
</script>

{#if app.draft}
  <Section title="FX-Chain">
    {#snippet actions()}
      <select bind:value={adding} data-testid="fx-kind">
        {#each Object.keys(FACTORIES) as k (k)}<option value={k}>{k}</option>{/each}
      </select>
      <button onclick={add} data-testid="add-fx">+ FX</button>
    {/snippet}
    {#each app.draft.fx ?? [] as fx, i (i)}
      <div
        class="slot"
        class:bypassed={fx.bypass}
        draggable="true"
        ondragstart={() => (dragIndex = i)}
        ondragover={(e) => e.preventDefault()}
        ondrop={() => {
          if (dragIndex !== null) move(dragIndex, i);
          dragIndex = null;
        }}
        role="listitem"
        data-testid="fx-slot"
      >
        <div class="head">
          <span class="grip" title="Ziehen zum Umordnen">⠿</span>
          <strong>{i + 1}. {fx.kind}</strong>
          <label class="check"><input type="checkbox" bind:checked={() => !!fx.bypass, (v) => (v ? (fx.bypass = true) : delete fx.bypass)} /> Bypass</label>
          <button onclick={() => move(i, i - 1)} disabled={i === 0} title="Nach oben">↑</button>
          <button onclick={() => move(i, i + 1)} disabled={i === (app.draft.fx?.length ?? 0) - 1} title="Nach unten">↓</button>
          <button onclick={() => remove(i)} title="Entfernen">×</button>
        </div>
        <div class="params">
          {#if fx.kind === 'distortion'}
            <label class="field"><span>Typ</span><select bind:value={fx.type}>{#each ['soft', 'hard', 'foldback'] as t (t)}<option value={t}>{t}</option>{/each}</select></label>
            <NumberField label="Drive" bind:value={fx.drive} min={0} max={1} />
            <NumberField label="Mix" bind:value={fx.mix} min={0} max={1} />
          {:else if fx.kind === 'delay'}
            <label class="field"><span>Zeit (s oder 1/8)</span>
              <input class="text" value={String(fx.time)} onchange={(e) => {
                const v = e.currentTarget.value.trim();
                fx.time = /^\d+\/\d+$/.test(v) ? (v as `${number}/${number}`) : Number(v) || 0.25;
              }} />
            </label>
            <NumberField label="Feedback" bind:value={fx.feedback} min={0} max={0.99} />
            <NumberField label="Mix" bind:value={fx.mix} min={0} max={1} />
            <label class="check"><input type="checkbox" bind:checked={fx.pingPong} /> Ping-Pong</label>
          {:else if fx.kind === 'reverb'}
            <label class="field"><span>Typ</span><select bind:value={fx.type}>{#each ['plate', 'hall', 'spring'] as t (t)}<option value={t}>{t}</option>{/each}</select></label>
            <NumberField label="Size" bind:value={fx.size} min={0} max={1} />
            <NumberField label="Decay" bind:value={fx.decay} min={0.05} max={30} unit="s" />
            <NumberField label="Mix" bind:value={fx.mix} min={0} max={1} />
          {:else if fx.kind === 'chorus'}
            <NumberField label="Rate" bind:value={fx.rate} min={0} max={20} unit="Hz" />
            <NumberField label="Depth" bind:value={fx.depth} min={0} max={1} />
            <NumberField label="Mix" bind:value={fx.mix} min={0} max={1} />
          {:else if fx.kind === 'bitcrusher'}
            <NumberField label="Bits" bind:value={fx.bits} min={1} max={16} step={1} />
            <NumberField label="Sample-Rate" bind:value={fx.sampleRate} min={100} max={48000} step={1} unit="Hz" />
            <NumberField label="Mix" bind:value={fx.mix} min={0} max={1} />
          {:else if fx.kind === 'eq3'}
            <NumberField label="Low" bind:value={fx.low} min={-24} max={24} step={0.1} unit="dB" />
            <NumberField label="Mid" bind:value={fx.mid} min={-24} max={24} step={0.1} unit="dB" />
            <NumberField label="High" bind:value={fx.high} min={-24} max={24} step={0.1} unit="dB" />
            <NumberField label="Low-Freq" bind:value={fx.lowFreq} min={20} max={2000} step={1} unit="Hz" />
            <NumberField label="High-Freq" bind:value={fx.highFreq} min={500} max={20000} step={1} unit="Hz" />
          {/if}
        </div>
      </div>
    {:else}
      <p class="empty">Keine Effekte.</p>
    {/each}
  </Section>
{/if}

<style>
  .slot { border: 1px solid var(--line); border-radius: 6px; padding: 8px; display: flex; flex-direction: column; gap: 8px; }
  .slot.bypassed { opacity: 0.55; }
  .head { display: flex; gap: 8px; align-items: center; }
  .head strong { flex: 1; }
  .head button { padding: 0 8px; }
  .grip { cursor: grab; color: var(--muted); }
  .params { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 8px 12px; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { color: var(--muted); font-size: 12px; }
  .check { display: flex; gap: 6px; align-items: center; font-size: 12px; }
  select, .text { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
  .empty { color: var(--muted); margin: 0; }
</style>
