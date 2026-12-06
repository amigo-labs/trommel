import { transformSync } from '@swc/core';
import * as runtime from '@amigo/trommel';
import type { VoiceDefinition } from '@amigo/trommel';
import { describe, expect, it } from 'vitest';
import { ensureImports, literal, updateVoiceSource, voiceFile, VoiceRewriteError } from '@amigo/trommel';
import { MemoryProjectFs } from './fs.js';
import { ModuleLoader } from './modules.js';
import { SWC_OPTIONS, type Transpile } from './transpile.js';

const transpile: Transpile = async (source, filename) => transformSync(source, { ...SWC_OPTIONS, filename }).code;

async function evaluate(src: string, id: string): Promise<VoiceDefinition> {
  const fs = new MemoryProjectFs('p', { 'voices/v.ts': src });
  const ns = await new ModuleLoader(fs, transpile, { '@amigo/trommel': runtime }).import('voices/v.ts');
  const voice = ns[id];
  if (!runtime.isVoice(voice)) throw new Error('not a voice');
  return voice.__voiceDefinition;
}

const full = runtime.defineVoice({
  source: runtime.sample({ file: "../samples/it's.wav", rootNote: 'C2', loop: true, loopStart: 0.1, loopEnd: 0.4, detune: -5 }),
  modulation: [
    runtime.envelope({ target: 'amp', attack: 0, decay: 0.3, sustain: 0, release: 0.1 }),
    runtime.envelope({ target: 'pitch', attack: 0, decay: 0.05, sustain: 0, release: 0, amount: 0.5, curve: 'log' }),
    runtime.lfo({ target: 'fx.delay.mix', waveform: 'random', rate: 0.5, amount: 0.1, sync: 'tempo' }),
  ],
  filter: runtime.filter({ type: 'bandpass', cutoff: 1200, resonance: 0.4 }),
  fx: [
    runtime.distortion({ type: 'foldback', drive: 0.2 }),
    { ...runtime.delay({ time: '1/8', feedback: 0.3, mix: 0.2, pingPong: true }), bypass: true },
    runtime.reverb(),
    runtime.eq3({ low: 2, mid: 0, high: -1, highFreq: 6000 }),
  ],
  externalParams: ['surface', 'intensity'],
  paramBindings: {
    surface: { type: 'enum', values: ['grass', 'stone'], bindings: [{ when: 'grass', set: { 'filter.cutoff': 2000 } }] },
    intensity: { type: 'continuous', range: [0, 1], bindings: [{ target: 'amp', map: 'linear' }] },
  },
  polyphony: { poly: 4, stealing: 'similar' },
}).__voiceDefinition;

describe('voice codegen', () => {
  it('round-trips a full definition through generated TypeScript', async () => {
    const src = voiceFile('lead', full);
    expect(src).toContain("import { defineVoice, delay, distortion, envelope, eq3, filter, lfo, reverb, sample } from '@amigo/trommel';");
    expect(src).toContain('reverb()');
    expect(await evaluate(src, 'lead')).toEqual(full);
  });

  it('omits builder defaults', () => {
    const src = voiceFile('kick', runtime.defineVoice({ source: runtime.sample({ file: 'k.wav' }) }).__voiceDefinition);
    expect(src).toBe(`import { defineVoice, sample } from '@amigo/trommel';

export const kick = defineVoice({
  source: sample({ file: 'k.wav' }),
});
`);
  });

  it('prints literals', () => {
    expect(literal({ a: 1, 'b.c': [true, 'x'] })).toBe("{ a: 1, 'b.c': [true, 'x'] }");
    expect(literal(-0)).toBe('0');
  });
});

describe('updateVoiceSource', () => {
  const original = `// Kick drum — hand written.
import { defineVoice, sample } from '@amigo/trommel';
import { helper } from './helper';

/** Our kick. */
export const kick = defineVoice({
  source: sample({ file: '../samples/kick.wav' }), // inline comment ) with paren
  externalParams: ['punch'],
});

export const other = helper(')');
`;

  it('replaces only the defineVoice argument and merges imports', () => {
    const def = runtime.defineVoice({
      source: runtime.sample({ file: '../samples/kick.wav', reverse: true }),
      filter: runtime.filter({ type: 'lowpass', cutoff: 800 }),
      externalParams: ['punch'],
    }).__voiceDefinition;
    const updated = updateVoiceSource(original, 'kick', def);
    expect(updated).toContain('// Kick drum — hand written.');
    expect(updated).toContain("import { defineVoice, filter, sample } from '@amigo/trommel';");
    expect(updated).toContain("import { helper } from './helper';");
    expect(updated).toContain("filter: filter({ type: 'lowpass', cutoff: 800 })");
    expect(updated).toContain("reverse: true");
    expect(updated).toContain("export const other = helper(')');");
    expect(updated).not.toContain('inline comment');
  });

  it('refuses voices it cannot locate', () => {
    expect(() => updateVoiceSource(original, 'snare', full)).toThrow(VoiceRewriteError);
  });

  it('adds a missing import', () => {
    expect(ensureImports('export {};\n', ['sample', 'defineVoice'])).toBe(
      "import { defineVoice, sample } from '@amigo/trommel';\n\nexport {};\n",
    );
    expect(ensureImports("import { sample as s } from '@amigo/trommel';", ['sample', 'lfo'])).toBe(
      "import { lfo, sample, sample as s } from '@amigo/trommel';",
    );
  });
});
