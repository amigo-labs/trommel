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

describe('visualisation helpers', () => {
  it('spectrogram and filter response come from Rust', async () => {
    const { computeSpectrogram, filterResponse } = await import('../src/index.js');
    const tone = new Float32Array(8000).map((_, i) => Math.sin((2 * Math.PI * 1000 * i) / 8000));
    const spec = await computeSpectrogram(tone, 8000, 512);
    expect([spec.frames, spec.bins, spec.hop]).toEqual([63, 257, 128]);
    const frame = spec.data.subarray(30 * 257, 31 * 257);
    expect(frame.indexOf(Math.max(...frame))).toBe(64);
    const mags = await filterResponse(
      { type: 'lowpass', cutoff: 1000, resonance: 0, drive: 0 },
      48000,
      new Float32Array([100, 1000, 10000]),
    );
    expect(mags[0]).toBeCloseTo(1, 2);
    expect(mags[1]).toBeCloseTo(Math.SQRT1_2, 2);
    expect(mags[2]).toBeLessThan(0.02);
  });
});
