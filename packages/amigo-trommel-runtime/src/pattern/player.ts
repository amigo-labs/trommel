import type { AudioEngine } from '../types/engine.js';
import type { PatternDefinition, PatternEvent } from '../types/pattern.js';
import { DEFAULT_TEMPO } from './define-pattern.js';
import { cyclesPerSecond, queryEvents } from './events.js';
import type { VoicePool } from './voice-output.js';

export interface PatternPlayerOptions {
  /** How far ahead events are scheduled (seconds). Default 0.1. */
  lookahead?: number;
  /** Scheduler interval (ms). Default 25; 0 = drive `tick()` manually. */
  interval?: number;
  /** Delay before the first cycle starts (seconds). Default 0.05. */
  startDelay?: number;
  /** Called once per unknown sound name. */
  onUnknownSound?: (sound: string) => void;
  /** Called for every scheduled trigger (e.g. to mirror it to MIDI out). */
  onEvent?: (event: PatternEvent, time: number) => void;
}

/**
 * Plays a pattern on an engine: queries Strudel in small windows on the
 * control thread and schedules sample-accurate triggers (lookahead
 * scheduling). Pattern and tempo changes take effect from the next window.
 */
export class PatternPlayer {
  #def: PatternDefinition | undefined;
  #start = 0;
  #scheduledUntil = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #reported = new Set<string>();
  readonly #lookahead: number;
  readonly #interval: number;
  readonly #startDelay: number;

  constructor(
    private readonly engine: AudioEngine,
    private pool: VoicePool,
    private readonly options: PatternPlayerOptions = {},
  ) {
    this.#lookahead = options.lookahead ?? 0.1;
    this.#interval = options.interval ?? 25;
    this.#startDelay = options.startDelay ?? 0.05;
  }

  get playing(): boolean {
    return this.#def !== undefined;
  }

  #cps(): number {
    return cyclesPerSecond(this.#def?.tempo ?? DEFAULT_TEMPO);
  }

  /** Current position in cycles (fractional), or 0 when stopped. */
  get currentCycle(): number {
    if (!this.#def) return 0;
    return Math.max(0, (this.engine.currentTime - this.#start) * this.#cps());
  }

  /** Starts playback (applies the pattern's tempo and mixer). */
  async play(def: PatternDefinition): Promise<void> {
    this.stop();
    this.engine.setTempo(def.tempo ?? DEFAULT_TEMPO);
    if (def.mixer) await this.engine.applyMixer(def.mixer);
    this.#def = def;
    this.#start = this.engine.currentTime + this.#startDelay;
    this.#scheduledUntil = 0;
    if (this.#interval > 0) this.#timer = setInterval(() => this.tick(), this.#interval);
    this.tick();
  }

  /** Swaps the pattern while playing (live coding); keeps the position. */
  async update(def: PatternDefinition, pool?: VoicePool): Promise<void> {
    if (pool) this.pool = pool;
    if (!this.#def) return;
    const cycle = this.currentCycle;
    const now = this.engine.currentTime;
    this.#def = def;
    // Rebase so `start + cycle / cps` stays continuous under tempo changes.
    this.#start = now - cycle / this.#cps();
    this.engine.setTempo(def.tempo ?? DEFAULT_TEMPO);
    if (def.mixer) await this.engine.applyMixer(def.mixer);
  }

  /** Updates the voice pool (e.g. after voices changed). */
  setVoicePool(pool: VoicePool): void {
    this.pool = pool;
  }

  /** Schedules everything up to `now + lookahead`. */
  tick(): void {
    const def = this.#def;
    if (!def) return;
    const cps = this.#cps();
    const until = (this.engine.currentTime + this.#lookahead - this.#start) * cps;
    if (until <= this.#scheduledUntil) return;
    const unknown = new Set<string>();
    const events = queryEvents(def, this.#scheduledUntil, until, this.pool, unknown);
    this.#scheduledUntil = until;
    for (const e of events) {
      const time = this.#start + e.time;
      const id = this.engine.trigger(e.voice, e.params, time);
      this.engine.release(id, time + e.duration);
      this.options.onEvent?.(e, time);
    }
    for (const s of unknown) {
      if (!this.#reported.has(s)) {
        this.#reported.add(s);
        this.options.onUnknownSound?.(s);
      }
    }
  }

  /** Stops scheduling and silences the engine. */
  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    if (this.#def) this.engine.stopAll();
    this.#def = undefined;
  }
}
