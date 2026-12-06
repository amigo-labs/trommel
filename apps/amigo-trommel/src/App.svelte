<script lang="ts">
  import { untrack } from 'svelte';
  import { app } from './lib/project/app-state.svelte.js';
  import { BrowserProjectFs, TauriProjectFs, fetchProject, isTauri } from './lib/project/fs.js';
  import VoiceBrowser from './lib/components/VoiceBrowser.svelte';
  import VoiceEditor from './lib/components/VoiceEditor.svelte';
  import Transport from './lib/components/Transport.svelte';
  import PatternBrowser from './lib/components/PatternBrowser.svelte';
  import PatternEditor from './lib/components/PatternEditor.svelte';
  import { patterns } from './lib/pattern/pattern-state.svelte.js';

  let mode = $state<'voice' | 'pattern'>('voice');

  async function setMode(next: 'voice' | 'pattern') {
    if (next === mode) return;
    if (next === 'pattern') {
      await app.flushSave();
      await patterns.scan();
      await patterns.evaluate();
    } else {
      await patterns.flush();
    }
    mode = next;
  }

  const canOpenFolder = isTauri() || BrowserProjectFs.isSupported();

  async function openFolder() {
    try {
      const fs = isTauri() ? await TauriProjectFs.pick() : await BrowserProjectFs.pick();
      if (!fs) return;
      await openProjectReset();
      await app.openProject(fs);
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') app.status = String(err);
    }
  }

  async function openProjectReset() {
    patterns.stop();
    patterns.selected = null;
    mode = 'voice';
  }

  async function openDemo() {
    await openProjectReset();
    // `?writable` opens an in-memory, editable copy (used by e2e tests).
    const writable = new URLSearchParams(location.search).has('writable');
    await app.openProject(await fetchProject('./demo', writable));
  }

  // Every edit of the draft: validate, reload into the engine, save the TS file.
  $effect(() => {
    const json = app.draftJson;
    untrack(() => void app.applyDraft(json));
  });

  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (event.code === 'Space' && !['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT'].includes(target.tagName)) {
      event.preventDefault();
      if (mode === 'pattern') void (patterns.playing ? patterns.stop() : patterns.play());
      else void app.trigger();
    }
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="shell">
  <header>
    <div class="brand"><img src="/icon-256.png" alt="" /> amigo-trommel</div>
    <nav>
      <button class:active={mode === 'voice'} onclick={() => setMode('voice')}>Voice-Modus</button>
      <button class:active={mode === 'pattern'} onclick={() => setMode('pattern')} disabled={!app.project} data-testid="mode-pattern">Pattern-Modus</button>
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
      {#if mode === 'voice'}
        <VoiceBrowser />
        <VoiceEditor />
      {:else}
        <PatternBrowser />
        <PatternEditor />
      {/if}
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
