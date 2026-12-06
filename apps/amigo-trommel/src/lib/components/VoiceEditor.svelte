<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import FilterSection from './FilterSection.svelte';
  import AnalysisSection from './AnalysisSection.svelte';
  import FxSection from './FxSection.svelte';
  import ModulationSection from './ModulationSection.svelte';
  import ParamsSection from './ParamsSection.svelte';
  import SampleView from './SampleView.svelte';
  import Section from './Section.svelte';
  import SourceSection from './SourceSection.svelte';

  let dragging = $state(false);

  function onDrop(event: DragEvent) {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    dragging = false;
    void app.importFiles(event.dataTransfer.files);
  }

  const SAVE_LABEL = { saved: 'gespeichert', pending: 'speichert …', readonly: 'nur Vorschau (schreibgeschützt)', error: 'Fehler' };
</script>

<section
  class="editor"
  class:dragging
  ondragover={(e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      dragging = true;
    }
  }}
  ondragleave={() => (dragging = false)}
  ondrop={onDrop}
  aria-label="Voice-Editor"
>
  {#if app.selected && app.draft}
    <div class="title">
      <h2 data-testid="voice-title">{app.selected.id}</h2>
      <code>{app.selected.file}</code>
      <span class="save {app.saveState}" data-testid="save-state">{SAVE_LABEL[app.saveState]}</span>
    </div>
    {#if app.draftError}<p class="error" data-testid="draft-error">{app.draftError}</p>{/if}
    <Section title="Sample">
      <SampleView />
      {#if app.audio}
        <div class="meta" data-testid="sample-meta">
          {app.audio.sampleRate} Hz · {app.audio.channels === 1 ? 'Mono' : `${app.audio.channels} Kanäle`} ·
          {app.audio.duration.toFixed(3)} s
        </div>
      {/if}
    </Section>
    <AnalysisSection />
    <SourceSection />
    <div class="columns">
      <ModulationSection />
      <FilterSection />
    </div>
    <FxSection />
    <ParamsSection />
  {:else}
    <div class="empty">Wähle eine Voice oder ziehe ein Sample hierher.</div>
  {/if}
</section>

<style>
  .editor { padding: 16px; overflow: auto; display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .editor.dragging { outline: 2px dashed var(--accent); outline-offset: -8px; }
  .title { display: flex; align-items: baseline; gap: 12px; }
  .title h2 { margin: 0; }
  .title code { color: var(--muted); }
  .save { margin-left: auto; font-size: 12px; color: var(--muted); }
  .save.pending { color: var(--accent); }
  .save.error { color: var(--danger); }
  .meta { color: var(--muted); font-size: 12px; }
  .columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(380px, 1fr)); gap: 12px; align-items: start; }
  .error { color: var(--danger); margin: 0; }
  .empty { color: var(--muted); margin: auto; }
</style>
