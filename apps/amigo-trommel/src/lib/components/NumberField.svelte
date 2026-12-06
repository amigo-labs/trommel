<script lang="ts">
  let {
    label,
    value = $bindable(),
    min,
    max,
    step = 0.01,
    unit = '',
    slider = true,
    testid,
  }: {
    label: string;
    value: number;
    min: number;
    max: number;
    step?: number;
    unit?: string;
    slider?: boolean;
    testid?: string;
  } = $props();

  function set(raw: string) {
    const n = Number(raw);
    if (Number.isFinite(n)) value = n;
  }
</script>

<label class="field">
  <span>{label}</span>
  <div class="row">
    {#if slider}
      <input type="range" {min} {max} {step} value={value} oninput={(e) => set(e.currentTarget.value)} />
    {/if}
    <input
      class="num"
      type="number"
      {min}
      {max}
      {step}
      value={value}
      onchange={(e) => set(e.currentTarget.value)}
      data-testid={testid}
    />
    {#if unit}<em>{unit}</em>{/if}
  </div>
</label>

<style>
  .field { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  span { color: var(--muted); font-size: 12px; }
  .row { display: flex; align-items: center; gap: 6px; }
  input[type='range'] { flex: 1; min-width: 60px; }
  .num {
    width: 72px; background: var(--bg); color: var(--text); border: 1px solid var(--line);
    border-radius: 4px; padding: 2px 4px; font: inherit; font-size: 12px;
  }
  em { color: var(--muted); font-style: normal; font-size: 12px; }
</style>
