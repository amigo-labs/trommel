import { readFileSync } from 'node:fs';
import { transformSync } from '@swc/core';
import * as runtime from '@amigo/trommel';
import { describe, expect, it } from 'vitest';
import { MemoryProjectFs } from './fs.js';
import { ModuleLoader } from './modules.js';
import { relative } from './paths.js';
import { SWC_OPTIONS, type Transpile } from './transpile.js';
import { importSample, scanVoices, voiceIdentifier } from './voices.js';

const transpile: Transpile = async (source, filename) => transformSync(source, { ...SWC_OPTIONS, filename }).code;
const kickWav = new Uint8Array(readFileSync(new URL('../../../../../examples/demo.trommel/samples/drums/kick-808.wav', import.meta.url)));

function loaderFor(fs: MemoryProjectFs) {
  return new ModuleLoader(fs, transpile, { '@amigo/trommel': runtime });
}

describe('voice scanning', () => {
  it('evaluates TS voice files including relative imports', async () => {
    const fs = new MemoryProjectFs('p', {
      'voices/drums/kick.ts': `
        import { defineVoice, sample } from '@amigo/trommel';
        import { KICK_FILE } from './shared';
        export const kick = defineVoice({ source: sample({ file: KICK_FILE }), externalParams: ['punch'] });
        export const notAVoice = 42;`,
      'voices/drums/shared.ts': `export const KICK_FILE: string = '../../samples/kick.wav';`,
      'voices/drums/index.ts': `export { kick } from './kick';`,
      'voices/broken.ts': `export const x = ;`,
    });
    const { voices, problems } = await scanVoices(fs, loaderFor(fs));
    expect(voices.map((v) => [v.id, v.file, v.samplePath, v.group])).toEqual([
      ['kick', 'voices/drums/kick.ts', 'samples/kick.wav', 'drums'],
    ]);
    expect(voices[0]?.definition.source.file).toBe('samples/kick.wav');
    expect(voices[0]?.voice.__voiceDefinition.source.file).toBe('../../samples/kick.wav');
    expect(problems.map((p) => p.file)).toEqual(['voices/broken.ts']);
  });

  it('reports duplicate ids and import cycles', async () => {
    const fs = new MemoryProjectFs('p', {
      'voices/a.ts': `import { defineVoice, sample } from '@amigo/trommel'; export const hit = defineVoice({ source: sample({ file: 'x.wav' }) });`,
      'voices/b.ts': `import { defineVoice, sample } from '@amigo/trommel'; export const hit = defineVoice({ source: sample({ file: 'y.wav' }) });`,
      'voices/c.ts': `import { d } from './d'; export const c = d;`,
      'voices/d.ts': `import { c } from './c'; export const d = 1; export { c };`,
    });
    const { voices, problems } = await scanVoices(fs, loaderFor(fs));
    expect(voices).toHaveLength(1);
    expect(problems.map((p) => p.message).join('\n')).toMatch(/already defined[\s\S]*import cycle/);
  });
});

describe('sample import', () => {
  it('copies the sample and generates a voice file that evaluates', async () => {
    const fs = new MemoryProjectFs('p');
    const imported = await importSample(fs, 'Kick 808.wav', kickWav, 'drums');
    expect(imported).toEqual({
      voiceId: 'kick808',
      voiceFile: 'voices/drums/kick808.ts',
      samplePath: 'samples/drums/Kick 808.wav',
    });
    expect(await fs.readText('voices/drums/kick808.ts')).toContain(`file: "../../samples/drums/Kick 808.wav"`);
    const again = await importSample(fs, 'Kick 808.wav', kickWav, 'drums', ['kick808']);
    expect(again.voiceId).toBe('kick8082');
    expect(again.samplePath).toBe('samples/drums/kick8082.wav');

    const { voices, problems } = await scanVoices(fs, loaderFor(fs));
    expect(problems).toEqual([]);
    expect(voices.map((v) => v.samplePath)).toEqual(['samples/drums/Kick 808.wav', 'samples/drums/kick8082.wav']);
    await expect(importSample(fs, 'notes.txt', new Uint8Array())).rejects.toThrow(/unsupported/);
  });

  it('never overwrites a sample another voice uses', async () => {
    const other = new Uint8Array([1, 2, 3]);
    const fs = new MemoryProjectFs('p', {
      'samples/kick.wav': other,
      'voices/bassDrum.ts': `import { defineVoice, sample } from '@amigo/trommel'; export const bassDrum = defineVoice({ source: sample({ file: '../samples/kick.wav' }) });`,
    });
    const imported = await importSample(fs, 'kick.wav', kickWav, '', ['bassDrum']);
    expect(await fs.readBytes('samples/kick.wav')).toEqual(other);
    expect(imported.samplePath).toBe('samples/kick-2.wav');
    expect(await fs.readBytes(imported.samplePath)).toEqual(kickWav);
  });

  it('derives identifiers and relative paths', () => {
    expect(voiceIdentifier('808-kick_hard.WAV')).toBe('v808KickHard');
    expect(voiceIdentifier('---.wav')).toBe('voice');
    expect(relative('voices/drums', 'samples/kick.wav')).toBe('../../samples/kick.wav');
    expect(relative('', 'samples/kick.wav')).toBe('./samples/kick.wav');
  });
});
