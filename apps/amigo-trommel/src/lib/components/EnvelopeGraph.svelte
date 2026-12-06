<script lang="ts">
  import type { EnvelopeSlot } from '@amigo/trommel';
  let { env }: { env: EnvelopeSlot } = $props();

  const W = 160;
  const H = 48;
  const shape = (curve: string, p: number) => (curve === 'linear' ? p : curve === 'exp' ? 1 - (1 - p) ** 3 : p ** 3);
  const path = $derived.by(() => {
    const hold = 0.25;
    const total = env.attack + env.decay + hold + env.release || 1;
    const sx = (t: number) => (t / total) * W;
    const sy = (v: number) => H - 2 - v * (H - 4);
    const pts: string[] = [];
    const seg = (t0: number, dur: number, from: number, to: number) => {
      for (let i = 0; i <= 16; i++) {
        const p = i / 16;
        pts.push(`${sx(t0 + p * dur).toFixed(1)},${sy(from + (to - from) * shape(env.curve, p)).toFixed(1)}`);
      }
    };
    seg(0, env.attack, 0, 1);
    seg(env.attack, env.decay, 1, env.sustain);
    seg(env.attack + env.decay, hold, env.sustain, env.sustain);
    seg(env.attack + env.decay + hold, env.release, env.sustain, 0);
    return `M${pts.join(' L')}`;
  });
</script>

<svg width={W} height={H} viewBox="0 0 {W} {H}" aria-hidden="true">
  <path d={path} fill="none" stroke="var(--accent-2)" stroke-width="1.5" />
</svg>

<style>
  svg { background: #111118; border-radius: 4px; flex-shrink: 0; }
</style>
