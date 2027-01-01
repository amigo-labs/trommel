/**
 * Targeted edits of pattern files. Grid edits only replace the text of one
 * `stack(...)` argument; options and the mixer are edited as properties of
 * the `definePattern({...})` argument. Everything else stays untouched.
 */

import type { MixerConfig } from '../types/voice.js';
import { ensureImports, literal, mixerLiteral } from './voice.js';

export class PatternSourceError extends Error {}

const OPEN = '([{';
const CLOSE = ')]}';

/** Index of the bracket closing the one at `open`, skipping strings/comments. */
export function matchBracket(src: string, open: number): number {
  const stack: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i] ?? '';
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return -1;
    } else if (c === '/' && next === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i <= 0) return -1;
    } else if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (OPEN.includes(c)) stack.push(CLOSE[OPEN.indexOf(c)] ?? '');
    else if (CLOSE.includes(c)) {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Splits the inside of a call `(open, close)` into top-level arguments. */
function splitArgs(src: string, open: number, close: number): { start: number; end: number }[] {
  const args: { start: number; end: number }[] = [];
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    const c = src[i] ?? '';
    if (OPEN.includes(c) || c === '"' || c === "'" || c === '`' || (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*'))) {
      if (OPEN.includes(c)) i = matchBracket(src, i);
      else if (c === '/') i = src[i + 1] === '/' ? src.indexOf('\n', i) : src.indexOf('*/', i + 2) + 1;
      else for (i++; i < close && src[i] !== c; i++) if (src[i] === '\\') i++;
      if (i < 0) throw new PatternSourceError('unbalanced brackets');
    } else if (c === ',') {
      args.push({ start, end: i });
      start = i + 1;
    }
  }
  if (src.slice(start, close).trim()) args.push({ start, end: close });
  return args;
}

export interface StackInfo {
  open: number;
  close: number;
  tracks: { start: number; end: number; code: string }[];
}

/** The `stack(...)` of the default export, if any. */
export function findStack(src: string): StackInfo | undefined {
  const def = src.search(/export\s+default\b/);
  if (def < 0) return undefined;
  const m = /\bstack\s*\(/.exec(src.slice(def));
  if (!m) return undefined;
  const open = def + m.index + m[0].length - 1;
  const close = matchBracket(src, open);
  if (close < 0) throw new PatternSourceError('unbalanced stack(...)');
  const tracks = splitArgs(src, open, close).map(({ start, end }) => {
    const raw = src.slice(start, end);
    // Skip leading whitespace and comments (e.g. "// kick" after the previous comma).
    const lead = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/.exec(raw)?.[0].length ?? 0;
    const code = raw.slice(lead).replace(/(?:\s|\/\/[^\n]*$|\/\*[\s\S]*?\*\/)*$/, '');
    return { start: start + lead, end: start + lead + code.length, code };
  });
  return { open, close, tracks };
}

function rebuildStack(src: string, info: StackInfo, codes: string[]): string {
  const lineStart = src.lastIndexOf('\n', info.open) + 1;
  const indent = /^\s*/.exec(src.slice(lineStart))?.[0] ?? '';
  const inner = codes.length ? `\n${codes.map((c) => `${indent}  ${c}`).join(',\n')},\n${indent}` : '';
  return src.slice(0, info.open + 1) + inner + src.slice(info.close);
}

function requireStack(src: string): StackInfo {
  const info = findStack(src);
  if (!info) throw new PatternSourceError('no stack(...) in the default export');
  return info;
}

export function replaceTrack(src: string, index: number, code: string): string {
  const t = requireStack(src).tracks[index];
  if (!t) throw new PatternSourceError(`no track ${index}`);
  return src.slice(0, t.start) + code + src.slice(t.end);
}

export function addTrack(src: string, code: string): string {
  const info = requireStack(src);
  return rebuildStack(src, info, [...info.tracks.map((t) => t.code), code]);
}

export function removeTrack(src: string, index: number): string {
  const info = requireStack(src);
  return rebuildStack(src, info, info.tracks.filter((_, i) => i !== index).map((t) => t.code));
}

export function moveTrack(src: string, from: number, to: number): string {
  const info = requireStack(src);
  const codes = info.tracks.map((t) => t.code);
  const [item] = codes.splice(from, 1);
  if (item === undefined) return src;
  codes.splice(Math.max(0, Math.min(codes.length, to)), 0, item);
  return rebuildStack(src, info, codes);
}

/** `{ ... }` argument of `definePattern(...)`, converting a bare export first. */
function definePatternArg(src: string): { src: string; open: number; close: number } {
  let m = /definePattern\s*\(\s*\{/.exec(src);
  if (!m) {
    const d = /export\s+default\s+/.exec(src);
    if (!d) throw new PatternSourceError('no default export');
    const exprStart = d.index + d[0].length;
    const open = src.indexOf('(', exprStart);
    const close = open < 0 ? -1 : matchBracket(src, open);
    if (close < 0) throw new PatternSourceError('cannot find the exported pattern');
    let end = close + 1;
    while (src[end] === '.' || /[\w$]/.test(src[end] ?? '')) {
      // chained calls like stack(...).slow(2)
      const paren = src.indexOf('(', end);
      end = matchBracket(src, paren) + 1;
    }
    const expr = src.slice(exprStart, end);
    src = ensureImports(
      `${src.slice(0, exprStart)}definePattern({\n  pattern: ${expr},\n})${src.slice(end)}`,
      ['definePattern'],
    );
    m = /definePattern\s*\(\s*\{/.exec(src);
    if (!m) throw new PatternSourceError('conversion failed');
  }
  const open = m.index + m[0].length - 1;
  return { src, open, close: matchBracket(src, open) };
}

/** Sets (or with `undefined` removes) a property of the definePattern argument. */
export function setPatternProperty(source: string, key: string, valueCode: string | undefined): string {
  const { src, open, close } = definePatternArg(source);
  const args = splitArgs(src, open, close);
  const prop = args.find(({ start, end }) => new RegExp(`^\\s*${key}\\s*:`).test(src.slice(start, end)));
  if (prop) {
    if (valueCode === undefined) {
      const after = src[prop.end] === ',' ? prop.end + 1 : prop.end;
      return src.slice(0, prop.start) + src.slice(after);
    }
    const raw = src.slice(prop.start, prop.end);
    const lead = raw.length - raw.trimStart().length;
    return `${src.slice(0, prop.start)}${raw.slice(0, lead)}${key}: ${valueCode}${src.slice(prop.end)}`;
  }
  if (valueCode === undefined) return src;
  const last = args.at(-1);
  if (!last) return `${src.slice(0, open + 1)}\n  ${key}: ${valueCode},\n${src.slice(close)}`;
  const between = src.slice(last.end, close);
  const comma = between.indexOf(',');
  if (comma >= 0) {
    const pos = last.end + comma + 1;
    return `${src.slice(0, pos)}\n  ${key}: ${valueCode},${src.slice(pos)}`;
  }
  return `${src.slice(0, last.end)},\n  ${key}: ${valueCode}${src.slice(last.end)}`;
}

export function setPatternNumber(src: string, key: 'tempo' | 'swing' | 'humanize', value: number | undefined): string {
  return setPatternProperty(src, key, value === undefined ? undefined : literal(value));
}

export function setPatternMixer(src: string, mixer: MixerConfig | undefined): string {
  if (!mixer) return setPatternProperty(src, 'mixer', undefined);
  const imports = new Set<string>();
  const code = mixerLiteral(mixer, imports);
  return ensureImports(setPatternProperty(src, 'mixer', code), imports);
}

/** Source of a new pattern file. */
export function newPatternSource(tracks: string[], tempo = 120): string {
  const names = tracks.some((t) => /\bnote\s*\(/.test(t)) ? 'stack, s, note' : 'stack, s';
  return `import { ${names} } from '@strudel/core';
import { definePattern } from '@amigo/trommel';

export default definePattern({
  pattern: stack(
${tracks.map((t) => `    ${t},`).join('\n')}
  ),
  tempo: ${tempo},
});
`;
}
