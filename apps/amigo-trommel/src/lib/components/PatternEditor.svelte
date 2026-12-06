<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import { patterns } from '../pattern/pattern-state.svelte.js';
  import { RESOLUTIONS } from '../pattern/grid.js';
  import { patternToMidi, voicePool, writeMidiFile } from '@amigo/trommel';
  import CodeEditor from './CodeEditor.svelte';
  import MidiImportDialog from './MidiImportDialog.svelte';
  import MixerPanel from './MixerPanel.svelte';
  import PatternPlot from './PatternPlot.svelte';
  import Section from './Section.svelte';

  let newVoice = $state('');
  let importing = $state(false);
  let exportCycles = $state(1);

  function exportMidi() {
    if (!patterns.def || !patterns.selected) return;
    const pool = voicePool(Object.fromEntries(app.voices.map((v) => [v.id, v.definition])));
    const bytes = writeMidiFile(patternToMidi(patterns.def, pool, { cycles: exportCycles }));
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'audio/midi' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${patterns.label(patterns.selected)}.mid`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const playStep = $derived(patterns.playing ? Math.floor((patterns.cycle % 1) * patterns.resolution) : -1);
  const SAVE = { saved: 'gespeichert', pending: 'speichert …', readonly: 'nur Vorschau (schreibgeschützt)', error: 'Fehler' };

  function stepClick(e: MouseEvent, track: number, step: number) {
    patterns.editStep(track, step, e.shiftKey ? 'probability' : e.altKey ? 'velocity' : 'toggle');
  }

  function stepContext(e: MouseEvent, track: number, step: number) {
    e.preventDefault();
    patterns.editStep(track, step, 'velocity');
  }
</script>

{#if importing}<MidiImportDialog onclose={() => (importing = false)} />{/if}

<section class="editor">
  {#if patterns.selected}
    <div class="title">
      <h2 data-testid="pattern-title">{patterns.label(patterns.selected)}</h2>
      <code>{patterns.selected}</code>
      <span class="save">{SAVE[patterns.saveState]}</span>
    </div>
    <div class="toolbar">
      {#if patterns.playing}
        <button class="primary" onclick={() => patterns.stop()} data-testid="pattern-stop">⏹ Stop</button>
      {:else}
        <button class="primary" onclick={() => patterns.play()} disabled={!patterns.def} data-testid="pattern-play">▶ Play</button>
      {/if}
      <span class="cycle" data-testid="cycle">Cycle {patterns.playing ? (Math.floor(patterns.cycle) + 1) : '–'}</span>
      <label>Tempo <input class="num" type="number" min="20" max="400" value={patterns.def?.tempo ?? 120}
        onchange={(e) => patterns.setOption('tempo', Number(e.currentTarget.value))} data-testid="tempo" /> BPM</label>
      <label>Steps
        <select value={patterns.resolution} onchange={(e) => patterns.setResolution(Number(e.currentTarget.value))}>
          {#each RESOLUTIONS as n (n)}<option value={n}>{n}</option>{/each}
        </select>
      </label>
      <label>Swing <input type="range" min="0" max="1" step="0.05" value={patterns.def?.swing ?? 0}
        onchange={(e) => patterns.setOption('swing', Number(e.currentTarget.value) || undefined)} /></label>
      <label>Humanize <input class="num" type="number" min="0" max="10" step="1" value={patterns.def?.humanize ?? 0}
        onchange={(e) => patterns.setOption('humanize', Number(e.currentTarget.value) || undefined)} /> ms</label>
      <div class="midi">
        <button onclick={exportMidi} disabled={!patterns.def} title="Als .mid exportieren" data-testid="midi-export">MIDI-Export</button>
        <input class="num" type="number" min="1" max="64" bind:value={exportCycles} title="Cycles (Takte)" />
        <button onclick={() => (importing = true)} disabled={!app.project?.writable} data-testid="midi-import">MIDI-Import</button>
      </div>
      <div class="views">
        <button class:active={!patterns.wholeCode} onclick={() => (patterns.wholeCode = false)}>Grid</button>
        <button class:active={patterns.wholeCode} onclick={() => (patterns.wholeCode = true)} data-testid="code-view">Code</button>
      </div>
    </div>
    {#if patterns.error}<p class="error" data-testid="pattern-error">{patterns.error}</p>{/if}
    {#if patterns.unknownSounds.length}<p class="warn">Keine Voice für: {patterns.unknownSounds.join(', ')}</p>{/if}

    {#if patterns.wholeCode}
      <div class="code-layout">
        <CodeEditor
          value={patterns.source}
          voices={app.voices.map((v) => v.id)}
          onrun={(code) => patterns.setSource(code)}
          onstop={() => patterns.stop()}
        />
        <div class="side">
          <PatternPlot />
          <p class="hint"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> auswerten &amp; speichern · <kbd>Ctrl</kbd>+<kbd>.</kbd> Stop</p>
        </div>
      </div>
    {:else}
      <Section title="Tracks">
        <div class="grid" style:--steps={patterns.resolution} data-testid="grid">
          {#each patterns.tracks as track (track.index)}
            {@const asCode = !track.grid || patterns.codeTracks[track.index]}
            <div class="track" data-testid="track-{track.index}">
              <div class="head">
                <strong title={track.code}>{track.grid?.sound ?? track.voice ?? `Track ${track.index + 1}`}</strong>
                <button class:active={!asCode} disabled={!track.grid} onclick={() => (patterns.codeTracks[track.index] = false)} title="Grid">G</button>
                <button class:active={asCode} onclick={() => (patterns.codeTracks[track.index] = true)} title="Code">C</button>
                <button onclick={() => patterns.moveTrack(track.index, track.index - 1)} disabled={track.index === 0} title="Nach oben">↑</button>
                <button onclick={() => patterns.removeTrack(track.index)} title="Track entfernen">×</button>
              </div>
              {#if asCode}
                <div class="track-code">
                  <input class="text" value={track.code} onchange={(e) => patterns.setTrackCode(track.index, e.currentTarget.value)} data-testid="track-code-{track.index}" />
                  {#if !track.grid}<span class="hint">Dieser Track enthält Strudel-Features, die nicht im Grid darstellbar sind. Nur Code-Editing möglich.</span>{/if}
                </div>
              {:else if track.grid}
                <div class="steps">
                  {#each track.grid.steps as step, i (i)}
                    <button
                      class="step"
                      class:on={step.on}
                      class:beat={i % (patterns.resolution / 4) === 0}
                      class:now={i === playStep}
                      style:--v={step.velocity}
                      style:--p={step.probability}
                      onclick={(e) => stepClick(e, track.index, i)}
                      oncontextmenu={(e) => stepContext(e, track.index, i)}
                      title="Klick: an/aus · Shift: 50 % · Alt/Rechtsklick: Velocity"
                      data-testid="step-{track.index}-{i}"
                    >{step.probability < 1 && step.on ? '?' : ''}</button>
                  {/each}
                </div>
              {/if}
            </div>
          {:else}
            <p class="hint">Keine <code>stack(...)</code>-Tracks gefunden – bearbeite das Pattern in der Code-Ansicht.</p>
          {/each}
          <div class="add">
            <select bind:value={newVoice} data-testid="add-track-voice">
              <option value="" disabled>Voice wählen</option>
              {#each app.voices as v (v.id)}<option value={v.id}>{v.id}</option>{/each}
            </select>
            <button onclick={() => newVoice && patterns.addTrack(newVoice)} disabled={!newVoice} data-testid="add-track">+ Track</button>
          </div>
        </div>
      </Section>
      <PatternPlot />
    {/if}
    <MixerPanel />
  {:else}
    <div class="empty">Wähle oder erstelle ein Pattern.</div>
  {/if}
</section>

<style>
  .editor { padding: 16px; overflow: auto; display: flex; flex-direction: column; gap: 12px; min-height: 0; }
  .title { display: flex; align-items: baseline; gap: 12px; }
  .title h2 { margin: 0; }
  .title code, .save { color: var(--muted); }
  .save { margin-left: auto; font-size: 12px; }
  .toolbar { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
  .toolbar label { display: flex; gap: 6px; align-items: center; color: var(--muted); font-size: 12px; }
  .cycle { font-variant-numeric: tabular-nums; color: var(--accent-2); min-width: 64px; }
  .views { margin-left: auto; display: flex; gap: 4px; }
  .midi { display: flex; gap: 4px; align-items: center; }
  .midi .num { width: 44px; }
  .num, select, .text { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 2px 4px; font: inherit; }
  .num { width: 60px; }
  .grid { display: flex; flex-direction: column; gap: 6px; }
  .track { display: grid; grid-template-columns: 210px 1fr; gap: 8px; align-items: center; }
  .head { display: flex; gap: 4px; align-items: center; }
  .head strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .head button { padding: 0 6px; font-size: 12px; }
  .steps { display: grid; grid-template-columns: repeat(var(--steps), 1fr); gap: 2px; }
  .step { height: 26px; padding: 0; border-radius: 3px; background: #23232f; font-size: 11px; color: #1b1200; }
  .step.beat { background: #2c2c3b; }
  .step.on { background: var(--accent); opacity: calc(0.35 + 0.65 * var(--v)); }
  .step.now { outline: 2px solid var(--accent-2); }
  .track-code { display: flex; flex-direction: column; gap: 2px; }
  .track-code .text { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 12px; width: 100%; }
  .add { display: flex; gap: 6px; margin-top: 4px; }
  .code-layout { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: start; }
  .side { display: flex; flex-direction: column; gap: 8px; }
  .hint { color: var(--muted); font-size: 12px; margin: 0; }
  .error { color: var(--danger); margin: 0; white-space: pre-wrap; }
  .warn { color: var(--accent); margin: 0; }
  .empty { color: var(--muted); margin: auto; }
</style>
