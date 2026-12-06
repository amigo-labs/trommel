import { VoiceDefinitionError } from '../types/errors.js';

/** Throws unless `value` is a finite number within `[min, max]`. */
export function checkRange(path: string, value: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new VoiceDefinitionError(`expected a number in [${min}, ${max}], got ${String(value)}`, path);
  }
  return value;
}

/** Throws unless `value` is a finite number `>= min`. */
export function checkMin(path: string, value: number, min: number): number {
  return checkRange(path, value, min, Number.POSITIVE_INFINITY);
}

/** Throws unless `value` is one of `allowed`. */
export function checkOneOf<T extends string>(path: string, value: T, allowed: readonly T[]): T {
  if (!allowed.includes(value)) {
    throw new VoiceDefinitionError(`expected one of ${allowed.join(', ')}, got ${String(value)}`, path);
  }
  return value;
}

const NOTE_RE = /^[A-Ga-g](#|b|s)*-?\d+$/;

export function checkNote(path: string, value: string | number): string | number {
  if (typeof value === 'number') return checkRange(path, value, 0, 127);
  if (!NOTE_RE.test(value)) throw new VoiceDefinitionError(`invalid note name "${value}"`, path);
  return value;
}
