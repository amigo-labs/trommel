/**
 * Writes voice definitions back into TypeScript source. The UI edits the
 * argument of `export const <id> = defineVoice(...)` in place; the rest of
 * the file (imports, comments, other exports) is preserved.
 */

import type {
  EnvelopeSlot,
  FilterConfig,
  FxSlot,
  LfoSlot,
  MixerConfig,
  MixerFxConfig,
  ModulationSlot,
  SampleSource,
  VoiceDefinition,
} from '../types/voice.js';

const RUNTIME = '@amigo/trommel';

// ------------------------------------------------------- literal printer

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

function str(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;
}

function num(n: number): string {
  return Object.is(n, -0) ? '0' : String(n);
}

/** Prints plain data as a TS literal (single quotes, unquoted keys). */
export function literal(value: unknown, indent = ''): string {
  if (typeof value === 'string') return str(value);
  if (typeof value === 'number') return num(value);
  if (typeof value === 'boolean') return String(value);
  if (value === null || value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    const items = value.map((v) => literal(v, indent));
    const flat = `[${items.join(', ')}]`;
    return flat.length <= 80 && !flat.includes('\n') ? flat : `[\n${items.map((i) => `${indent}  ${i}`).join(',\n')},\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return '{}';
  const parts = entries.map(([k, v]) => `${IDENT_RE.test(k) ? k : str(k)}: ${literal(v, `${indent}  `)}`);
  const flat = `{ ${parts.join(', ')} }`;
  return flat.length <= 80 && !flat.includes('\n') ? flat : `{\n${parts.map((p) => `${indent}  ${p}`).join(',\n')},\n${indent}}`;
}

// ----------------------------------------------------------- builders

/** Drops keys whose value equals the builder default. */
function withoutDefaults<T extends object>(value: T, defaults: Partial<T>, drop: (keyof T)[] = []): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(value) as [keyof T, T[keyof T]][]) {
    if (drop.includes(k)) continue;
    if (k in defaults && defaults[k] === v) continue;
    out[k] = v;
  }
  return out;
}

function call(name: string, args: object, indent: string, imports: Set<string>): string {
  imports.add(name);
  const body = literal(args, indent);
  return body === '{}' ? `${name}()` : `${name}(${body})`;
}

function sourceCall(s: SampleSource, indent: string, imports: Set<string>): string {
  const args = withoutDefaults(s, { rootNote: 'C4', loop: false, startOffset: 0, reverse: false, detune: 0 }, ['kind']);
  return call('sample', args, indent, imports);
}

function modulationCall(m: ModulationSlot, indent: string, imports: Set<string>): string {
  if (m.kind === 'envelope') {
    return call('envelope', withoutDefaults<EnvelopeSlot>(m, { amount: 1, curve: 'exp' }, ['kind']), indent, imports);
  }
  return call('lfo', withoutDefaults<LfoSlot>(m, { phase: 0, sync: 'free' }, ['kind']), indent, imports);
}

function filterCall(f: FilterConfig, indent: string, imports: Set<string>): string {
  return call('filter', withoutDefaults(f, { cutoff: 20000, resonance: 0, drive: 0 }), indent, imports);
}

const FX_DEFAULTS: Record<string, Record<string, unknown>> = {
  distortion: { type: 'soft', mix: 1 },
  delay: { pingPong: false },
  reverb: { type: 'plate', size: 0.5, decay: 1.5, mix: 0.3 },
  chorus: {},
  bitcrusher: { mix: 1 },
  eq3: { lowFreq: 250, highFreq: 4000 },
  compressor: { threshold: -18, ratio: 4, attack: 0.01, release: 0.1, makeup: 0 },
  limiter: { ceiling: -0.3, release: 0.05 },
};

/** Builder call for a voice or mixer FX (`reverb({ mix: 1 })`). */
export function fxCall(slot: FxSlot | MixerFxConfig, indent: string, imports: Set<string>): string {
  const { bypass, ...fx } = slot as FxSlot;
  const builder = call(fx.kind, withoutDefaults(fx as Record<string, unknown>, FX_DEFAULTS[fx.kind] ?? {}, ['kind']), indent, imports);
  return bypass ? `{ ...${builder}, bypass: true }` : builder;
}

function list(items: string[], indent: string): string {
  const flat = `[${items.join(', ')}]`;
  if (flat.length <= 80) return flat;
  return `[\n${items.map((i) => `${indent}  ${i}`).join(',\n')},\n${indent}]`;
}

export interface GeneratedArgument {
  code: string;
  /** Builder names that must be imported from `@amigo/trommel`. */
  imports: Set<string>;
}

/** Source of the `defineVoice` argument (an object literal). */
export function voiceArgument(def: VoiceDefinition): GeneratedArgument {
  const imports = new Set<string>(['defineVoice']);
  const i1 = '  ';
  const i2 = '    ';
  const lines: string[] = [`${i1}source: ${sourceCall(def.source, i1, imports)}`];
  if (def.modulation?.length) {
    lines.push(`${i1}modulation: ${list(def.modulation.map((m) => modulationCall(m, i2, imports)), i1)}`);
  }
  if (def.filter) lines.push(`${i1}filter: ${filterCall(def.filter, i1, imports)}`);
  if (def.fx?.length) lines.push(`${i1}fx: ${list(def.fx.map((f) => fxCall(f, i2, imports)), i1)}`);
  if (def.externalParams?.length) lines.push(`${i1}externalParams: ${literal(def.externalParams, i1)}`);
  if (def.paramBindings && Object.keys(def.paramBindings).length) {
    lines.push(`${i1}paramBindings: ${literal(def.paramBindings, i1)}`);
  }
  const poly = def.polyphony;
  if (poly && poly !== 'mono') {
    lines.push(`${i1}polyphony: ${literal(poly.stealing === 'oldest' ? { poly: poly.poly } : poly, i1)}`);
  }
  return { code: `{\n${lines.join(',\n')},\n}`, imports };
}

/** A complete new voice file. */
export function voiceFile(id: string, def: VoiceDefinition): string {
  const { code, imports } = voiceArgument(def);
  return `import { ${[...imports].sort().join(', ')} } from '${RUNTIME}';\n\nexport const ${id} = defineVoice(${code});\n`;
}

// ------------------------------------------------------------ rewriting

/** Index of the `)` matching the `(` before `start`, skipping strings and comments. */
function matchingParen(src: string, start: number): number {
  let depth = 1;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return -1;
    } else if (c === '/' && next === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i <= 0) return -1;
    } else if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return c === ')' ? i : -1;
    }
  }
  return -1;
}

export class VoiceRewriteError extends Error {}

/** Merges builder names into the `@amigo/trommel` import (or adds one). */
export function ensureImports(src: string, names: Iterable<string>): string {
  const re = /import\s*\{([^}]*)\}\s*from\s*(['"])@amigo\/trommel\2\s*;?/;
  const m = re.exec(src);
  if (!m) {
    const line = `import { ${[...names].sort().join(', ')} } from '${RUNTIME}';\n`;
    return line + (src.startsWith('\n') ? '' : '\n') + src;
  }
  const existing = (m[1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  // Local binding names (`sample as s` binds `s`, not `sample`).
  const locals = new Set(existing.map((e) => e.split(/\s+as\s+/).at(-1)?.trim()));
  const merged = [...existing, ...[...names].filter((n) => !locals.has(n))].sort((a, b) => a.localeCompare(b));
  const replacement = `import { ${merged.join(', ')} } from '${RUNTIME}';`;
  return src.slice(0, m.index) + replacement + src.slice(m.index + m[0].length);
}

/**
 * Replaces the argument of `export const <id> = defineVoice(...)` with the
 * given definition and updates the runtime import.
 */
export function updateVoiceSource(src: string, id: string, def: VoiceDefinition): string {
  const re = new RegExp(`export\\s+const\\s+${id}\\b[^=]*=\\s*defineVoice\\s*(?:<[^>]*>)?\\s*\\(`);
  const m = re.exec(src);
  if (!m) {
    throw new VoiceRewriteError(`"export const ${id} = defineVoice(…)" not found — edit this file by hand`);
  }
  const open = m.index + m[0].length;
  const close = matchingParen(src, open);
  if (close < 0) throw new VoiceRewriteError(`unbalanced defineVoice(…) call for "${id}"`);
  const { code, imports } = voiceArgument(def);
  return ensureImports(src.slice(0, open) + code + src.slice(close), imports);
}

/** TS literal of a mixer config, FX as builder calls. */
export function mixerLiteral(mixer: MixerConfig, imports: Set<string>, indent = '  '): string {
  const fxList = (fx: MixerFxConfig[] | undefined, ind: string) =>
    fx === undefined ? undefined : `[${fx.map((f) => fxCall(f, ind, imports)).join(', ')}]`;
  const block = (entries: [string, string | undefined][], ind: string) => {
    const parts = entries.filter(([, v]) => v !== undefined).map(([k, v]) => `${IDENT_RE.test(k) ? k : str(k)}: ${v}`);
    if (parts.length === 0) return '{}';
    const flat = `{ ${parts.join(', ')} }`;
    return flat.length <= 80 ? flat : `{\n${parts.map((p) => `${ind}  ${p}`).join(',\n')},\n${ind}}`;
  };
  const opt = (v: unknown) => (v === undefined ? undefined : literal(v));
  const i2 = `${indent}  `;
  const i3 = `${i2}  `;
  const tracks = mixer.tracks
    ? block(
        Object.entries(mixer.tracks).map(([id, t]) => [
          id,
          block(
            [
              ['gain', opt(t.gain)],
              ['pan', opt(t.pan)],
              ['mute', opt(t.mute)],
              ['solo', opt(t.solo)],
              ['fx', fxList(t.fx, i3)],
              ['sends', opt(t.sends)],
            ],
            i3,
          ),
        ]),
        i2,
      )
    : undefined;
  const bus = (b: { gain?: number; fx?: MixerFxConfig[] }, ind: string) =>
    block(
      [
        ['gain', opt(b.gain)],
        ['fx', fxList(b.fx, ind)],
      ],
      ind,
    );
  const busses = mixer.busses
    ? block(Object.entries(mixer.busses).map(([id, b]) => [id, bus(b, i3)]), i2)
    : undefined;
  return block(
    [
      ['tracks', tracks],
      ['busses', busses],
      ['master', mixer.master ? bus(mixer.master, i2) : undefined],
    ],
    indent,
  );
}
