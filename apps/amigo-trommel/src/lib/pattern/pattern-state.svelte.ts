import * as runtime from '@amigo/trommel';
import {
  PatternPlayer,
  patternDefinitionOf,
  queryEvents,
  voicePool,
  type MixerConfig,
  type MixerFxConfig,
  type PatternDefinition,
  type PatternEvent,
  type TrackConfig,
} from '@amigo/trommel';
import { resumeAudio } from '../audio/engine.js';
import { midi } from '../midi/midi-state.svelte.js';
import { app } from '../project/app-state.svelte.js';
import { walkFiles } from '../project/fs.js';
import { ModuleLoader } from '../project/modules.js';
import { basename } from '../project/paths.js';
import { swcWasmTranspile } from '../project/transpile.js';
import { codeToGrid, gridToCode, resample, type GridTrack, type Step } from './grid.js';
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

export const PATTERNS_DIR = 'patterns';
const SAVE_DELAY_MS = 300;

export interface PatternTrack {
  index: number;
  code: string;
  /** Grid view, or `undefined` when the code is not grid-compatible. */
  grid: GridTrack | undefined;
  /** Voice id the track's sound resolves to (for the mixer). */
  voice: string | undefined;
}

/** Pattern-Modus state. The file text is the single source of truth. */
export class PatternState {
  files = $state.raw<string[]>([]);
  selected = $state<string | null>(null);
  source = $state('');
  def = $state.raw<PatternDefinition | null>(null);
  error = $state('');
  resolution = $state(16);
  /** Per-track view preference (index → 'code'); default grid. */
  codeTracks = $state<Record<number, boolean>>({});
  wholeCode = $state(false);
  playing = $state(false);
  cycle = $state(0);
  unknownSounds = $state.raw<string[]>([]);
  saveState = $state<'saved' | 'pending' | 'readonly' | 'error'>('saved');

