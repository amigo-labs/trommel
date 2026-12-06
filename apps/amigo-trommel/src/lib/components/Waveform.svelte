<script lang="ts">
  let { samples, height = 160 }: { samples: Float32Array | null; height?: number } = $props();

  let canvas: HTMLCanvasElement | undefined = $state();
  let width = $state(600);

  $effect(() => {
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const mid = height / 2;
    ctx.strokeStyle = '#34344a';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(width, mid);
    ctx.stroke();
    if (!samples || samples.length === 0) return;
    ctx.fillStyle = '#ff9f43';
    const per = samples.length / width;
    for (let x = 0; x < width; x++) {
      let min = 1;
      let max = -1;
      const start = Math.floor(x * per);
      const end = Math.max(start + 1, Math.floor((x + 1) * per));
      for (let i = start; i < end && i < samples.length; i++) {
        const s = samples[i] ?? 0;
        if (s < min) min = s;
        if (s > max) max = s;
      }
      const top = mid - max * mid;
      const bottom = mid - min * mid;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
    }
  });
</script>

<div class="wave" bind:clientWidth={width}>
  <canvas bind:this={canvas} style:height="{height}px" data-testid="waveform"></canvas>
</div>

<style>
  .wave { width: 100%; background: #111118; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
  canvas { display: block; width: 100%; }
</style>
