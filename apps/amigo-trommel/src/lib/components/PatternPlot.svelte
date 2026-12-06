<script lang="ts">
  import { patterns } from '../pattern/pattern-state.svelte.js';

  const W = 360;
  const ROW = 18;
  const rows = $derived([...new Set(patterns.events.map((e) => e.voice))]);
  const cycleSeconds = $derived(240 / (patterns.def?.tempo ?? 120));
</script>

<svg width={W + 70} height={Math.max(1, rows.length) * ROW + 6} aria-label="Pattern-Plot (ein Cycle)" data-testid="pattern-plot">
  {#each rows as voice, r (voice)}
    <text x="0" y={r * ROW + 13} fill="var(--muted)" font-size="11">{voice}</text>
    <line x1="70" x2={70 + W} y1={r * ROW + 9} y2={r * ROW + 9} stroke="var(--line)" />
    {#each patterns.events.filter((e) => e.voice === voice) as e, i (i)}
      {@const v = typeof e.params.velocity === 'number' ? e.params.velocity : 1}
      <rect x={70 + (e.time / cycleSeconds) * W} y={r * ROW + 9 - 6 * v} width={Math.max(2, (e.duration / cycleSeconds) * W - 1)} height={12 * v} fill="var(--accent)" opacity="0.85" />
    {/each}
  {/each}
  {#if patterns.playing}
    <line x1={70 + (patterns.cycle % 1) * W} x2={70 + (patterns.cycle % 1) * W} y1="0" y2={rows.length * ROW + 6} stroke="var(--accent-2)" />
  {/if}
</svg>
