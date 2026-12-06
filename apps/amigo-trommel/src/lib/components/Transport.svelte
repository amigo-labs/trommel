<script lang="ts">
  import { app } from '../project/app-state.svelte.js';
  import { midi } from '../midi/midi-state.svelte.js';

  const toDb = (peak: number) => (peak > 0 ? 20 * Math.log10(peak) : -Infinity);
  const peak = $derived(Math.max(app.meter.peakLeft, app.meter.peakRight));
  const gainDb = $derived(toDb(app.masterGain));
  const meterWidth = (p: number) => `${Math.max(0, Math.min(1, (toDb(p) + 60) / 60)) * 100}%`;
  const external = $derived(app.draft?.externalParams ?? []);

  function setExternal(name: string, raw: string) {
    const n = Number(raw);
    app.testParams.external[name] = raw.trim() !== '' && Number.isFinite(n) ? n : raw;
  }
</script>

<footer>
  <button class="primary" onclick={() => app.trigger()} disabled={!app.selected} data-testid="trigger">▶ Trigger</button>
  <button class:active={app.looping} onclick={() => app.toggleLoop()} disabled={!app.selected}>Loop</button>
  <label title="Velocity">Vel <input type="range" min="0" max="1" step="0.01" bind:value={app.testParams.velocity} /></label>
  <label title="Pitch (Halbtöne)">Pitch <input class="num" type="number" min="-48" max="48" step="1" bind:value={app.testParams.pitch} /></label>
  <label title="Pan">Pan <input type="range" min="-1" max="1" step="0.01" bind:value={app.testParams.pan} /></label>
  {#each external as name (name)}
    <label>{name} <input class="num" value={String(app.testParams.external[name] ?? '')} onchange={(e) => setExternal(name, e.currentTarget.value)} /></label>
  {/each}
  <button class:active={midi.enabled} onclick={() => midi.toggle()} title={midi.error || 'MIDI In/Out (Web MIDI)'} data-testid="midi-toggle">
    MIDI: {midi.enabled ? '●' : '○'}
  </button>
  {#if midi.enabled}
    <select bind:value={midi.inputMode} title="MIDI-In">
      <option value="voice">In → Voice</option>
      <option value="pads">In → Pads (GM)</option>
    </select>
    <select value={midi.outputId} onchange={(e) => midi.selectOutput(e.currentTarget.value)} title="MIDI-Out">
      <option value="">Out: aus</option>
      {#each midi.outputs as o (o.id)}<option value={o.id}>Out: {o.name}</option>{/each}
    </select>
    {#if midi.lastNote}<code>{midi.lastNote}</code>{/if}
  {/if}
  {#if midi.error}<span class="midi-error">{midi.error}</span>{/if}
  <div class="meter" title="Output-Level" data-testid="meter" data-peak={peak.toFixed(4)}>
    <div class="bar" style:width={meterWidth(app.meter.peakLeft)}></div>
    <div class="bar" style:width={meterWidth(app.meter.peakRight)}></div>
  </div>
  <label>
    Output
    <input type="range" min="0" max="2" step="0.01" value={app.masterGain}
      oninput={(e) => app.setMasterGain(Number(e.currentTarget.value))} />
    <code>{Number.isFinite(gainDb) ? gainDb.toFixed(1) : '-∞'} dB</code>
  </label>
  {#if app.audioDeviceError}
    <span class="device-error" title={app.audioDeviceError} data-testid="audio-device-error">Kein Audiogerät</span>
  {/if}
  <span class="status" data-testid="status">{app.busy ? 'Lädt …' : app.status}</span>
</footer>

<style>
  footer { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: var(--panel); border-top: 1px solid var(--line); flex-wrap: wrap; }
  .meter { width: 140px; display: flex; flex-direction: column; gap: 2px; }
  .bar { height: 5px; background: linear-gradient(90deg, var(--accent-2), var(--accent) 80%, var(--danger)); transition: width 60ms linear; }
  label { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
  label input[type='range'] { width: 70px; }
  .num { width: 56px; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; padding: 2px 4px; font: inherit; }
  .status { margin-left: auto; color: var(--muted); }
  .device-error { color: #f38ba8; font-size: 12px; }
  select { background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 4px; font: inherit; font-size: 12px; }
  .midi-error { color: var(--danger); font-size: 12px; }
</style>
