import type { FullAnalysis, LoopPointSuggestions } from './types.js';

export type AnalysisRequest =
  | { id: number; type: 'init'; wasm: WebAssembly.Module }
  | { id: number; type: 'all'; samples: Float32Array; sampleRate: number }
  | { id: number; type: 'loops'; samples: Float32Array; sampleRate: number; bpm?: number };

export type AnalysisResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

interface WorkerLike {
  postMessage(message: AnalysisRequest): void;
  onmessage: ((event: MessageEvent<AnalysisResponse>) => void) | null;
  terminate?(): void;
}

/** Non-blocking analysis through a Web Worker running `worker.js`. */
export class AnalysisClient {
  #next = 1;
  readonly #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly #ready: Promise<unknown>;

  constructor(
    private readonly worker: WorkerLike,
    wasm: WebAssembly.Module,
  ) {
    worker.onmessage = (event) => {
      const res = event.data;
      const p = this.#pending.get(res.id);
      if (!p) return;
      this.#pending.delete(res.id);
      if (res.ok) p.resolve(res.result);
      else p.reject(new Error(res.error));
    };
    this.#ready = this.#send({ id: 0, type: 'init', wasm });
  }

  #send(req: AnalysisRequest): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...req, id });
    });
  }

  async analyze(samples: Float32Array, sampleRate: number): Promise<FullAnalysis> {
    await this.#ready;
    return (await this.#send({ id: 0, type: 'all', samples, sampleRate })) as FullAnalysis;
  }

  async suggestLoops(samples: Float32Array, sampleRate: number, bpm?: number): Promise<LoopPointSuggestions> {
    await this.#ready;
    return (await this.#send({ id: 0, type: 'loops', samples, sampleRate, bpm })) as LoopPointSuggestions;
  }

  terminate(): void {
    this.worker.terminate?.();
  }
}
