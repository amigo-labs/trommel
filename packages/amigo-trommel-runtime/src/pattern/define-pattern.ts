import type { PatternDefinition, StrudelPattern, TrommelPattern } from '../types/pattern.js';
import { VoiceDefinitionError } from '../types/errors.js';
import { checkRange } from '../voice/validate.js';
import { StrudelPatternClass } from './strudel-bridge.js';

export const DEFAULT_TEMPO = 120;

class PatternImpl implements TrommelPattern {
  constructor(readonly __patternDefinition: PatternDefinition) {}
}

export function isStrudelPattern(value: unknown): value is StrudelPattern {
  return value instanceof StrudelPatternClass;
}

export function isTrommelPattern(value: unknown): value is TrommelPattern {
  return value instanceof PatternImpl;
}

/** Defines a pattern: a Strudel pattern plus tempo, mixer and timing feel. */
export function definePattern(def: PatternDefinition): TrommelPattern {
  if (!isStrudelPattern(def.pattern)) {
    throw new VoiceDefinitionError('expected a Strudel pattern (e.g. stack(s("bd*4")))', 'pattern');
  }
  const out: PatternDefinition = { pattern: def.pattern, tempo: checkRange('tempo', def.tempo ?? DEFAULT_TEMPO, 1, 999) };
  if (def.mixer) out.mixer = def.mixer;
  if (def.swing !== undefined) out.swing = checkRange('swing', def.swing, 0, 1);
  if (def.humanize !== undefined) out.humanize = checkRange('humanize', def.humanize, 0, 50);
  return new PatternImpl(out);
}

/**
 * Normalizes a pattern module's default export: `definePattern(...)` or a
 * bare Strudel pattern (`export default stack(...)`).
 */
export function patternDefinitionOf(value: unknown): PatternDefinition | undefined {
  if (isTrommelPattern(value)) return value.__patternDefinition;
  if (isStrudelPattern(value)) return { pattern: value, tempo: DEFAULT_TEMPO };
  return undefined;
}
