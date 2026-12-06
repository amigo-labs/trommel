import type {
  BitcrusherFx,
  ChorusFx,
  CompressorFx,
  LimiterFx,
  DelayFx,
  DelayTime,
  DistortionFx,
  Eq3Fx,
  ReverbFx,
} from '../../types/voice.js';
import { VoiceDefinitionError } from '../../types/errors.js';
import { checkMin, checkOneOf, checkRange } from '../validate.js';

const unit = (path: string, v: number) => checkRange(path, v, 0, 1);

export interface DistortionOptions {
  /** Default `'soft'`. */
  type?: DistortionFx['type'];
  drive: number;
  /** Default 1. */
  mix?: number;
}

export function distortion(options: DistortionOptions): DistortionFx {
  return {
    kind: 'distortion',
    type: checkOneOf('distortion.type', options.type ?? 'soft', ['soft', 'hard', 'foldback']),
    drive: unit('distortion.drive', options.drive),
    mix: unit('distortion.mix', options.mix ?? 1),
  };
}

export interface DelayOptions {
  time: DelayTime;
  feedback: number;
  mix: number;
  /** Default false. */
  pingPong?: boolean;
}

const BEAT_RE = /^\d+\/\d+$/;

export function delay(options: DelayOptions): DelayFx {
  const { time } = options;
  if (typeof time === 'string') {
    if (!BEAT_RE.test(time) || time.startsWith('0') || time.endsWith('/0')) {
      throw new VoiceDefinitionError(`invalid beat notation "${time}"`, 'delay.time');
    }
  } else {
    checkRange('delay.time', time, 0, 10);
  }
  return {
    kind: 'delay',
    time,
    feedback: checkRange('delay.feedback', options.feedback, 0, 0.99),
    mix: unit('delay.mix', options.mix),
    pingPong: options.pingPong ?? false,
  };
}

export interface ReverbOptions {
  /** Default `'plate'`. */
  type?: ReverbFx['type'];
  /** 0..1, default 0.5. */
  size?: number;
  /** Seconds, default 1.5. */
  decay?: number;
  /** Default 0.3. */
  mix?: number;
}

export function reverb(options: ReverbOptions = {}): ReverbFx {
  return {
    kind: 'reverb',
    type: checkOneOf('reverb.type', options.type ?? 'plate', ['plate', 'hall', 'spring']),
    size: unit('reverb.size', options.size ?? 0.5),
    decay: checkRange('reverb.decay', options.decay ?? 1.5, 0.05, 30),
    mix: unit('reverb.mix', options.mix ?? 0.3),
  };
}

export interface ChorusOptions {
  rate: number;
  depth: number;
  mix: number;
}

export function chorus(options: ChorusOptions): ChorusFx {
  return {
    kind: 'chorus',
    rate: checkRange('chorus.rate', options.rate, 0, 20),
    depth: unit('chorus.depth', options.depth),
    mix: unit('chorus.mix', options.mix),
  };
}

export interface BitcrusherOptions {
  bits: number;
  sampleRate: number;
  /** Default 1. */
  mix?: number;
}

export function bitcrusher(options: BitcrusherOptions): BitcrusherFx {
  return {
    kind: 'bitcrusher',
    bits: checkRange('bitcrusher.bits', options.bits, 1, 16),
    sampleRate: checkMin('bitcrusher.sampleRate', options.sampleRate, 1),
    mix: unit('bitcrusher.mix', options.mix ?? 1),
  };
}

export interface Eq3Options {
  low: number;
  mid: number;
  high: number;
  /** Hz, default 250. */
  lowFreq?: number;
  /** Hz, default 4000. */
  highFreq?: number;
}

export interface CompressorOptions {
  /** dB, default -18. */
  threshold?: number;
  /** Default 4. */
  ratio?: number;
  /** Seconds, default 0.01. */
  attack?: number;
  /** Seconds, default 0.1. */
  release?: number;
  /** dB, default 0. */
  makeup?: number;
}

/** Bus compressor (mixer FX, not part of voices). */
export function compressor(options: CompressorOptions = {}): CompressorFx {
  return {
    kind: 'compressor',
    threshold: checkRange('compressor.threshold', options.threshold ?? -18, -80, 0),
    ratio: checkRange('compressor.ratio', options.ratio ?? 4, 1, 100),
    attack: checkRange('compressor.attack', options.attack ?? 0.01, 0, 1),
    release: checkRange('compressor.release', options.release ?? 0.1, 0.001, 5),
    makeup: checkRange('compressor.makeup', options.makeup ?? 0, -24, 24),
  };
}

export interface LimiterOptions {
  /** dB, default -0.3. */
  ceiling?: number;
  /** Seconds, default 0.05. */
  release?: number;
}

/** Master limiter (mixer FX). */
export function limiter(options: LimiterOptions = {}): LimiterFx {
  return {
    kind: 'limiter',
    ceiling: checkRange('limiter.ceiling', options.ceiling ?? -0.3, -24, 0),
    release: checkRange('limiter.release', options.release ?? 0.05, 0.001, 5),
  };
}

export function eq3(options: Eq3Options): Eq3Fx {
  const db = (p: string, v: number) => checkRange(p, v, -24, 24);
  const fx: Eq3Fx = {
    kind: 'eq3',
    low: db('eq3.low', options.low),
    mid: db('eq3.mid', options.mid),
    high: db('eq3.high', options.high),
    lowFreq: checkRange('eq3.lowFreq', options.lowFreq ?? 250, 20, 20000),
    highFreq: checkRange('eq3.highFreq', options.highFreq ?? 4000, 20, 20000),
  };
  if (fx.highFreq <= fx.lowFreq) throw new VoiceDefinitionError('must be above lowFreq', 'eq3.highFreq');
  return fx;
}
