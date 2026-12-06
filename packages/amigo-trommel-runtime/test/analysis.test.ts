import { describe, expect, it } from 'vitest';
import { analyzeAudio, AnalysisClient, encodeWav, decodeAudio, sliceInterleaved, sliceRanges, suggestLoopPoints } from '../src/index.js';
import type { AnalysisRequest, AnalysisResponse } from '../src/index.js';
import { fixture, initWasm } from './helpers.js';

initWasm();

function clicks(bpm: number, secs: number, sr = 44100): Float32Array {
  const x = new Float32Array(secs * sr);
  const period = (60 / bpm) * sr;
  let seed = 9;
  for (let k = 0; k * period < x.length; k++) {
    for (let i = 0; i < 1300; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const at = Math.floor(k * period) + i;
      if (at < x.length) x[at] = ((seed / 2 ** 32) * 2 - 1) * Math.exp(-i / 300) * 0.8;
    }
  }
  return x;
}

describe('audio analysis API', () => {
  it('analyses decoded samples and encoded files', async () => {
    const a = await analyzeAudio({ samples: clicks(120, 8), sampleRate: 44100 });
    expect(Math.abs(a.beats.bpm - 120)).toBeLessThanOrEqual(1);
    expect(a.onsets.onsets).toHaveLength(16);
    expect(a.onsets.onsets[0]).toHaveProperty('spectralCentroid');
    const kick = await analyzeAudio(fixture('kick-808.wav'));
    expect(kick.onsets.onsets.length).toBeGreaterThanOrEqual(1);
    expect(kick.silence.leadingSilence).toBeLessThan(0.02);
    const loops = await suggestLoopPoints(fixture('kick-808.wav'), 120);
    expect(loops.suggestions.length).toBeGreaterThan(0);
  });

  it('slices and encodes WAV', async () => {
    expect(sliceRanges([0.5, 0, 0.5, 2], 1)).toEqual([
      [0, 0.5],
      [0.5, 1],
    ]);
    const data = new Float32Array([0, 0, 0.5, -0.5, 0.25, -0.25, 1, 1]);
    const cut = sliceInterleaved(data, 2, 4, 0.25, 0.75);
    expect(Array.from(cut)).toEqual([0.5, -0.5, 0.25, -0.25]);
    const wav = await encodeWav(cut, 2, 4);
    const back = await decodeAudio(wav);
    expect(back.channels).toBe(2);
    expect(back.frames).toBe(2);
  });

  it('runs through the worker protocol', async () => {
    // In-process stand-in for a Worker that runs the same handler.
    const worker = {
      onmessage: null as ((e: MessageEvent<AnalysisResponse>) => void) | null,
      postMessage: async (req: AnalysisRequest) => {
        let res: AnalysisResponse;
        if (req.type === 'init') res = { id: req.id, ok: true, result: null };
        else if (req.type === 'all') res = { id: req.id, ok: true, result: await analyzeAudio({ samples: req.samples, sampleRate: req.sampleRate }) };
        else res = { id: req.id, ok: true, result: await suggestLoopPoints({ samples: req.samples, sampleRate: req.sampleRate }, req.bpm) };
        worker.onmessage?.({ data: res } as MessageEvent<AnalysisResponse>);
      },
    };
    const client = new AnalysisClient(worker, new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
    const a = await client.analyze(clicks(90, 6), 44100);
    expect(Math.abs(a.beats.bpm - 90)).toBeLessThanOrEqual(1);
  });
});
