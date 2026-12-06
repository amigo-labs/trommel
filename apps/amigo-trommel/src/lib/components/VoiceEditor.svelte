<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import Waveform from './Waveform.svelte';

  let dragging = $state(false);

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragging = false;
    if (event.dataTransfer?.files.length) void app.importFiles(event.dataTransfer.files);
  }

  const source = $derived(app.selected?.voice.__voiceDefinition.source);
  const fmt = (n: number, digits = 2) => n.toFixed(digits);
</script>

<section
  class="editor"
  class:dragging
  ondragover={(e) => { e.preventDefault(); dragging = true; }}
  ondragleave={() => (dragging = false)}
  ondrop={onDrop}
  aria-label="Voice-Editor"
>
  {#if app.selected && source}
    <div class="title">
      <h2 data-testid="voice-title">{app.selected.id}</h2>
      <code>{app.selected.file}</code>
    </div>
    <div class="card">
      <div class="label">Source: <code>{source.file}</code></div>
      <Waveform samples={app.audio?.mono ?? null} />
      {#if app.audio}
        <div class="meta" data-testid="sample-meta">
          {app.audio.sampleRate} Hz · {app.audio.channels === 1 ? 'Mono' : `${app.audio.channels} Kanäle`} ·
          {fmt(app.audio.duration, 3)} s
        </div>
      {/if}
    </div>
    <div class="card grid">
      <div><span>Root-Note</span><code>{source.rootNote}</code></div>
      <div><span>Loop</span><code>{source.loop ? 'an' : 'aus'}</code></div>
      <div><span>Start-Offset</span><code>{fmt(source.startOffset, 3)} s</code></div>
      <div><span>Reverse</span><code>{source.reverse ? 'an' : 'aus'}</code></div>
      <div><span>Detune</span><code>{source.detune} ct</code></div>
      <div>
        <span>Polyphonie</span>
        <code>{typeof app.selected.definition.polyphony === 'object' ? `poly ${app.selected.definition.polyphony.poly}` : 'mono'}</code>
      </div>
      <div><span>Ext. Params</span><code>{app.selected.definition.externalParams?.join(', ') || '—'}</code></div>
    </div>
  {:else}
    <div class="empty">Wähle eine Voice oder ziehe ein Sample hierher.</div>
  {/if}
</section>

<style>
  .editor { padding: 16px; overflow: auto; display: flex; flex-direction: column; gap: 12px; }
  .editor.dragging { outline: 2px dashed var(--accent); outline-offset: -8px; }
  .title { display: flex; align-items: baseline; gap: 12px; }
  .title h2 { margin: 0; }
  .title code { color: var(--muted); }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  .label, .meta { color: var(--muted); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 8px 16px; }
  .grid div { display: flex; flex-direction: column; gap: 2px; }
  .grid span { color: var(--muted); font-size: 12px; }
  .empty { color: var(--muted); margin: auto; }
</style>