  tracks = $derived.by((): PatternTrack[] => {
    let stack;
    try {
      stack = findStack(this.source);
    } catch {
      return [];
    }
    const pool = this.#pool();
    return (stack?.tracks ?? []).map((t, index) => {
      const grid = codeToGrid(t.code, this.resolution);
      const sound = grid?.sound ?? /s\(\s*["']([A-Za-z_][\w-]*)/.exec(t.code)?.[1];
      return { index, code: t.code, grid, voice: sound ? runtime.resolveVoice(sound, pool) : undefined };
    });
  });

  /** Events of the first cycle per track (for the pattern plot). */
  events = $derived.by((): PatternEvent[] => {
    if (!this.def) return [];
    try {
      return queryEvents({ ...this.def, swing: this.def.swing }, 0, 1, this.#pool());
    } catch {
      return [];
    }
  });

  #player: PatternPlayer | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #raf = 0;

  #pool() {
    return voicePool(Object.fromEntries(app.voices.map((v) => [v.id, v.definition])));
  }

  async scan(): Promise<void> {
    const fs = app.project;
    if (!fs) return;
    this.files = (await walkFiles(fs, PATTERNS_DIR)).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    if (this.selected && !this.files.includes(this.selected)) this.selected = null;
    if (!this.selected && this.files[0]) await this.select(this.files[0]);
  }

  async select(file: string): Promise<void> {
    await this.flush();
    const fs = app.project;
    if (!fs) return;
    this.selected = file;
    this.codeTracks = {};
    this.source = await fs.readText(file);
    this.saveState = fs.writable ? 'saved' : 'readonly';
    await this.evaluate();
    const steps = this.tracks.find((t) => t.grid)?.grid?.steps.length;
    if (steps) this.resolution = steps;
  }

  /** Evaluates the current source; on success updates the playing pattern. */
  async evaluate(): Promise<boolean> {
    const fs = app.project;
    const file = this.selected;
    if (!fs || !file) return false;
    try {
      // A fresh loader per evaluation: the edited text is not on disk yet.
      // (Methods are bound to the target: the fs classes use private fields.)
      const overlay = new Proxy(fs, {
        get: (target, prop) => {
          if (prop === 'readText') {
            return (p: string) => (p === file ? Promise.resolve(this.source) : target.readText(p));
          }
          const value: unknown = Reflect.get(target, prop);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const loader = new ModuleLoader(overlay, swcWasmTranspile, {
        '@amigo/trommel': runtime,
        ...runtime.strudelModules(),
      });
      const ns = await loader.import(file);
      const def = patternDefinitionOf(ns.default);
      if (!def) throw new Error('default export is not a pattern (definePattern(...) or stack(...))');
      this.def = def;
      this.error = '';
      if (this.#player?.playing) await this.#player.update(def, this.#pool());
      return true;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  /** Replaces the source, re-evaluates and saves (debounced). */
  async setSource(src: string): Promise<void> {
    this.source = src;
    await this.evaluate();
    const fs = app.project;
    if (!fs?.writable) {
      this.saveState = 'readonly';
      return;
    }
    this.saveState = 'pending';
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => void this.#save(), SAVE_DELAY_MS);
  }

  async #save(): Promise<void> {
    const fs = app.project;
    if (!fs || !this.selected) return;
    try {
      await fs.writeText(this.selected, this.source);
      this.saveState = 'saved';
    } catch (err) {
      this.saveState = 'error';
      this.error = `Speichern fehlgeschlagen: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async flush(): Promise<void> {
    if (this.saveState !== 'pending') return;
    clearTimeout(this.#saveTimer);
    await this.#save();
  }

  #edit(f: (src: string) => string): void {
    try {
      void this.setSource(f(this.source));
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  // ------------------------------------------------------------ grid edits

  /** Click: toggle. Shift: probability 50%. Alt: cycle velocity. */
  editStep(trackIndex: number, step: number, mode: 'toggle' | 'probability' | 'velocity'): void {
    const track = this.tracks[trackIndex];
    const grid = track?.grid;
    if (!grid) return;
    const steps = grid.steps.map((s) => ({ ...s }));
    const s = steps[step] as Step;
    if (mode === 'toggle') {
      // New steps inherit the track's velocity when it is uniform.
      const velocities = new Set(grid.steps.filter((x) => x.on).map((x) => x.velocity));
      s.on = !s.on;
      s.velocity = velocities.size === 1 ? ([...velocities][0] ?? 1) : 1;
      s.probability = 1;
    } else if (mode === 'probability') {
      s.on = true;
      s.probability = s.probability === 1 ? 0.5 : 1;
    } else {
      s.on = true;
      const levels = [1, 0.75, 0.5, 0.25];
      s.velocity = levels[(levels.indexOf(s.velocity) + 1) % levels.length] ?? 1;
    }
    this.#edit((src) => replaceTrack(src, trackIndex, gridToCode({ sound: grid.sound, steps })));
  }

  setTrackCode(trackIndex: number, code: string): void {
    this.#edit((src) => replaceTrack(src, trackIndex, code.trim()));
  }

  addTrack(voice: string): void {
    this.#edit((src) => addTrack(src, `s("${voice}")`));
  }

  removeTrack(trackIndex: number): void {
    this.#edit((src) => removeTrack(src, trackIndex));
  }

  moveTrack(from: number, to: number): void {
    this.#edit((src) => moveTrack(src, from, to));
  }

  /** Changes the step resolution of all grid tracks. */
  setResolution(n: number): void {
    const tracks = this.tracks;
    this.resolution = n;
    this.#edit((src) =>
      tracks.reduce((acc, t) => (t.grid ? replaceTrack(acc, t.index, gridToCode(resample(t.grid, n))) : acc), src),
    );
  }

  setOption(key: 'tempo' | 'swing' | 'humanize', value: number | undefined): void {
    this.#edit((src) => setPatternNumber(src, key, value));
  }

  // ----------------------------------------------------------------- mixer

  updateMixer(f: (mixer: MixerConfig) => void): void {
    const mixer: MixerConfig = structuredClone(this.def?.mixer ?? {});
    f(mixer);
    this.#edit((src) => setPatternMixer(src, mixer));
  }

  setTrackMix(voice: string, patch: Partial<TrackConfig>): void {
    this.updateMixer((m) => {
      m.tracks ??= {};
      const t = { ...m.tracks[voice], ...patch };
      for (const [k, v] of Object.entries(t)) if (v === undefined || (Array.isArray(v) && v.length === 0)) delete t[k as keyof TrackConfig];
      m.tracks[voice] = t;
    });
  }

  setMasterFx(fx: MixerFxConfig[]): void {
    this.updateMixer((m) => {
      m.master = { ...m.master, fx };
      if (!fx.length) delete m.master.fx;
    });
  }

  // -------------------------------------------------------------- playback

  async play(): Promise<void> {
    if (!this.def) return;
    const engine = await app.engine();
    await resumeAudio(engine);
    const unknown = new Set<string>();
    this.#player ??= new PatternPlayer(engine, this.#pool(), {
      onUnknownSound: (s) => {
        unknown.add(s);
        this.unknownSounds = [...unknown];
      },
      onEvent: (e, time) => midi.sendEvent(e, time, engine.currentTime),
    });
    this.#player.setVoicePool(this.#pool());
    await this.#player.play(this.def);
    this.playing = true;
    const loop = () => {
      this.cycle = this.#player?.currentCycle ?? 0;
      if (this.playing) this.#raf = requestAnimationFrame(loop);
    };
    loop();
  }

  stop(): void {
    this.#player?.stop();
    midi.allNotesOff();
    this.playing = false;
    cancelAnimationFrame(this.#raf);
    this.cycle = 0;
  }

  /** Creates a pattern file from track code lines (e.g. a MIDI import). */
  async createPatternFromTracks(name: string, tracks: string[], tempo: number): Promise<string | undefined> {
    const fs = app.project;
    if (!fs?.writable) {
      this.error = 'Projekt ist schreibgeschützt';
      return undefined;
    }
    const slug = name.trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'pattern';
    let file = `${PATTERNS_DIR}/${slug}.ts`;
    for (let n = 2; await fs.exists(file); n++) file = `${PATTERNS_DIR}/${slug}-${n}.ts`;
    const src = newPatternSource(tracks.length ? tracks : ['s("~")'], tempo).replace(
      "import { stack, s } from '@strudel/core';",
      `import { stack, s${tracks.some((t) => t.startsWith('note(')) ? ', note' : ''} } from '@strudel/core';`,
    );
    await fs.writeText(file, src);
    await this.scan();
    await this.select(file);
    return file;
  }

  async createPattern(name: string): Promise<void> {
    const fs = app.project;
    if (!fs?.writable) return;
    const slug = name.trim().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'pattern';
    const file = `${PATTERNS_DIR}/${slug}.ts`;
    if (await fs.exists(file)) {
      this.error = `${file} existiert bereits`;
      return;
    }
    const first = app.voices[0]?.id ?? 'kick';
    await fs.writeText(file, newPatternSource([`s("${first}*4")`]));
    await this.scan();
    await this.select(file);
  }

  label(file: string): string {
    return basename(file).replace(/\.ts$/, '');
  }
}

export const patterns = new PatternState();
