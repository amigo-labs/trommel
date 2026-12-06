import * as runtime from '@amigo/trommel';
import {
  computeSpectrogram,
  decodeAudio,
  encodeWav,
  IpcAudioEngine,
  sliceInterleaved,
  sliceRanges,
  type FullAnalysis,
  type AudioEngine,
  type DecodedAudio,
  type EngineMeter,
  type ParamValue,
  type SpectrogramData,
  type VoiceDefinition,
} from '@amigo/trommel';
import { updateVoiceSource, voiceFile } from '@amigo/trommel';
import { getAnalysis, getEngine, resumeAudio } from '../audio/engine.js';
import { type ProjectFs, walkFiles } from './fs.js';
import { ModuleLoader } from './modules.js';
import { dirname, join, relative } from './paths.js';
import { swcWasmTranspile } from './transpile.js';
import {
  AUDIO_EXTENSIONS,
  SAMPLES_DIR,
  VOICES_DIR,
  importSample,
  scanVoices,
  voiceIdentifier,
  type VoiceEntry,
  type VoiceProblem,
} from './voices.js';

/** Delay before edits are written to the voice file. */
const SAVE_DELAY_MS = 400;

export type SampleViewMode = 'waveform' | 'spectrogram' | 'both';

export interface Marker {
  id: number;
  time: number;
  label: string;
}

