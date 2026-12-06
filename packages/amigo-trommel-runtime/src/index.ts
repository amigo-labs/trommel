// Public API of amigo-trommel-runtime (`@amigo/trommel`).

export type * from './types/voice.js';
export type * from './types/engine.js';
export { AudioEngineError, VoiceDefinitionError, VoiceLoadError } from './types/errors.js';

export { defineVoice, isVoice, voiceDefinitionOf, type VoiceInput } from './voice/define-voice.js';
export { sample, type SampleOptions } from './voice/voice-source.js';
export { envelope, lfo, type EnvelopeOptions, type LfoOptions } from './voice/modulation.js';
export { filter, type FilterOptions } from './voice/filter.js';
export {
  bitcrusher,
  chorus,
  compressor,
  limiter,
  type CompressorOptions,
  type LimiterOptions,
  delay,
  distortion,
  eq3,
  reverb,
  type BitcrusherOptions,
  type ChorusOptions,
  type DelayOptions,
  type DistortionOptions,
  type Eq3Options,
  type ReverbOptions,
} from './voice/fx/index.js';
export { deserializeVoiceDefinition, serializeVoiceDefinition } from './voice/serialize.js';

export { createAudioEngine } from './engine-bridge/create.js';
export { WebAudioEngine, type WebAudioEngineOptions } from './engine-bridge/web.js';
export { NativeAudioEngine, type TrommelNativeBridge } from './engine-bridge/native.js';
export type { MainToWorklet, WorkletToMain } from './engine-bridge/protocol.js';

export {
  computeSpectrogram,
  decodeAudio,
  filterResponse,
  initCoreWasm,
  type DecodedAudio,
  type SpectrogramData,
} from './audio/core-wasm.js';
