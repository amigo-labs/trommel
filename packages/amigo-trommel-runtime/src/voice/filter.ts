import type { FilterConfig, FilterType } from '../types/voice.js';
import { checkOneOf, checkRange } from './validate.js';

export interface FilterOptions {
  type: FilterType;
  /** Hz. Default 20000 (ignored for bypass). */
  cutoff?: number;
  /** 0..1, default 0. */
  resonance?: number;
  /** 0..1, default 0. */
  drive?: number;
}

/** The voice's state-variable filter slot. */
export function filter(options: FilterOptions): FilterConfig {
  return {
    type: checkOneOf('filter.type', options.type, ['lowpass', 'highpass', 'bandpass', 'notch', 'bypass']),
    cutoff: checkRange('filter.cutoff', options.cutoff ?? 20000, 10, 24000),
    resonance: checkRange('filter.resonance', options.resonance ?? 0, 0, 1),
    drive: checkRange('filter.drive', options.drive ?? 0, 0, 1),
  };
}
