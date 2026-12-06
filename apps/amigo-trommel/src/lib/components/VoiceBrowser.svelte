<script lang="ts">
  import { app } from '../project/app-state.svelte.js';

  const groups = $derived.by(() => {
    const map = new Map<string, typeof app.voices>();
    for (const v of app.voices) map.set(v.group, [...(map.get(v.group) ?? []), v]);
    return [...map].sort(([a], [b]) => a.localeCompare(b));
  });

  let fileInput: HTMLInputElement | undefined = $state();

  let creating = $state(false);
  let newName = $state('');
  let newSample = $state('');

  async function createVoice() {
    if (!newName.trim() || !newSample) return;
    await app.createVoice(newName, newSample);
    creating = false;
    newName = '';
  }

  function onFiles(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    if (input.files) void app.importFiles(input.files);
    input.value = '';
  }
</script>

<aside>
  <div class="list" data-testid="voice-browser">
    {#each groups as [group, voices] (group)}
      <div class="group">{group || 'Voices'}</div>
      {#each voices as voice (voice.id)}
        <button
          class="voice"
          class:selected={voice.id === app.selectedId}
          onclick={() => app.select(voice.id)}
          data-testid="voice-{voice.id}"
        >
          {voice.id}
        </button>
      {/each}
    {:else}
      <p class="empty">Keine Voices in <code>voices/</code>.</p>
    {/each}
    {#if app.problems.length}
      <div class="group problems">Probleme</div>
      {#each app.problems as problem (problem.file + problem.message)}
        <div class="problem" title={problem.message}><code>{problem.file}</code><br />{problem.message}</div>
      {/each}
    {/if}
  </div>
  <div class="footer">
    {#if creating}
      <div class="create">
        <input class="text" placeholder="Name" bind:value={newName} data-testid="new-voice-name" />
        <select bind:value={newSample} data-testid="new-voice-sample">
          <option value="" disabled>Sample wählen</option>
          {#each app.samples as s (s)}<option value={s}>{s}</option>{/each}
        </select>
        <div class="row">
          <button onclick={createVoice} disabled={!newName.trim() || !newSample} data-testid="create-voice">Anlegen</button>
          <button onclick={() => (creating = false)}>Abbrechen</button>
        </div>
      </div>
    {:else}
      <button onclick={() => (creating = true)} disabled={!app.project?.writable || !app.samples.length}>+ Neue Voice</button>
    {/if}
    <input bind:this={fileInput} type="file" accept="audio/*,.wav,.flac,.aif,.aiff,.ogg,.mp3" multiple hidden onchange={onFiles} />
    <button onclick={() => fileInput?.click()} disabled={!app.project?.writable}>Sample importieren</button>
  </div>
</aside>

<style>
  aside { display: flex; flex-direction: column; border-right: 1px solid var(--line); background: var(--panel); min-height: 0; }
  .list { flex: 1; overflow: auto; padding: 8px; }
  .group { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; margin: 10px 4px 4px; }
  .voice { display: block; width: 100%; text-align: left; background: transparent; border-color: transparent; padding: 4px 10px; }
  .voice.selected { background: var(--panel-2); border-color: var(--accent); }
  .empty { color: var(--muted); padding: 8px; }
  .problems { color: var(--danger); }
  .problem { font-size: 12px; color: var(--danger); padding: 4px; overflow-wrap: anywhere; }
  .footer { padding: 8px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 6px; }
  .footer button { width: 100%; }
  .create { display: flex; flex-direction: column; gap: 4px; }
  .create .row { display: flex; gap: 4px; }
  .text, select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 3px; font: inherit; }
</style>
