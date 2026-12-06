import { s } from '@strudel/core';
import { initStrudel } from '@amigo/trommel';
import { describe, expect, it } from 'vitest';
import { codeToGrid, gridToCode, miniToGrid, resample, type GridTrack } from './grid.js';

initStrudel();

const on = (t: GridTrack) => t.steps.flatMap((s, i) => (s.on ? [i] : []));

describe('grid ↔ Strudel code', () => {
  it('parses grid-compatible mini-notation', () => {
    expect(on(miniToGrid('bd*4'))).toEqual([0, 4, 8, 12]);
    expect(on(miniToGrid('~ sd ~ sd'))).toEqual([4, 12]);
    expect(on(miniToGrid('[bd bd] ~ bd!2'))).toEqual([0, 2, 8, 12]);
    const hh = miniToGrid('hh?*8');
    expect(on(hh)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(hh.steps[0]?.probability).toBe(0.5);
    expect(miniToGrid('bd?0.25').steps[0]?.probability).toBe(0.75);
    expect(miniToGrid('bd*32').steps).toHaveLength(32);
  });

  it('rejects what a grid cannot show', () => {
    expect(() => miniToGrid('bd sd')).toThrow(/one voice/);
    expect(() => miniToGrid('<bd sd>')).toThrow();
    expect(codeToGrid('s("bd*4").every(2, rev)')).toBeUndefined();
    expect(codeToGrid('s("bd*4").degrade()')).toBeUndefined();
    expect(codeToGrid('note("c2 e2").s("bass")')).toBeUndefined();
    expect(codeToGrid('s("bd bd bd")')).toBeUndefined();
  });

  it('generates compact code', () => {
    expect(gridToCode(miniToGrid('bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ ~'))).toBe('s("bd*4")');
    expect(gridToCode(miniToGrid('~ ~ ~ ~ sd ~ ~ ~ ~ ~ ~ ~ sd ~ ~ ~'))).toBe('s("~ sd ~ sd")');
    expect(gridToCode(miniToGrid('hh?*8'))).toBe('s("hh?*8")');
    expect(gridToCode({ sound: 'bd', steps: miniToGrid('bd*4').steps.map((s) => ({ ...s, velocity: s.on ? 0.8 : 1 })) })).toBe(
      's("bd*4").gain(0.8)',
    );
    expect(gridToCode(miniToGrid('~'.split('').join(' ') + ' bd'))).toBe('s("~ bd")');
  });

  it('round-trips per-step velocity and probability', () => {
    const grid = codeToGrid('s("bd ~ bd? bd").gain("1 1 0.5 0.25")');
    expect(grid?.steps.filter((s) => s.on).map((s) => [s.velocity, s.probability])).toEqual([
      [1, 1],
      [0.5, 0.5],
      [0.25, 1],
    ]);
    const code = gridToCode(grid!);
    expect(codeToGrid(code)).toEqual(grid);
  });

  it('generated code means the same to Strudel', () => {
    for (const mini of ['bd*4', '~ sd ~ sd', '[bd bd] ~ bd!2', 'bd ~ ~ bd ~ ~ bd ~']) {
      const code = gridToCode(miniToGrid(mini));
      const inner = /s\("(.*)"\)/.exec(code)?.[1] ?? '';
      const times = (m: string) => s(m).queryArc(0, 1).map((h) => h.whole?.begin.valueOf());
      expect(times(inner)).toEqual(times(mini));
    }
  });

  it('resamples', () => {
    expect(on(resample(miniToGrid('bd*4'), 8))).toEqual([0, 2, 4, 6]);
    expect(on(resample(miniToGrid('bd*16'), 8))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});
