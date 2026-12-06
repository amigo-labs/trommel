import type { Pattern } from '@strudel/core';
import type { EventStream, PatternDefinition, PatternEvent } from '../types/pattern.js';
import { DEFAULT_TEMPO } from './define-pattern.js';
import { initStrudel } from './strudel-bridge.js';
import { hapToTrigger, type VoicePool } from './voice-output.js';

/** Cycles per second: one cycle is a 4/4 bar. */
export function cyclesPerSecond(tempo: number): number {
  return tempo / 240;
}

/** Deterministic pseudo-random value in [-1, 1) from a number. */
function hashUnit(x: number): number {
  let h = Math.floor(x * 1e6) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h ^= h >>> 16;
  return ((h >>> 0) / 0x100000000) * 2 - 1;
}

/** Applies swing (off-beat 16ths) and humanize to an onset in cycles. */
function feel(cycle: number, swing: number, humanizeCycles: number): number {
  let t = cycle;
  if (swing > 0) {
    const sixteenth = 1 / 16;
    const pos = cycle / sixteenth;
    const index = Math.round(pos);
    if (Math.abs(pos - index) < 1e-9 && index % 2 === 1) t += swing * (sixteenth / 3);
  }
  if (humanizeCycles > 0) t += hashUnit(cycle) * humanizeCycles;
  return t;
}

/**
 * Evaluates `[fromCycle, toCycle)` of a pattern into voice triggers. Times
 * are seconds from cycle 0. Haps whose sound has no voice are skipped.
 */
export function queryEvents(
  def: PatternDefinition,
  fromCycle: number,
  toCycle: number,
  pool: VoicePool,
  unknownSounds?: Set<string>,
): PatternEvent[] {
  initStrudel();
  const cps = cyclesPerSecond(def.tempo ?? DEFAULT_TEMPO);
  const swing = def.swing ?? 0;
  const humanize = ((def.humanize ?? 0) / 1000) * cps;
  const pattern = def.pattern as Pattern;
  const events: PatternEvent[] = [];
  for (const hap of pattern.queryArc(fromCycle, toCycle)) {
    if (!hap.hasOnset() || !hap.whole) continue;
    const trigger = hapToTrigger(hap.value, pool);
    if (!trigger) {
      const v = hap.value as { s?: unknown };
      if (unknownSounds && typeof v?.s === 'string') unknownSounds.add(v.s);
      continue;
    }
    const begin = hap.whole.begin.valueOf();
    const end = hap.whole.end.valueOf();
    events.push({
      time: Math.max(0, feel(begin, swing, humanize)) / cps,
      voice: trigger.voice,
      params: trigger.params,
      duration: (end - begin) / cps,
    });
  }
  return events.sort((a, b) => a.time - b.time || a.voice.localeCompare(b.voice));
}

/** Pre-evaluates `cycles` cycles into a JSON event stream (static patterns). */
export function patternToEventStream(def: PatternDefinition, pool: VoicePool, cycles = 1): EventStream {
  const tempo = def.tempo ?? DEFAULT_TEMPO;
  return {
    tempo,
    duration: cycles / cyclesPerSecond(tempo),
    events: queryEvents(def, 0, cycles, pool),
  };
}
