import * as runtime from '@amigo/trommel';
import { decodeAudio, type AudioEngine, type DecodedAudio, type EngineMeter } from '@amigo/trommel';
import { getEngine, resumeAudio } from '../audio/engine.js';
import type { ProjectFs } from './fs.js';
import { ModuleLoader } from './modules.js';
import { swcWasmTranspile } from './transpile.js';
import { importSample, scanVoices, type VoiceEntry, type VoiceProblem } from './voices.js';

const SILENT_METER: EngineMeter = { peakLeft: 0, peakRight: 0, activeInstances: 0 };

/** Global editor state (Svelte 5 runes). */
export class AppState {
  project = $state.raw<ProjectFs | null>(null);
  voices = $state.raw<VoiceEntry[]>([]);
  problems = $state.raw<VoiceProblem[]>([]);
  selectedId = $state<string | null>(null);
  selected = $derived(this.voices.find((v) => v.id === this.selectedId) ?? null);
  audio = $state.raw<DecodedAudio | null>(null);
  meter = $state.raw<EngineMeter>(SILENT_METER);
  masterGain = $state(1);
  looping = $state(false);
  busy = $state(false);
  status = $state('');

  #engine: AudioEngine | null = null;
  #loadedSamples = new Set<string>();
  #loopTimer: ReturnType<typeof setInterval> | undefined;

  async openProject(fs: ProjectFs): Promise<void> {
    this.stopLoop();
    this.project = fs;
    this.selectedId = null;
    this.#loadedSamples.clear();
    await this.reload();
  }

  async #ensureEngine(): Promise<AudioEngine> {
    if (!this.#engine) {
      this.#engine = await getEngine();
      this.#engine.onMeter((m) => (this.meter = m));
      this.#engine.setMasterGain(this.masterGain);
    }
    return this.#engine;
  }

  /** Re-evaluates all voice files and (re)loads them into the engine. */
  async reload(): Promise<void> {
    const fs = this.project;
    if (!fs) return;
    this.busy = true;
    try {
      const engine = await this.#ensureEngine();
      const loader = new ModuleLoader(fs, swcWasmTranspile, { '@amigo/trommel': runtime });
      const scan = await scanVoices(fs, loader);
      const problems = [...scan.problems];
      const loaded: VoiceEntry[] = [];
      for (const entry of scan.voices) {
        try {
          if (!this.#loadedSamples.has(entry.samplePath)) {
            await engine.loadSample(entry.samplePath, await fs.readBytes(entry.samplePath));
            this.#loadedSamples.add(entry.samplePath);
          }
          await engine.loadVoice(entry.id, entry.definition);
          loaded.push(entry);
        } catch (err) {
          problems.push({ file: entry.file, message: err instanceof Error ? err.message : String(err) });
        }
      }
      this.voices = loaded;
      this.problems = problems;
      if (!this.selected && loaded[0]) await this.select(loaded[0].id);
      this.status = `${loaded.length} Voices geladen`;
    } finally {
      this.busy = false;
    }
  }

  async select(id: string): Promise<void> {
    this.stopLoop();
    this.selectedId = id;
    this.audio = null;
    const entry = this.selected;
    const fs = this.project;
    if (!entry || !fs) return;
    try {
      this.audio = await decodeAudio(await fs.readBytes(entry.samplePath));
    } catch (err) {
      this.status = `Sample nicht lesbar: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async trigger(params: runtime.VoiceTriggerParams = {}): Promise<void> {
    const entry = this.selected;
    if (!entry) return;
    const engine = await this.#ensureEngine();
    await resumeAudio(engine);
    engine.trigger(entry.id, { velocity: 1, ...params });
  }

  toggleLoop(): void {
    if (this.looping) {
      this.stopLoop();
      return;
    }
    const duration = this.audio?.duration ?? 0.5;
    this.looping = true;
    void this.trigger();
    this.#loopTimer = setInterval(() => void this.trigger(), Math.max(100, duration * 1000));
  }

  stopLoop(): void {
    this.looping = false;
    clearInterval(this.#loopTimer);
  }

  setMasterGain(gain: number): void {
    this.masterGain = gain;
    this.#engine?.setMasterGain(gain);
  }

  /** Imports audio files as new voices (into the selected voice's group). */
  async importFiles(files: Iterable<File>): Promise<void> {
    const fs = this.project;
    if (!fs) return;
    if (!fs.writable) {
      this.status = 'Dieses Projekt ist schreibgeschützt (Demo). Öffne einen Projekt-Ordner.';
      return;
    }
    const group = this.selected?.group ?? '';
    let last: string | undefined;
    for (const file of files) {
      try {
        const imported = await importSample(
          fs,
          file.name,
          new Uint8Array(await file.arrayBuffer()),
          group,
          this.voices.map((v) => v.id),
        );
        last = imported.voiceId;
      } catch (err) {
        this.status = err instanceof Error ? err.message : String(err);
      }
    }
    await this.reload();
    if (last) await this.select(last);
  }
}

export const app = new AppState();
