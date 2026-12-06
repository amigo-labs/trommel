<script lang="ts">
  import type { Snippet } from 'svelte';
  let { title, children, actions }: { title: string; children: Snippet; actions?: Snippet } = $props();
</script>

<section class="card">
  <header><h3>{title}</h3>{@render actions?.()}</header>
  {@render children()}
</section>

<style>
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  header { display: flex; align-items: center; gap: 8px; }
  h3 { margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); flex: 1; }
</style>
