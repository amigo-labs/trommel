/**
 * Strudel setup. Strudel (AGPL-3.0-or-later) is used directly; this module
 * only enables mini-notation for plain strings and exposes the modules for
 * project-file evaluation.
 */

import * as core from '@strudel/core';
import * as mini from '@strudel/mini';

let ready = false;

/** Enables mini-notation for all strings (`s("bd*4")`). Idempotent. */
export function initStrudel(): void {
  if (ready) return;
  mini.miniAllStrings();
  ready = true;
}

/** Host modules for evaluating pattern files (`import { s } from '@strudel/core'`). */
export function strudelModules(): Record<string, Record<string, unknown>> {
  initStrudel();
  return { '@strudel/core': core, '@strudel/mini': mini };
}

/** Strudel's Pattern class. */
export const StrudelPatternClass = core.Pattern;

export { core as strudel };
