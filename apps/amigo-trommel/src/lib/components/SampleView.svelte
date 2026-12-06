<script lang="ts">
  import { app } from '../project/app-state.svelte.js';

  const HEIGHT = 150;
  let width = $state(600);
  let waveCanvas: HTMLCanvasElement | undefined = $state();
  let specCanvas: HTMLCanvasElement | undefined = $state();
  let dragStart: number | null = null;

  const duration = $derived(app.audio?.duration ?? 1);
  const span = $derived(Math.max(0.001, app.view.to - app.view.from));
  const toX = (t: number) => ((t - app.view.from) / span) * width;
  const toTime = (x: number) => Math.min(duration, Math.max(0, app.view.from + (x / width) * span));
  const source = $derived(app.draft?.source);
  const markers = $derived(app.selectedId ? (app.markers[app.selectedId] ?? []) : []);

  function setupCanvas(canvas: HTMLCanvasElement) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.floor(HEIGHT * dpr);
    const ctx = canvas.getContext('2d');
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }

  // Waveform (min/max per pixel column of the visible window).
  $effect(() => {
    const audio = app.audio;
    if (!waveCanvas) return;
    const ctx = setupCanvas(waveCanvas);
    if (!ctx) return;
    const mid = HEIGHT / 2;
    ctx.clearRect(0, 0, width, HEIGHT);
    ctx.strokeStyle = '#34344a';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();
    if (!audio) return;
    const samples = audio.mono;
    const first = app.view.from * audio.sampleRate;
    const per = (span * audio.sampleRate) / width;
    ctx.fillStyle = '#ff9f43';
    for (let x = 0; x < width; x++) {
      const start = Math.floor(first + x * per);
      const end = Math.max(start + 1, Math.floor(first + (x + 1) * per));
      let min = 1;
      let max = -1;
      for (let i = Math.max(0, start); i < end && i < samples.length; i++) {
        const s = samples[i] ?? 0;
        if (s < min) min = s;
        if (s > max) max = s;
      }
      if (max < min) continue;
      ctx.fillRect(x, mid - max * mid, 1, Math.max(1, (max - min) * mid));
    }
  });

  // Spectrogram (log frequency axis, -100..0 dB).
  $effect(() => {
    const spec = app.spectrogram;
    if (!specCanvas) return;
    const ctx = setupCanvas(specCanvas);
    if (!ctx) return;
    ctx.fillStyle = '#0b0b10';
    ctx.fillRect(0, 0, width, HEIGHT);
    if (!spec || spec.frames === 0) return;
    // ImageData is in device pixels (the context transform does not apply).
    const pw = specCanvas.width;
    const ph = specCanvas.height;
    const image = ctx.createImageData(pw, ph);
    const nyquist = spec.sampleRate / 2;
    const fMin = 30;
    for (let y = 0; y < ph; y++) {
      const freq = fMin * Math.pow(nyquist / fMin, 1 - y / (ph - 1));
      const bin = Math.min(spec.bins - 1, Math.round((freq / nyquist) * (spec.bins - 1)));
      for (let x = 0; x < pw; x++) {
        const t = app.view.from + (x / pw) * span;
        const frame = Math.min(spec.frames - 1, Math.max(0, Math.round((t * spec.sampleRate) / spec.hop)));
        const db = spec.data[frame * spec.bins + bin] ?? -200;
        const v = Math.max(0, Math.min(1, (db + 100) / 100));
        const o = (y * pw + x) * 4;
        image.data[o] = 255 * Math.min(1, v * 1.6);
        image.data[o + 1] = 255 * Math.max(0, v * 1.4 - 0.5);
        image.data[o + 2] = 255 * Math.max(0, 0.6 - Math.abs(v - 0.35)) * 1.2;
        image.data[o + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  });

  function onWheel(e: WheelEvent) {
    if (!app.audio) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const anchor = toTime(e.clientX - rect.left);
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    zoom(factor, anchor);
  }

  function zoom(factor: number, anchor = (app.view.from + app.view.to) / 2) {
    const newSpan = Math.min(duration, Math.max(0.005, span * factor));
    let from = anchor - ((anchor - app.view.from) / span) * newSpan;
    from = Math.max(0, Math.min(duration - newSpan, from));
    app.view = { from, to: from + newSpan };
  }

  function pointerTime(e: PointerEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return toTime(e.clientX - rect.left);
  }

  function onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragStart = pointerTime(e);
    app.selection = null;
  }

  function onMove(e: PointerEvent) {
    if (dragStart === null) return;
    const t = pointerTime(e);
    app.selection = { start: Math.min(dragStart, t), end: Math.max(dragStart, t) };
  }

  function onUp() {
    dragStart = null;
    if (app.selection && app.selection.end - app.selection.start < 0.002) app.selection = null;
  }

  const fmt = (t: number) => t.toFixed(3);
</script>

<div class="toolbar">
  <div class="group" role="group" aria-label="Ansicht">
    {#each [['waveform', 'Waveform'], ['spectrogram', 'Spektrogramm'], ['both', 'Beide']] as [mode, label] (mode)}
      <button class:active={app.viewMode === mode} onclick={() => (app.viewMode = mode as typeof app.viewMode)}>{label}</button>
    {/each}
  </div>
  <div class="group">
    <button onclick={() => zoom(0.5)} title="Zoom in">+</button>
    <button onclick={() => zoom(2)} title="Zoom out">−</button>
    <button onclick={() => (app.view = { from: 0, to: duration })}>Alles</button>
  </div>
  {#if app.selection}
    <div class="group" data-testid="selection-actions">
      <span class="sel">{fmt(app.selection.start)}–{fmt(app.selection.end)} s</span>
      <button onclick={() => app.playSelection()}>▶ Auswahl</button>
      <button onclick={() => app.selectionTo('loop')} data-testid="selection-to-loop">→ Loop</button>
      <button onclick={() => app.selectionTo('start')}>→ Start</button>
    </div>
  {/if}
</div>

<div
  class="view"
  bind:clientWidth={width}
  onwheel={onWheel}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  ondblclick={(e) => app.addMarker(toTime(e.offsetX))}
  role="application"
  aria-label="Sample-Ansicht: ziehen = Auswahl, Mausrad = Zoom, Doppelklick = Marker"
  data-testid="sample-view"
>
  {#if app.viewMode !== 'spectrogram'}
    <canvas bind:this={waveCanvas} style:height="{HEIGHT}px" data-testid="waveform"></canvas>
  {/if}
  {#if app.viewMode !== 'waveform'}
    <canvas bind:this={specCanvas} style:height="{HEIGHT}px" data-testid="spectrogram"></canvas>
  {/if}
  <div class="overlay">
    {#if app.selection}
      <div class="selection" style:left="{toX(app.selection.start)}px" style:width="{toX(app.selection.end) - toX(app.selection.start)}px"></div>
    {/if}
    {#if source}
      {#if source.startOffset > 0}
        <div class="label start" style:left="{toX(source.startOffset)}px"><span>Start</span></div>
      {/if}
      {#if source.loop}
        <div class="label loop" style:left="{toX(source.loopStart ?? 0)}px"><span>Loop Start</span></div>
        <div class="label loop" style:left="{toX(source.loopEnd ?? duration)}px"><span>Loop End</span></div>
      {/if}
    {/if}
    {#if app.analysis}
      {#if app.showMarkers.silence}
        {#if app.analysis.silence.leadingSilence > 0}
          <div class="silence" style:left="0px" style:width="{toX(app.analysis.silence.leadingSilence)}px"></div>
        {/if}
        {#if app.analysis.silence.trailingSilence > 0}
          <div class="silence" style:left="{toX(duration - app.analysis.silence.trailingSilence)}px" style:width="{width - toX(duration - app.analysis.silence.trailingSilence)}px"></div>
        {/if}
        {#each app.analysis.silence.internalSilence as r, i (i)}
          <div class="silence" style:left="{toX(r.startSeconds)}px" style:width="{toX(r.endSeconds) - toX(r.startSeconds)}px"></div>
        {/each}
      {/if}
      {#if app.showMarkers.beats}
        {#each app.analysis.beats.beats as b, i (i)}
          <div class="beat" class:down={app.analysis.beats.downbeats.includes(i)} style:left="{toX(b.timeSeconds)}px"></div>
        {/each}
      {/if}
      {#if app.showMarkers.onsets}
        {#each app.analysis.onsets.onsets as o, i (i)}
          <div class="onset" style:left="{toX(o.timeSeconds)}px" style:opacity={0.4 + 0.6 * o.strength} title="Onset {o.timeSeconds.toFixed(3)} s · {Math.round(o.spectralCentroid)} Hz"></div>
        {/each}
      {/if}
    {/if}
    {#each markers as m (m.id)}
      <div class="label marker" style:left="{toX(m.time)}px">
        <span>{m.label} <button onclick={() => app.removeMarker(m.id)} title="Marker entfernen">×</button></span>
      </div>
    {/each}
  </div>
</div>

<style>
  .toolbar { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
  .group { display: flex; gap: 4px; align-items: center; }
  .group button { padding: 3px 8px; font-size: 12px; }
  .sel { color: var(--muted); font-size: 12px; }
  .view { position: relative; background: #111118; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; user-select: none; cursor: crosshair; }
  canvas { display: block; width: 100%; }
  .overlay { position: absolute; inset: 0; pointer-events: none; }
  .selection { position: absolute; top: 0; bottom: 0; background: rgba(77, 212, 172, 0.18); border-left: 1px solid var(--accent-2); border-right: 1px solid var(--accent-2); }
  .label { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px dashed; }
  .label span { position: absolute; top: 2px; left: 3px; font-size: 10px; white-space: nowrap; padding: 0 3px; border-radius: 3px; background: rgba(0, 0, 0, 0.6); }
  .label button { pointer-events: auto; padding: 0 3px; font-size: 10px; border: none; background: none; }
  .start { border-color: var(--accent-2); color: var(--accent-2); }
  .loop { border-color: #a78bfa; color: #a78bfa; }
  .marker { border-color: #f9e2af; color: #f9e2af; }
  .silence { position: absolute; top: 0; bottom: 0; background: rgba(0, 0, 0, 0.45); }
  .beat { position: absolute; top: 0; bottom: 0; width: 0; border-left: 1px solid rgba(96, 165, 250, 0.6); }
  .beat.down { border-left: 2px solid rgba(96, 165, 250, 0.95); }
  .onset { position: absolute; bottom: 3px; width: 6px; height: 6px; margin-left: -3px; border-radius: 50%; background: #c0c0d0; }
</style>
