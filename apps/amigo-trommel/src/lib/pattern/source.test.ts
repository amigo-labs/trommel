import { transformSync } from '@swc/core';
import * as runtime from '@amigo/trommel';
import { describe, expect, it } from 'vitest';
import { MemoryProjectFs } from '../project/fs.js';
import { ModuleLoader } from '../project/modules.js';
import { SWC_OPTIONS, type Transpile } from '../project/transpile.js';
import {
  addTrack,
  findStack,
  moveTrack,
  newPatternSource,
  removeTrack,
  replaceTrack,
  setPatternMixer,
  setPatternNumber,
} from '@amigo/trommel';

const transpile: Transpile = async (source, filename) => transformSync(source, { ...SWC_OPTIONS, filename }).code;

async function evaluate(src: string): Promise<runtime.PatternDefinition> {
  const fs = new MemoryProjectFs('p', { 'patterns/p.ts': src });
  const ns = await new ModuleLoader(fs, transpile, { '@amigo/trommel': runtime, ...runtime.strudelModules() }).import(
    'patterns/p.ts',
  );
  const def = runtime.patternDefinitionOf(ns.default);
  if (!def) throw new Error('no pattern');
  return def;
}

const handWritten = `// Combat beat
import { stack, s } from '@strudel/core';
import { definePattern } from '@amigo/trommel';

export default definePattern({
  pattern: stack(
    s("bd*4").gain(0.8), // kick
    s("~ sd ~ sd"),
    s("hh*8").every(4, (x) => x.fast(2)),
  ),
  tempo: 120,
});
`;

describe('pattern source editing', () => {
  it('finds tracks of the stack', () => {
    expect(findStack(handWritten)?.tracks.map((t) => t.code)).toEqual([
      's("bd*4").gain(0.8)',
      's("~ sd ~ sd")',
      's("hh*8").every(4, (x) => x.fast(2))',
    ]);
  });

  it('replaces, adds, removes and moves tracks without touching the rest', async () => {
    let src = replaceTrack(handWritten, 1, 's("~ sd ~ [sd sd]")');
    expect(src).toContain('// kick');
    expect(src).toContain('s("hh*8").every(4, (x) => x.fast(2))');
    src = addTrack(src, 's("cp*2")');
    src = moveTrack(src, 3, 0);
    src = removeTrack(src, 3);
    expect(findStack(src)?.tracks.map((t) => t.code)).toEqual(['s("cp*2")', 's("bd*4").gain(0.8)', 's("~ sd ~ [sd sd]")']);
    const def = await evaluate(src);
    expect(def.tempo).toBe(120);
  });

  it('sets options and the mixer as definePattern properties', async () => {
    let src = setPatternNumber(handWritten, 'tempo', 140);
    src = setPatternNumber(src, 'swing', 0.3);
    src = setPatternMixer(src, {
      tracks: { kick: { gain: 0.9, mute: true }, snare: { sends: { verb: 0.2 } } },
      busses: { verb: { fx: [runtime.reverb({ mix: 1 })] } },
      master: { fx: [runtime.limiter()] },
    });
    expect(src).toContain("import { definePattern, limiter, reverb } from '@amigo/trommel';");
    const def = await evaluate(src);
    expect(def.tempo).toBe(140);
    expect(def.swing).toBe(0.3);
    expect(def.mixer?.tracks?.kick).toEqual({ gain: 0.9, mute: true });
    expect(def.mixer?.busses?.verb?.fx?.[0]).toMatchObject({ kind: 'reverb', mix: 1 });
    src = setPatternNumber(src, 'swing', undefined);
    expect((await evaluate(src)).swing).toBeUndefined();
  });

  it('wraps a bare stack export into definePattern', async () => {
    const bare = `import { stack, s } from '@strudel/core';\n\nexport default stack(s("bd*2"), s("~ sd")).slow(2);\n`;
    const src = setPatternNumber(bare, 'tempo', 90);
    expect(src).toContain('definePattern({');
    const def = await evaluate(src);
    expect(def.tempo).toBe(90);
    expect(findStack(src)?.tracks).toHaveLength(2);
  });

  it('generates new pattern files that evaluate', async () => {
    const def = await evaluate(newPatternSource(['s("bd*4")', 's("~ sd")'], 100));
    expect(def.tempo).toBe(100);
  });

  it('imports `note` for melodic tracks', async () => {
    const def = await evaluate(newPatternSource(['s("bd*4")', 'note("36 ~").s("bass")'], 100));
    expect(def.tempo).toBe(100);
  });
});
