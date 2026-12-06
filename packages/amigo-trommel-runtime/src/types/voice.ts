/**
 * Voice types. Everything here is plain data (no closures) so a definition
 * serializes with `JSON.stringify` and deserializes in Rust
 * (`amigo_audio_core::VoiceDefinition`). Tagged unions use `kind`.
 */

/** A note name like `'C4'`, `'F#2'`, `'Bb3'`, or a MIDI note number. */
export type NoteName = `${'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B'}${'' | '#' | 'b'}${number}` | number;

/** Value of an externalized parameter. */
export type ParamValue = number | boolean | string;

// ---------------------------------------------------------------- source

export interface SampleSource {
  kind: 'sample';
  /** Path relative to the voice file; also the sample key in the engine. */
  file: string;
  rootNote: NoteName;
  loop: boolean;
  /** Seconds. */
  loopStart?: number;
  /** Seconds. */
  loopEnd?: number;
  /** Seconds. */
  startOffset: number;
  reverse: boolean;
  /** Cents. */
  detune: number;
}

/** Phase 1 knows sample sources only (oscillators are Phase 2). */
export type VoiceSource = SampleSource;

// ------------------------------------------------------------ modulation

/** Standard modulation targets; FX targets look like `fx.delay.mix`. */
export type ModulationTarget =
  | 'amp'
  | 'pitch'
  | 'filter.cutoff'
  | 'filter.resonance'
  | 'pan'
  | `fx.${string}`;

export type EnvelopeCurve = 'linear' | 'exp' | 'log';

export interface EnvelopeSlot {
  kind: 'envelope';
  target: ModulationTarget;
  /** Seconds. */
  attack: number;
  /** Seconds. */
  decay: number;
  /** 0..1 */
  sustain: number;
  /** Seconds. */
  release: number;
  amount: number;
  curve: EnvelopeCurve;
}

export type LfoWaveform = 'sine' | 'triangle' | 'square' | 'sawtooth' | 'random';

export interface LfoSlot {
  kind: 'lfo';
  target: ModulationTarget;
  waveform: LfoWaveform;
  /** Hz, or beats when `sync` is `'tempo'`. */
  rate: number;
  amount: number;
  /** 0..1 start phase. */
  phase: number;
  sync: 'free' | 'tempo';
}

export type ModulationSlot = EnvelopeSlot | LfoSlot;

// ---------------------------------------------------------------- filter

export type FilterType = 'lowpass' | 'highpass' | 'bandpass' | 'notch' | 'bypass';

export interface FilterConfig {
  type: FilterType;
  /** Hz. */
  cutoff: number;
  /** 0..1 */
  resonance: number;
  /** 0..1 saturation before the filter. */
  drive: number;
}

// -------------------------------------------------------------------- fx

/** Seconds, or beat notation such as `'1/4'`, `'1/8'`, `'3/16'`. */
export type DelayTime = number | `${number}/${number}`;

export interface DistortionFx {
  kind: 'distortion';
  type: 'soft' | 'hard' | 'foldback';
  drive: number;
  mix: number;
}

export interface DelayFx {
  kind: 'delay';
  time: DelayTime;
  feedback: number;
  mix: number;
  pingPong: boolean;
}

export interface ReverbFx {
  kind: 'reverb';
  type: 'plate' | 'hall' | 'spring';
  size: number;
  /** Seconds. */
  decay: number;
  mix: number;
}

export interface ChorusFx {
  kind: 'chorus';
  /** Hz. */
  rate: number;
  depth: number;
  mix: number;
}

export interface BitcrusherFx {
  kind: 'bitcrusher';
  /** 1..16 */
  bits: number;
  /** Target sample rate in Hz. */
  sampleRate: number;
  mix: number;
}

export interface Eq3Fx {
  kind: 'eq3';
  /** dB, -24..24 */
  low: number;
  mid: number;
  high: number;
  /** Hz crossover. */
  lowFreq: number;
  highFreq: number;
}

export type FxConfig = DistortionFx | DelayFx | ReverbFx | ChorusFx | BitcrusherFx | Eq3Fx;

/** An FX slot in a voice: the effect plus an optional bypass switch. */
export type FxSlot = FxConfig & { bypass?: boolean };

/** Bus compressor (mixer FX). */
export interface CompressorFx {
  kind: 'compressor';
  /** dB. */
  threshold: number;
  ratio: number;
  /** Seconds. */
  attack: number;
  /** Seconds. */
  release: number;
  /** dB. */
  makeup: number;
}

/** Master limiter (mixer FX). */
export interface LimiterFx {
  kind: 'limiter';
  /** dB. */
  ceiling: number;
  /** Seconds. */
  release: number;
}

/** Effects usable on mixer tracks, busses and the master. */
export type MixerFxConfig = FxConfig | CompressorFx | LimiterFx;

export interface TrackConfig {
  gain?: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  fx?: MixerFxConfig[];
  /** Send level per bus id. */
  sends?: Record<string, number>;
}

export interface BusConfig {
  gain?: number;
  fx?: MixerFxConfig[];
}

/** Mixer setup (tracks are named after voices). */
export interface MixerConfig {
  tracks?: Record<string, TrackConfig>;
  busses?: Record<string, BusConfig>;
  master?: BusConfig;
}

// ------------------------------------------------------ external params

export type ParamMap = 'linear' | { from: [number, number]; to: [number, number] };

export interface EnumParamBinding {
  type: 'enum';
  values: string[];
  bindings: { when: string; set: Record<string, number> }[];
}

export interface ContinuousParamBinding {
  type: 'continuous';
  range: [number, number];
  bindings: { target: string; map: ParamMap }[];
}

export type ParamBinding = EnumParamBinding | ContinuousParamBinding;

export type ParamBindings<TParams extends string> = Partial<Record<TParams, ParamBinding>>;

// ------------------------------------------------------------- polyphony

export type StealingStrategy = 'oldest' | 'quietest' | 'similar';

export type PolyphonyConfig = 'mono' | { poly: number; stealing?: StealingStrategy };

// ------------------------------------------------------------ definition

/** Serializable voice definition (the JSON the Rust core consumes). */
export interface VoiceDefinition<TParams extends string = string> {
  source: VoiceSource;
  modulation?: ModulationSlot[];
  filter?: FilterConfig;
  fx?: FxSlot[];
  externalParams?: TParams[];
  paramBindings?: ParamBindings<TParams>;
  polyphony?: PolyphonyConfig;
}

/** Parameters of a trigger; custom keys must be declared in `externalParams`. */
export type VoiceTriggerParams<TParams extends string = string> = {
  velocity?: number;
  pitch?: number;
  pan?: number;
} & {
  [K in TParams]?: ParamValue;
};

/** Handle of one sounding instance, returned by `voice.trigger()`. */
export interface VoiceTriggerNode<TParams extends string = string> {
  readonly voiceId: string;
  readonly instanceId: InstanceId;
  release(): void;
  stop(): void;
  setParam(name: TParams | 'velocity' | 'pitch' | 'pan', value: ParamValue): void;
}

/** Instance id (plain number, unique per engine). */
export type InstanceId = number;

/** A voice as exported from a voice file. */
export interface Voice<TParams extends string = string> {
  readonly __voiceDefinition: VoiceDefinition<TParams>;
  /** Set when the voice is loaded into an engine (`''` before). */
  readonly __voiceId: string;
  /** Triggers the voice on the engine it was loaded into. */
  trigger(params?: VoiceTriggerParams<TParams>): VoiceTriggerNode<TParams>;
  /** Releases every instance triggered through this voice object. */
  release(): void;
}
