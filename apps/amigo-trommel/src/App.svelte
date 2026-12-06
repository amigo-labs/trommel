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
  import AgentDialog from './lib/components/AgentDialog.svelte';
  import { agent } from './lib/agent/agent.svelte.js';
  import { onMount } from 'svelte';

  let mode = $state<'voice' | 'pattern'>('voice');
  let agentDialog = $state(false);
  // Desktop: offer to create `project.trommel` (never created unasked).
  let markerMissing = $state(false);

  interface RecentProject { path: string; name: string; exists: boolean }
  let recent = $state.raw<RecentProject[]>([]);

  async function openFs(fs: TauriProjectFs | BrowserProjectFs | undefined) {
    if (!fs) return;
    await app.flushSave();
    await patterns.flush();
    await openProjectReset();
    await app.openProject(fs);
    markerMissing = fs instanceof TauriProjectFs && !fs.hasMarker;
  }

  async function createMarker() {
    if (!(app.project instanceof TauriProjectFs)) return;
    await app.project.createMarker();
    markerMissing = false;
    app.status = 'project.trommel angelegt – Doppelklick darauf öffnet das Projekt';
  }

  async function loadRecent() {
    const { invoke } = await import('@tauri-apps/api/core');
    recent = await invoke<RecentProject[]>('recent_projects');
  }

  // The native menu runs the same actions as the toolbar.
  async function onMenu(id: string) {
    if (id === 'open-project') await openFolder();
    else if (id === 'reload') await app.reload();
    else if (id === 'demo') await openDemo();
    else if (id === 'mode-voice') await setMode('voice');
    else if (id === 'mode-pattern' && app.project) await setMode('pattern');
    else if (id === 'agents') agentDialog = true;
    else if (id === 'agent-undo') await agent.undo();
    else if (id === 'check-updates') app.status = await checkForUpdates();
    else if (id.startsWith('error:')) app.status = id.slice(6);
  }

  async function checkForUpdates(): Promise<string> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string>('update_check');
  }

  onMount(() => {
    void agent.init(setMode);
    if (!isTauri()) return;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      await listen<string>('trommel://menu', (e) => void onMenu(e.payload));
      await listen('trommel://project-opened', async () => {
        await openFs(await TauriProjectFs.current());
        await loadRecent();
      });
      await openFs(await TauriProjectFs.current());
      await loadRecent();
    })().catch((err: unknown) => (app.status = String(err)));
  });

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
      await openFs(fs);
      if (isTauri()) await loadRecent();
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
        {#if markerMissing}
          <button onclick={createMarker} title="Legt project.trommel an, damit ein Doppelklick das Projekt öffnet" data-testid="create-marker">Marker anlegen</button>
        {/if}
      {/if}
      <button onclick={openFolder} disabled={!canOpenFolder} title={canOpenFolder ? '' : 'Benötigt File System Access API (Chromium)'}>
        Projekt öffnen
      </button>
      <button onclick={openDemo}>Demo-Projekt</button>
      {#if agent.available}
        {#if agent.status && agent.status.sessions > 0}
          <span class="ai" data-testid="ai-connected">● AI verbunden</span>
          <button onclick={() => agent.disconnect()}>Trennen</button>
        {/if}
        {#if agent.status && agent.status.undoSteps > 0}
          <button onclick={() => agent.undo()} title="Letzte Agent-Änderung rückgängig machen">↶ Agent ({agent.status.undoSteps})</button>
        {/if}
        <button onclick={() => (agentDialog = true)}>AI-Agents …</button>
      {/if}
    </div>
  </header>
  {#if agentDialog}<AgentDialog onclose={() => (agentDialog = false)} />{/if}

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
        {#if recent.length > 0}
          <h2>Zuletzt geöffnet</h2>
          <ul class="recent" data-testid="recent">
            {#each recent as r (r.path)}
              <li>
                <button disabled={!r.exists} title={r.exists ? r.path : `${r.path} (nicht gefunden)`}
                  onclick={async () => openFs(await TauriProjectFs.openRecent(r.path))}>{r.name}</button>
              </li>
            {/each}
          </ul>
        {/if}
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
  .ai { color: #a6e3a1; font-size: 12px; }
  main { display: grid; grid-template-columns: 240px 1fr; min-height: 0; }
  .welcome { display: grid; grid-template-columns: 1fr; place-items: center; text-align: center; }
  .welcome h2 { margin: 24px 0 8px; font-size: 13px; color: var(--muted); font-weight: 600; }
  .recent { list-style: none; padding: 0; margin: 0; display: grid; gap: 4px; }
  .recent button { width: 100%; }
  .welcome h1 { margin: 0 0 8px; }
  .welcome p { color: var(--muted); }
  .actions { display: flex; gap: 8px; justify-content: center; margin-top: 16px; }
</style>
