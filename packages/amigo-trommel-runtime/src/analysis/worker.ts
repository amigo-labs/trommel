// Web Worker entry: runs the analysis off the main thread.
// Bundle with e.g. `import url from '@amigo/trommel/analysis-worker?worker&url'`.

import { initCoreWasm } from '../audio/core-wasm.js';
import { analyzeAudio, suggestLoopPoints } from './audio-analysis.js';
import type { AnalysisRequest, AnalysisResponse } from './client.js';

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage: (m: AnalysisResponse) => void;
};

scope.onmessage = async (event) => {
  const req = event.data;
  try {
    if (req.type === 'init') {
      await initCoreWasm(req.wasm);
      scope.postMessage({ id: req.id, ok: true, result: null });
      return;
    }
    const input = { samples: req.samples, sampleRate: req.sampleRate };
    const result = req.type === 'loops' ? await suggestLoopPoints(input, req.bpm) : await analyzeAudio(input);
    scope.postMessage({ id: req.id, ok: true, result });
  } catch (err) {
    scope.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
