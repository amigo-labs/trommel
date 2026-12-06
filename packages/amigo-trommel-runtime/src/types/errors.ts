/** Base class of all runtime errors. */
export class AudioEngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioEngineError';
  }
}

/** A voice could not be loaded (invalid definition, missing sample, ...). */
export class VoiceLoadError extends AudioEngineError {
  constructor(
    public readonly voiceId: string,
    message: string,
  ) {
    super(`voice "${voiceId}": ${message}`);
    this.name = 'VoiceLoadError';
  }
}

/** A voice definition failed validation. */
export class VoiceDefinitionError extends Error {
  constructor(
    message: string,
    public readonly path: string,
  ) {
    super(`${path}: ${message}`);
    this.name = 'VoiceDefinitionError';
  }
}
