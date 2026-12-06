<script lang="ts">
  import { onMount } from 'svelte';
  import { agent } from '../agent/agent.svelte.js';

  let { onclose }: { onclose: () => void } = $props();
  let copied = $state(false);
  const status = $derived(agent.status);

  onMount(() => {
    agent.busy('a dialog is open');
    return () => agent.busy(null);
  });

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<div class="backdrop" role="presentation" onclick={onclose}>
  <div class="dialog" role="dialog" aria-modal="true" aria-label="AI-Agents" tabindex="-1" onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.key === 'Escape' && onclose()}>
    <h2>AI-Agents</h2>
    <label class="toggle">
      <input type="checkbox" checked={status?.enabled ?? false} onchange={(e) => agent.setEnabled(e.currentTarget.checked)} data-testid="agent-enabled" />
      AI-Agents dürfen Trommel steuern
    </label>
    <p class="help">
      Startet einen MCP-Server nur auf diesem Rechner (127.0.0.1). Agents wie Claude Code können dann Voices und Patterns
      des offenen Projekts lesen, ändern, rendern und analysieren. Jede Änderung lässt sich einzeln rückgängig machen.
    </p>
    {#if status?.enabled}
      {#if status.error}<p class="error">Endpunkt konnte nicht starten: {status.error}</p>{/if}
      {#if status.portChanged}<p class="warn">Port geändert – Client-Konfiguration aktualisieren.</p>{/if}
      <div class="field">
        <span>Client-Befehl</span>
        <code class="command">{status.command}</code>
        <button onclick={() => copy(status.command)}>{copied ? 'Kopiert' : 'Kopieren'}</button>
      </div>
      <div class="field">
        <span>Token</span>
        <code>{status.token.slice(0, 8)}…{status.token.slice(-4)}</code>
        <button onclick={() => agent.regenerateToken()}>Token neu erzeugen</button>
      </div>
      <p class="help">Verbundene Sessions: {status.sessions}</p>
    {/if}
    <div class="actions"><button class="primary" onclick={onclose}>Schließen</button></div>
  </div>
</div>

<style>
  .backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); display: grid; place-items: center; z-index: 20; }
  .dialog { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 16px 20px; width: min(640px, 92vw); }
  h2 { margin: 0 0 12px; font-size: 16px; }
  .toggle { display: flex; gap: 8px; align-items: center; font-weight: 600; }
  .help { color: var(--muted); font-size: 12px; }
  .field { display: grid; grid-template-columns: 100px 1fr auto; gap: 8px; align-items: center; margin: 8px 0; }
  .field span { color: var(--muted); font-size: 12px; }
  code { overflow-wrap: anywhere; font-size: 11px; }
  .command { user-select: all; }
  .error { color: #f38ba8; }
  .warn { color: #f9e2af; }
  .actions { display: flex; justify-content: flex-end; margin-top: 12px; }
</style>
