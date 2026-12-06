// Public API of amigo-trommel-runtime (`@amigo/trommel`).
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- ships the Strudel typings
/// <reference path="./pattern/strudel.d.ts" />

export type * from './types/voice.js';
export type * from './types/engine.js';
export type * from './types/pattern.js';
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
export {
  IpcAudioEngine,
  type AudioIpcTransport,
  type IpcMessage,
  type NativeAudioUpdate,
} from './engine-bridge/ipc.js';
export type { MainToWorklet, WorkletToMain } from './engine-bridge/protocol.js';

export {
  computeSpectrogram,
  decodeAudio,
  filterResponse,
  initCoreWasm,
  type DecodedAudio,
  type SpectrogramData,
} from './audio/core-wasm.js';

export { definePattern, isStrudelPattern, isTrommelPattern, patternDefinitionOf, DEFAULT_TEMPO } from './pattern/define-pattern.js';
export { cyclesPerSecond, patternToEventStream, queryEvents } from './pattern/events.js';
export { PatternPlayer, type PatternPlayerOptions } from './pattern/player.js';
export { initStrudel, strudelModules } from './pattern/strudel-bridge.js';
export {
  hapToTrigger,
  resolveVoice,
  STRUDEL_ALIASES,
  voicePool,
  type VoiceInfo,
  type VoicePool,
} from './pattern/voice-output.js';
export { midiToNote, noteToMidi } from './pattern/notes.js';

export type * from './analysis/types.js';
export {
  analyzeAudio,
  analyzeBeats,
  analyzeOnsets,
  analyzeSilence,
  encodeWav,
  sliceInterleaved,
  sliceRanges,
  suggestLoopPoints,
} from './analysis/audio-analysis.js';
export { AnalysisClient, type AnalysisRequest, type AnalysisResponse } from './analysis/client.js';

export * from './midi/index.js';
export * from './codegen/index.js';
