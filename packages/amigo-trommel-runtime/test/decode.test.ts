import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeAudio, initCoreWasm } from '../src/index.js';
import { fixture } from './helpers.js';

describe('decodeAudio', () => {
  it('decodes fixtures through the Rust decoder', async () => {
    await initCoreWasm(readFileSync(fileURLToPath(new URL('../src/wasm/amigo_audio_core_bg.wasm', import.meta.url))));
    const kick = await decodeAudio(fixture('kick-808.wav'));
    expect(kick).toMatchObject({ sampleRate: 44100, channels: 1, frames: 22050 });
    expect(kick.duration).toBeCloseTo(0.5);
    const snare = await decodeAudio(fixture('snare.wav'));
    expect(snare.channels).toBe(2);
    expect(snare.interleaved.length).toBe(snare.frames * 2);
    await expect(decodeAudio(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});