export interface Selection {
  start: number;
  end: number;
}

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
  /** Native output device problem (desktop app), e.g. no device. */
  audioDeviceError = $state<string | null>(null);

  /** Editable copy of the selected voice's definition (file-relative paths). */
  draft = $state<VoiceDefinition | null>(null);
  draftJson = $derived(this.draft ? JSON.stringify(this.draft) : '');
  draftError = $state('');
  saveState = $state<'saved' | 'pending' | 'readonly' | 'error'>('saved');
  spectrogram = $state.raw<SpectrogramData | null>(null);
  viewMode = $state<SampleViewMode>('waveform');
  /** Visible window in seconds. */
  view = $state({ from: 0, to: 1 });
  selection = $state<Selection | null>(null);
  /** Session-only cue markers per voice id (not persisted). */
  markers = $state<Record<string, Marker[]>>({});
  /** Test-trigger parameters. */
  testParams = $state<{ velocity: number; pitch: number; pan: number; external: Record<string, ParamValue> }>({
    velocity: 1,
    pitch: 0,
    pan: 0,
    external: {},
  });
  samples = $state.raw<string[]>([]);
  analysis = $state.raw<FullAnalysis | null>(null);
  analysing = $state(false);
  /** User override of the detected tempo (session only). */
  bpmOverride = $state<number | null>(null);
  showMarkers = $state({ beats: true, onsets: true, silence: true });

  #appliedJson = '';
  /** Definitions edited in this session (until the next reload from disk). */
  #edited = new Map<string, VoiceDefinition>();
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #nextMarker = 1;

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

  /** The audio engine (created on first use). */
  engine(): Promise<AudioEngine> {
    return this.#ensureEngine();
  }

  async #ensureEngine(): Promise<AudioEngine> {
    if (!this.#engine) {
      this.#engine = await getEngine();
      this.#engine.onMeter((m) => (this.meter = m));
      if (this.#engine instanceof IpcAudioEngine) {
        const e = this.#engine;
        const show = () => (this.audioDeviceError = e.status.running ? null : (e.status.error ?? 'kein Audiogerät'));
        show();
        e.onStatus(show);
      }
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
      this.#edited.clear();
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
      this.samples = (await walkFiles(fs, SAMPLES_DIR)).filter((f) =>
        AUDIO_EXTENSIONS.includes(f.slice(f.lastIndexOf('.') + 1).toLowerCase()),
      );
      if (this.selected) this.#resetDraft();
      else if (loaded[0]) await this.select(loaded[0].id);
      this.status = `${loaded.length} Voices geladen`;
    } finally {
      this.busy = false;
    }
  }

  async select(id: string): Promise<void> {
    await this.flushSave();
    this.stopLoop();
    this.selectedId = id;
    this.audio = null;
    this.spectrogram = null;
    this.analysis = null;
    this.bpmOverride = null;
    this.selection = null;
    this.#resetDraft();
    const entry = this.selected;
    const fs = this.project;
    if (!entry || !fs) return;
    this.testParams.external = {};
    try {
      const audio = await decodeAudio(await fs.readBytes(entry.samplePath));
      if (this.selectedId !== id) return;
      this.audio = audio;
      this.view = { from: 0, to: audio.duration };
      this.spectrogram = await computeSpectrogram(audio.mono, audio.sampleRate, 1024);
      void this.#analyse(id, audio);
    } catch (err) {
      this.status = `Sample nicht lesbar: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async #analyse(id: string, audio: DecodedAudio): Promise<void> {
    this.analysing = true;
    try {
      const client = await getAnalysis();
      const result = await client.analyze(audio.mono, audio.sampleRate);
      if (this.selectedId === id) this.analysis = result;
    } catch (err) {
      this.status = `Analyse fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.analysing = false;
    }
  }

  /** Re-runs loop suggestions with a (user-set) tempo. */
  async setBpm(bpm: number | null): Promise<void> {
    this.bpmOverride = bpm;
    const audio = this.audio;
    const current = this.analysis;
    if (!audio || !current) return;
    const client = await getAnalysis();
    const loops = await client.suggestLoops(audio.mono, audio.sampleRate, bpm ?? undefined);
    this.analysis = { ...current, loops };
  }

  /** Sets the loop region of the draft. */
  applyLoop(start: number, end: number): void {
    const src = this.draft?.source;
    if (!src) return;
    const round = (t: number) => Math.round(t * 10000) / 10000;
    src.loop = true;
    src.loopStart = round(start);
    src.loopEnd = round(end);
  }

  /** Auto-trim: skip leading silence via the start offset. */
  autoTrim(): void {
    const lead = this.analysis?.silence.leadingSilence ?? 0;
    if (this.draft) this.draft.source.startOffset = Math.round(lead * 10000) / 10000;
  }

  /**
   * Cuts the sample at `points` (seconds) into sub-samples and creates one
   * voice per slice (`<id>Slice1`, …) next to the current voice.
   */
  async slice(points: number[]): Promise<number> {
    const fs = this.project;
    const entry = this.selected;
    const audio = this.audio;
    if (!fs?.writable || !entry || !audio) return 0;
    const ranges = sliceRanges(points, audio.duration);
    const dir = dirname(entry.samplePath);
    let made = 0;
    for (const [i, [start, end]] of ranges.entries()) {
      const id = `${entry.id}Slice${i + 1}`;
      if (this.voices.some((v) => v.id === id)) continue;
      const pcm = sliceInterleaved(audio.interleaved, audio.channels, audio.sampleRate, start, end);
      const samplePath = join(dir, `${entry.id}-slice-${String(i + 1).padStart(2, '0')}.wav`);
      await fs.writeBytes(samplePath, await encodeWav(pcm, audio.channels, audio.sampleRate));
      const file = join(dirname(entry.file), `${id}.ts`);
      const def = runtime.defineVoice({ source: runtime.sample({ file: relative(dirname(file), samplePath) }) })
        .__voiceDefinition;
      await fs.writeText(file, voiceFile(id, def));
      made++;
    }
    const keep = entry.id;
    await this.reload();
    await this.select(keep);
    this.status = `${made} Slices als Voices angelegt`;
    return made;
  }

  #resetDraft(): void {
    const entry = this.selected;
    const def = entry ? (this.#edited.get(entry.id) ?? entry.voice.__voiceDefinition) : null;
    this.draft = def ? structuredClone(def) : null;
    this.#appliedJson = this.draft ? JSON.stringify(this.draft) : '';
    this.draftError = '';
    this.saveState = this.project?.writable === false ? 'readonly' : 'saved';
  }

  /** Called whenever the draft changes: validate, load into the engine, save. */
  async applyDraft(json: string): Promise<void> {
    const entry = this.selected;
    if (!entry || !json || json === this.#appliedJson) return;
    this.#appliedJson = json;
    let def: VoiceDefinition;
    try {
      def = runtime.defineVoice(JSON.parse(json) as VoiceDefinition).__voiceDefinition;
    } catch (err) {
      this.draftError = err instanceof Error ? err.message : String(err);
      return;
    }
    this.draftError = '';
    this.#edited.set(entry.id, def);
    const engine = await this.#ensureEngine();
    const samplePath = join(dirname(entry.file), def.source.file);
    try {
      await engine.loadVoice(entry.id, { ...def, source: { ...def.source, file: samplePath } });
    } catch (err) {
      this.draftError = err instanceof Error ? err.message : String(err);
      return;
    }
    if (!this.project?.writable) {
      this.saveState = 'readonly';
      return;
    }
    this.saveState = 'pending';
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => void this.#save(entry, def), SAVE_DELAY_MS);
  }

  async #save(entry: VoiceEntry, def: VoiceDefinition): Promise<void> {
    const fs = this.project;
    if (!fs) return;
    try {
      const src = await fs.readText(entry.file);
      await fs.writeText(entry.file, updateVoiceSource(src, entry.id, def));
      this.saveState = 'saved';
    } catch (err) {
      this.saveState = 'error';
      this.draftError = `Speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** Writes a pending edit immediately (before switching voices). */
  async flushSave(): Promise<void> {
    if (this.saveState !== 'pending' || !this.selected || !this.draft) return;
    clearTimeout(this.#saveTimer);
    try {
      const def = runtime.defineVoice($state.snapshot(this.draft) as VoiceDefinition).__voiceDefinition;
      await this.#save(this.selected, def);
    } catch {
      // invalid drafts are not saved
    }
  }

  async trigger(params: runtime.VoiceTriggerParams = {}): Promise<void> {
    const entry = this.selected;
    if (!entry) return;
    const engine = await this.#ensureEngine();
    await resumeAudio(engine);
    const t = this.testParams;
    engine.trigger(entry.id, { velocity: t.velocity, pitch: t.pitch, pan: t.pan, ...t.external, ...params });
  }

  /** Plays only the selected region of the sample (non-destructive preview). */
  async playSelection(): Promise<void> {
    const entry = this.selected;
    const sel = this.selection;
    if (!entry || !sel || !this.draft || sel.end - sel.start < 0.005) return;
    const engine = await this.#ensureEngine();
    await resumeAudio(engine);
    const preview: VoiceDefinition = {
      source: {
        ...$state.snapshot(this.draft.source),
        file: entry.samplePath,
        startOffset: sel.start,
        loop: true,
        loopStart: sel.start,
        loopEnd: sel.end,
        reverse: false,
      },
    };
    await engine.loadVoice('__preview', preview);
    const id = engine.trigger('__preview', { velocity: this.testParams.velocity });
    engine.release(id, engine.currentTime + (sel.end - sel.start));
  }

  /** Applies the selection to the voice source. */
  selectionTo(target: 'loop' | 'start'): void {
    const sel = this.selection;
    const src = this.draft?.source;
    if (!sel || !src) return;
    const round = (t: number) => Math.round(t * 10000) / 10000;
    if (target === 'loop') {
      src.loop = true;
      src.loopStart = round(sel.start);
      src.loopEnd = round(sel.end);
    } else {
      src.startOffset = round(sel.start);
    }
  }

  addMarker(time: number): void {
    const id = this.selectedId;
    if (!id) return;
    const list = this.markers[id] ?? [];
    const n = this.#nextMarker++;
    this.markers[id] = [...list, { id: n, time, label: `Marker ${list.length + 1}` }].sort((a, b) => a.time - b.time);
  }

  removeMarker(markerId: number): void {
    const id = this.selectedId;
    if (!id) return;
    this.markers[id] = (this.markers[id] ?? []).filter((m) => m.id !== markerId);
  }

  /** Creates a new voice file for an existing project sample. */
  async createVoice(name: string, samplePath: string): Promise<void> {
    const fs = this.project;
    if (!fs?.writable) return;
    const id = voiceIdentifier(name);
    if (this.voices.some((v) => v.id === id)) {
      this.status = `Voice "${id}" existiert bereits`;
      return;
    }
    const group = this.selected?.group ?? '';
    const file = join(VOICES_DIR, group, `${id}.ts`);
    const def = runtime.defineVoice({
      source: runtime.sample({ file: relative(dirname(file), samplePath) }),
    }).__voiceDefinition;
    await fs.writeText(file, voiceFile(id, def));
    await this.reload();
    await this.select(id);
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
