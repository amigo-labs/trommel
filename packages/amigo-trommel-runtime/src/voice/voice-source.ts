import type { NoteName, SampleSource } from '../types/voice.js';
import { VoiceDefinitionError } from '../types/errors.js';
import { checkMin, checkNote, checkRange } from './validate.js';

export interface SampleOptions {
  /** Path relative to the voice file. */
  file: string;
  /** Default `'C4'`. Pitch of the recorded sample. */
  rootNote?: NoteName;
  /** Default `false`. */
  loop?: boolean;
  /** Seconds. */
  loopStart?: number;
  /** Seconds. */
  loopEnd?: number;
  /** Seconds. Default 0. */
  startOffset?: number;
  /** Default `false`. */
  reverse?: boolean;
  /** Cents, -100..100. Default 0. */
  detune?: number;
}

/** Sample-based voice source. */
export function sample(options: SampleOptions): SampleSource {
  if (typeof options.file !== 'string' || options.file.length === 0) {
    throw new VoiceDefinitionError('must be a non-empty path', 'source.file');
  }
  const source: SampleSource = {
    kind: 'sample',
    file: options.file,
    rootNote: checkNote('source.rootNote', options.rootNote ?? 'C4') as NoteName,
    loop: options.loop ?? false,
    startOffset: checkMin('source.startOffset', options.startOffset ?? 0, 0),
    reverse: options.reverse ?? false,
    detune: checkRange('source.detune', options.detune ?? 0, -100, 100),
  };
  if (options.loopStart !== undefined) source.loopStart = checkMin('source.loopStart', options.loopStart, 0);
  if (options.loopEnd !== undefined) source.loopEnd = checkMin('source.loopEnd', options.loopEnd, 0);
  if (source.loopStart !== undefined && source.loopEnd !== undefined && source.loopEnd <= source.loopStart) {
    throw new VoiceDefinitionError('loopEnd must be greater than loopStart', 'source.loopEnd');
  }
  return source;
}
