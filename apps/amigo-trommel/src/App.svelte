<script lang="ts">
  import { app } from './lib/project/app-state.svelte.js';
  import { BrowserProjectFs, fetchProject } from './lib/project/fs.js';
  import VoiceBrowser from './lib/components/VoiceBrowser.svelte';
  import VoiceEditor from './lib/components/VoiceEditor.svelte';
  import Transport from './lib/components/Transport.svelte';

  const canOpenFolder = BrowserProjectFs.isSupported();

  async function openFolder() {
    try {
      await app.openProject(await BrowserProjectFs.pick());
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') app.status = String(err);
    }
  }

  async function openDemo() {
    await app.openProject(await fetchProject('./demo'));
  }

  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.code === 'Space' && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) {
      event.preventDefault();
      void app.trigger();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="shell">
  <header>
    <div class="brand"><img src="/icon-256.png" alt="" /> amigo-trommel</div>
    <nav>
      <button class="active">Voice-Modus</button>
      <button disabled title="Folgt mit dem Pattern-Modus">Pattern-Modus</button>
    </nav>
    <div class="project">
      {#if app.project}
        <span class="name" data-testid="project-name">{app.project.name}</span>
        <button onclick={() => app.reload()} disabled={app.busy}>Neu laden</button>
      {/if}
      <button onclick={openFolder} disabled={!canOpenFolder} title={canOpenFolder ? '' : 'Benötigt File System Access API (Chromium)'}>
        Projekt öffnen
      </button>
      <button onclick={openDemo}>Demo-Projekt</button>
    </div>
  </header>

  {#if app.project}
    <main>
      <VoiceBrowser />
      <VoiceEditor />
    </main>
  {:else}
    <main class="welcome">
      <div>
        <h1>amigo-trommel</h1>
        <p>Game-Audio-Authoring mit TypeScript als Source-of-Truth.</p>
        <p>Öffne einen <code>.trommel</code>-Projektordner oder probiere das Demo-Projekt.</p>
        <div class="actions">
          <button class="primary" onclick={openFolder} disabled={!canOpenFolder}>Projekt öffnen</button>
          <button onclick={openDemo}>Demo-Projekt</button>
        </div>
      </div>
    </main>
  {/if}

  <Transport />
</div>

<style>
  .shell { display: grid; grid-template-rows: auto 1fr auto; height: 100%; }
  header {
    display: flex; align-items: center; gap: 16px; padding: 8px 12px;
    background: var(--panel); border-bottom: 1px solid var(--line);
  }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; }
  .brand img { width: 22px; height: 22px; image-rendering: pixelated; }
  nav { display: flex; gap: 6px; }
  .project { margin-left: auto; display: flex; gap: 8px; align-items: center; }
  .name { color: var(--muted); }
  main { display: grid; grid-template-columns: 240px 1fr; min-height: 0; }
  .welcome { display: grid; place-items: center; text-align: center; }
  .welcome h1 { margin: 0 0 8px; }
  .welcome p { color: var(--muted); }
  .actions { display: flex; gap: 8px; justify-content: center; margin-top: 16px; }
</style>
