<script lang="ts">
  import type { ParamBindings, PolyphonyConfig } from '@amigo/trommel';
  import { app } from '../project/app-state.svelte.js';
  import NumberField from './NumberField.svelte';
  import Section from './Section.svelte';

  let newParam = $state('');
  let bindingsText = $state('');
  let bindingsError = $state('');

  // Keep the JSON editor in sync when another voice is selected.
  $effect(() => {
    void app.selectedId;
    bindingsText = JSON.stringify(app.draft?.paramBindings ?? {}, null, 2);
    bindingsError = '';
  });

  function addParam() {
    const d = app.draft;
    const name = newParam.trim();
    if (!d || !/^[A-Za-z_$][\w$]*$/.test(name) || d.externalParams?.includes(name)) return;
    d.externalParams = [...(d.externalParams ?? []), name];
    newParam = '';
  }

  function removeParam(name: string) {
    const d = app.draft;
    if (!d) return;
    d.externalParams = (d.externalParams ?? []).filter((p) => p !== name);
    if (!d.externalParams.length) delete d.externalParams;
    if (d.paramBindings && name in d.paramBindings) {
      const { [name]: _, ...rest } = d.paramBindings;
      d.paramBindings = rest;
    }
  }

  function applyBindings() {
    const d = app.draft;
    if (!d) return;
    try {
      const parsed = JSON.parse(bindingsText || '{}') as ParamBindings<string>;
      if (Object.keys(parsed).length) d.paramBindings = parsed;
      else delete d.paramBindings;
      bindingsError = '';
    } catch (err) {
      bindingsError = err instanceof Error ? err.message : String(err);
    }
  }

  const poly = $derived(app.draft?.polyphony ?? 'mono');

  function setPoly(p: PolyphonyConfig) {
    if (app.draft) app.draft.polyphony = p;
  }
</script>

{#if app.draft}
  <Section title="Externalized Parameters">
    <div class="chips">
      {#each app.draft.externalParams ?? [] as p (p)}
        <span class="chip">{p}<button onclick={() => removeParam(p)} title="Entfernen">×</button></span>
      {/each}
      <input class="text" placeholder="neuer Parameter" bind:value={newParam} onkeydown={(e) => e.key === 'Enter' && addParam()} />
      <button onclick={addParam}>+</button>
    </div>
    <label class="field">
      <span>Bindings (JSON, siehe Spec „Externalized Parameters")</span>
      <textarea rows="5" bind:value={bindingsText} onblur={applyBindings} spellcheck="false"></textarea>
    </label>
    {#if bindingsError}<p class="error">{bindingsError}</p>{/if}
  </Section>

  <Section title="Polyphonie">
    <div class="row">
      <label class="check"><input type="radio" checked={poly === 'mono'} onchange={() => setPoly('mono')} /> mono</label>
      <label class="check"><input type="radio" checked={poly !== 'mono'} onchange={() => setPoly({ poly: 4, stealing: 'oldest' })} data-testid="poly" /> poly</label>
      {#if typeof poly === 'object' && app.draft.polyphony && typeof app.draft.polyphony === 'object'}
        {@const p = app.draft.polyphony}
        <NumberField label="Stimmen" bind:value={p.poly} min={1} max={64} step={1} />
        <label class="field"><span>Stealing</span>
          <select bind:value={p.stealing}>
            {#each ['oldest', 'quietest', 'similar'] as s (s)}<option value={s}>{s}</option>{/each}
          </select>
        </label>
      {/if}
    </div>
  </Section>
{/if}

<style>
  .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .chip { background: var(--panel-2); border: 1px solid var(--line); border-radius: 12px; padding: 2px 4px 2px 10px; display: flex; align-items: center; gap: 4px; }
  .chip button { border: none; background: none; padding: 0 4px; }
  .row { display: flex; gap: 16px; align-items: end; flex-wrap: wrap; }
  .field { display: flex; flex-direction: column; gap: 2px; }
  .field span { color: var(--muted); font-size: 12px; }
  .check { display: flex; gap: 6px; align-items: center; }
  textarea, select, .text { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 4px; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 12px; }
  .error { color: var(--danger); margin: 0; font-size: 12px; }
</style>
