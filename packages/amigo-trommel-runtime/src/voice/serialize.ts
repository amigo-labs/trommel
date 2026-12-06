import { VoiceDefinitionError } from '../types/errors.js';
import type { Voice, VoiceDefinition } from '../types/voice.js';
import { voiceDefinitionOf } from './define-voice.js';

/** JSON for the Rust core (`amigo_audio_core::VoiceDefinition::from_json`). */
export function serializeVoiceDefinition(def: Voice | VoiceDefinition): string {
  return JSON.stringify(voiceDefinitionOf(def));
}

/** Parses a voice definition produced by {@link serializeVoiceDefinition}. */
export function deserializeVoiceDefinition(json: string): VoiceDefinition {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as { source?: { kind?: unknown } }).source?.kind !== 'string'
  ) {
    throw new VoiceDefinitionError('not a voice definition', '$');
  }
  return value as VoiceDefinition;
}
