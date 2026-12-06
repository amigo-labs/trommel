// QuickJS-safe entry (`@amigo/trommel/core`): voice and pattern definitions
// plus pattern evaluation — no WASM, no Web Audio. Used by
// amigo-trommel-build and the amigo-engine to evaluate project files.

export type * from './types/voice.js';
export type * from './types/pattern.js';
export { AudioEngineError, VoiceDefinitionError, VoiceLoadError } from './types/errors.js';
export { defineVoice, isVoice, voiceDefinitionOf } from './voice/define-voice.js';
export { sample } from './voice/voice-source.js';
export { envelope, lfo } from './voice/modulation.js';
export { filter } from './voice/filter.js';
export { bitcrusher, chorus, compressor, delay, distortion, eq3, limiter, reverb } from './voice/fx/index.js';
export { deserializeVoiceDefinition, serializeVoiceDefinition } from './voice/serialize.js';
export { definePattern, isStrudelPattern, isTrommelPattern, patternDefinitionOf, DEFAULT_TEMPO } from './pattern/define-pattern.js';
export { cyclesPerSecond, patternToEventStream, queryEvents } from './pattern/events.js';
export { initStrudel, strudelModules } from './pattern/strudel-bridge.js';
export { hapToTrigger, resolveVoice, STRUDEL_ALIASES, voicePool } from './pattern/voice-output.js';
export { midiToNote, noteToMidi } from './pattern/notes.js';
export { PatternPlayer } from './pattern/player.js';
export { NativeAudioEngine } from './engine-bridge/native.js';
export * from './codegen/index.js';
export { parseMidiFile, writeMidiFile } from './midi/smf.js';
export { midiChannels, midiToStepTracks, patternToMidi, stepTrackCode, suggestDrumVoice } from './midi/pattern-midi.js';

/** `defineConfig` for `trommel.config.ts` (identity, typed). */
export function defineConfig<T extends TrommelConfig>(config: T): T {
  return config;
}

export interface TrommelConfig {
  name: string;
  version?: string;
  audio?: { outputFormat?: 'wav' | 'opus' | 'ogg'; sampleRate?: number; bitrate?: number; channels?: 1 | 2 };
  patterns?: {
    strategy?: Record<string, 'static' | 'dynamic'>;
    defaultStrategy?: 'auto' | 'static' | 'dynamic';
    /** Cycles rendered for static patterns (per pattern or default). */
    cycles?: Record<string, number> | number;
  };
  targets?: ('web' | 'engine')[];
  optimize?: { deduplicateSamples?: boolean; compressSamples?: boolean; stripUnusedVoices?: boolean };
}

import * as strudelCore from '@strudel/core';
export { strudelCore };
