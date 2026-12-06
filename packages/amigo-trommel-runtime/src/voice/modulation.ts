import type { EnvelopeCurve, EnvelopeSlot, LfoSlot, LfoWaveform, ModulationTarget } from '../types/voice.js';
import { checkMin, checkOneOf, checkRange } from './validate.js';

export interface EnvelopeOptions {
  target: ModulationTarget;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** Default 1. */
  amount?: number;
  /** Default `'exp'`. */
  curve?: EnvelopeCurve;
}

/** ADSR envelope modulation slot. Times in seconds. */
export function envelope(options: EnvelopeOptions): EnvelopeSlot {
  return {
    kind: 'envelope',
    target: options.target,
    attack: checkMin('envelope.attack', options.attack, 0),
    decay: checkMin('envelope.decay', options.decay, 0),
    sustain: checkRange('envelope.sustain', options.sustain, 0, 1),
    release: checkMin('envelope.release', options.release, 0),
    amount: checkRange('envelope.amount', options.amount ?? 1, -Infinity, Infinity),
    curve: checkOneOf('envelope.curve', options.curve ?? 'exp', ['linear', 'exp', 'log']),
  };
}

export interface LfoOptions {
  target: ModulationTarget;
  waveform: LfoWaveform;
  /** Hz (beats with `sync: 'tempo'`). */
  rate: number;
  amount: number;
  /** 0..1, default 0. */
  phase?: number;
  /** Default `'free'`. */
  sync?: 'free' | 'tempo';
}

/** LFO modulation slot. */
export function lfo(options: LfoOptions): LfoSlot {
  return {
    kind: 'lfo',
    target: options.target,
    waveform: checkOneOf('lfo.waveform', options.waveform, ['sine', 'triangle', 'square', 'sawtooth', 'random']),
    rate: checkMin('lfo.rate', options.rate, 0),
    amount: checkRange('lfo.amount', options.amount, -Infinity, Infinity),
    phase: checkRange('lfo.phase', options.phase ?? 0, 0, 1),
    sync: checkOneOf('lfo.sync', options.sync ?? 'free', ['free', 'tempo']),
  };
}
