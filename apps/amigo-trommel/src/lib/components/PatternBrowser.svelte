<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import { patterns } from '../pattern/pattern-state.svelte.js';

  let creating = $state(false);
  let name = $state('');
</script>

<aside>
  <div class="list" data-testid="pattern-browser">
    <div class="group">Patterns</div>
    {#each patterns.files as file (file)}
      <button class="item" class:selected={file === patterns.selected} onclick={() => patterns.select(file)} data-testid="pattern-{patterns.label(file)}">
        {patterns.label(file)}{#if file === patterns.selected && patterns.playing}<span class="dot">●</span>{/if}
      </button>
    {:else}
      <p class="empty">Keine Patterns in <code>patterns/</code>.</p>
    {/each}
  </div>
  <div class="footer">
    {#if creating}
      <input class="text" placeholder="Name" bind:value={name} onkeydown={(e) => e.key === 'Enter' && patterns.createPattern(name).then(() => (creating = false))} />
      <button onclick={() => patterns.createPattern(name).then(() => (creating = false))} disabled={!name.trim()}>Anlegen</button>
    {:else}
      <button onclick={() => (creating = true)} disabled={!app.project?.writable}>+ Neues Pattern</button>
    {/if}
  </div>
</aside>

<style>
  aside { display: flex; flex-direction: column; border-right: 1px solid var(--line); background: var(--panel); min-height: 0; }
  .list { flex: 1; overflow: auto; padding: 8px; }
  .group { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; margin: 10px 4px 4px; }
  .item { display: block; width: 100%; text-align: left; background: transparent; border-color: transparent; padding: 4px 10px; }
  .item.selected { background: var(--panel-2); border-color: var(--accent); }
  .dot { color: var(--accent-2); margin-left: 6px; font-size: 10px; }
  .empty { color: var(--muted); padding: 8px; }
  .footer { padding: 8px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
  .footer button { width: 100%; }
  .text { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
</style>
