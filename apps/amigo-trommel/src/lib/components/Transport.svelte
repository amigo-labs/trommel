<script lang="ts">
  import { app } from '../project/app-state.svelte.js';

  const toDb = (peak: number) => (peak > 0 ? 20 * Math.log10(peak) : -Infinity);
  const peak = $derived(Math.max(app.meter.peakLeft, app.meter.peakRight));
  const gainDb = $derived(toDb(app.masterGain));
  const meterWidth = (p: number) => `${Math.max(0, Math.min(1, (toDb(p) + 60) / 60)) * 100}%`;
</script>

<footer>
  <button class="primary" onclick={() => app.trigger()} disabled={!app.selected} data-testid="trigger">▶ Trigger</button>
  <button class:active={app.looping} onclick={() => app.toggleLoop()} disabled={!app.selected}>Loop</button>
  <div class="meter" title="Output-Level" data-testid="meter" data-peak={peak.toFixed(4)}>
    <div class="bar" style:width={meterWidth(app.meter.peakLeft)}></div>
    <div class="bar" style:width={meterWidth(app.meter.peakRight)}></div>
  </div>
  <label>
    Output
    <input type="range" min="0" max="2" step="0.01" value={app.masterGain}
      oninput={(e) => app.setMasterGain(Number((e.currentTarget as HTMLInputElement).value))} />
    <code>{Number.isFinite(gainDb) ? gainDb.toFixed(1) : '-∞'} dB</code>
  </label>
  <span class="status" data-testid="status">{app.busy ? 'Lädt …' : app.status}</span>
</footer>

<style>
  footer { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: var(--panel); border-top: 1px solid var(--line); }
  .meter { width: 160px; display: flex; flex-direction: column; gap: 2px; }
  .bar { height: 5px; background: linear-gradient(90deg, var(--accent-2), var(--accent) 80%, var(--danger)); transition: width 60ms linear; }
  label { display: flex; align-items: center; gap: 6px; color: var(--muted); }
  .status { margin-left: auto; color: var(--muted); }
</style>
