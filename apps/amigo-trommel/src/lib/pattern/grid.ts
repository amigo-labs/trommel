/**
 * Grid view of a single Strudel track. The grid is *derived* from the
 * track's code and turned back into code; it is never stored separately.
 *
 * Grid-compatible track code (one voice per track):
 *   s("<mini>")                       e.g. s("bd ~ [bd bd] ~"), s("hh?*8")
 *   s("<mini>").gain(<n | "mini">)    per-step velocity
 * Mini subset: one sound name, `~`, `[…]` groups, `*n`, `!n`, `?` / `?p`.
 */

export const RESOLUTIONS = [8, 16, 32, 64] as const;

export interface Step {
  on: boolean;
  /** 0..1 */
  velocity: number;
  /** Probability 0..1 (1 = always). */
  probability: number;
}

export interface GridTrack {
  sound: string;
  steps: Step[];
}

export const emptyStep = (): Step => ({ on: false, velocity: 1, probability: 1 });

// ------------------------------------------------------------ parsing

type Node =
  | { kind: 'atom'; name: string; probability: number }
  | { kind: 'rest' }
  | { kind: 'seq'; items: Node[] };

interface Term {
  node: Node;
  /** `*n` subdivision. */
  fast: number;
  /** `!n` replication (slots). */
  replicate: number;
}

class MiniParser {
  i = 0;
  constructor(private readonly src: string) {}

  fail(msg: string): never {
    throw new GridError(`${msg} at ${this.i} in "${this.src}"`);
  }

  ws(): void {
    while (this.i < this.src.length && /\s/.test(this.src[this.i] ?? '')) this.i++;
  }

  int(): number {
    const m = /^\d+/.exec(this.src.slice(this.i));
    if (!m) this.fail('expected a number');
    this.i += m[0].length;
    return Number(m[0]);
  }

  seq(end: string | null): Node {
    const items: Node[] = [];
    for (;;) {
      this.ws();
      const c = this.src[this.i];
      if (c === undefined) {
        if (end) this.fail(`missing "${end}"`);
        break;
      }
      if (c === end) {
        this.i++;
        break;
      }
      const term = this.term();
      for (let r = 0; r < term.replicate; r++) {
        items.push(term.fast === 1 ? term.node : { kind: 'seq', items: Array(term.fast).fill(term.node) as Node[] });
      }
    }
    if (items.length === 0) this.fail('empty sequence');
    return { kind: 'seq', items };
  }

  term(): Term {
    let node: Node;
    const c = this.src[this.i];
    if (c === '[') {
      this.i++;
      node = this.seq(']');
    } else if (c === '~' || c === '-') {
      this.i++;
      node = { kind: 'rest' };
    } else {
      const m = /^[A-Za-z_][\w.#-]*/.exec(this.src.slice(this.i));
      if (!m) this.fail(`unsupported mini-notation "${c}"`);
      this.i += m[0].length;
      node = { kind: 'atom', name: m[0], probability: 1 };
    }
    let fast = 1;
    let replicate = 1;
    for (;;) {
      const mod = this.src[this.i];
      if (mod === '*') {
        this.i++;
        fast *= this.int();
      } else if (mod === '!') {
        this.i++;
        replicate = /\d/.test(this.src[this.i] ?? '') ? this.int() : replicate + 1;
      } else if (mod === '?') {
        this.i++;
        const m = /^(0?\.\d+|1(\.0+)?|0)/.exec(this.src.slice(this.i));
        const p = m ? Number(m[0]) : 0.5;
        if (m) this.i += m[0].length;
        node = withProbability(node, 1 - p);
      } else break;
    }
    if (fast < 1 || replicate < 1) this.fail('invalid modifier');
    return { node, fast, replicate };
  }
}

/** `bd?0.3` drops with probability 0.3, i.e. plays with 0.7. */
function withProbability(node: Node, keep: number): Node {
  if (node.kind === 'atom') return { ...node, probability: node.probability * keep };
  if (node.kind === 'seq') return { kind: 'seq', items: node.items.map((n) => withProbability(n, keep)) };
  return node;
}

export class GridError extends Error {}

/** Onsets of a mini string: [position 0..1, name, probability]. */
function onsets(mini: string): { pos: number; name: string; probability: number }[] {
  const parser = new MiniParser(mini);
  const root = parser.seq(null);
  const out: { pos: number; name: string; probability: number }[] = [];
  const walk = (node: Node, start: number, len: number) => {
    if (node.kind === 'atom') out.push({ pos: start, name: node.name, probability: node.probability });
    else if (node.kind === 'seq') {
      const each = len / node.items.length;
      node.items.forEach((n, k) => walk(n, start + k * each, each));
    }
  };
  walk(root, 0, 1);
  return out;
}

/** Parses numbers or a mini string of numbers (`"1 0.5 ~ 1"`) into per-slot values. */
function gainValues(gain: string | number | undefined): ((pos: number) => number) | undefined {
  if (gain === undefined) return undefined;
  if (typeof gain === 'number') return () => gain;
  const tokens = gain.trim().split(/\s+/);
  if (!tokens.every((t) => t === '~' || /^\d*\.?\d+$/.test(t))) {
    throw new GridError(`unsupported gain pattern "${gain}"`);
  }
  return (pos) => {
    const t = tokens[Math.min(tokens.length - 1, Math.floor(pos * tokens.length + 1e-9))];
    return t === undefined || t === '~' ? 1 : Number(t);
  };
}

/** Grid of a mini string at the smallest supported resolution ≥ `min`. */
export function miniToGrid(mini: string, gain?: string | number, min = 16): GridTrack {
  const hits = onsets(mini);
  const names = new Set(hits.map((h) => h.name));
  if (names.size > 1) throw new GridError(`a grid track plays one voice, found ${[...names].join(', ')}`);
  const sound = [...names][0];
  if (!sound) throw new GridError('track has no sound');
  const g = gainValues(gain);
  for (const n of RESOLUTIONS) {
    if (n < min) continue;
    if (!hits.every((h) => Math.abs(h.pos * n - Math.round(h.pos * n)) < 1e-9)) continue;
    const steps = Array.from({ length: n }, emptyStep);
    for (const h of hits) {
      const step = steps[Math.round(h.pos * n)];
      if (!step) continue;
      step.on = true;
      step.probability = round(h.probability);
      step.velocity = g ? round(g(h.pos)) : 1;
    }
    return { sound, steps };
  }
  throw new GridError('onsets do not fit a 64-step grid');
}

// ---------------------------------------------------------- generating

const round = (n: number) => Math.round(n * 1000) / 1000;

function token(sound: string, step: Step): string {
  if (!step.on) return '~';
  if (step.probability >= 1) return sound;
  const drop = round(1 - step.probability);
  return drop === 0.5 ? `${sound}?` : `${sound}?${drop}`;
}

function sameStep(a: Step, b: Step): boolean {
  return a.on === b.on && (!a.on || (a.velocity === b.velocity && a.probability === b.probability));
}

/** Reduces a step list to the coarsest equivalent resolution. */
function reduce(steps: Step[]): Step[] {
  let cur = steps;
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of [2, 3, 5, 7]) {
      if (cur.length % f !== 0 || cur.length === f) continue;
      if (cur.every((s, i) => i % f === 0 || !s.on)) {
        cur = cur.filter((_, i) => i % f === 0);
        changed = true;
        break;
      }
    }
  }
  return cur;
}

/** Smallest period p (dividing the length) the steps repeat with. */
function period(steps: Step[]): number {
  for (let p = 1; p < steps.length; p++) {
    if (steps.length % p === 0 && steps.every((s, i) => sameStep(s, steps[i % p] as Step))) return p;
  }
  return steps.length;
}

/** Strudel code of a grid track, preferring compact notation (`bd*4`). */
export function gridToCode(track: GridTrack): string {
  const on = track.steps.filter((s) => s.on);
  if (on.length === 0) return `s("~")`;
  const steps = reduce(track.steps);
  const p = period(steps);
  const base = steps.slice(0, p);
  const reps = steps.length / p;
  let mini: string;
  if (p === 1) mini = reps > 1 ? `${token(track.sound, base[0] as Step)}*${reps}` : token(track.sound, base[0] as Step);
  else mini = steps.map((s) => token(track.sound, s)).join(' ');
  const velocities = new Set(on.map((s) => s.velocity));
  let code = `s("${mini}")`;
  if (velocities.size === 1) {
    const v = [...velocities][0] as number;
    if (v !== 1) code += `.gain(${v})`;
  } else {
    code += `.gain("${steps.map((s) => (s.on ? String(s.velocity) : '1')).join(' ')}")`;
  }
  return code;
}

// ------------------------------------------------------ track code

const TRACK_RE = /^\s*s\(\s*(["'])([^"'`]*)\1\s*\)(?:\s*\.gain\(\s*(?:(["'])([^"'`]*)\3|(\d*\.?\d+))\s*\))?\s*$/;

/** Grid of a track's code, or `undefined` when the code is not grid-compatible. */
export function codeToGrid(code: string, min = 16): GridTrack | undefined {
  const m = TRACK_RE.exec(code);
  if (!m) return undefined;
  try {
    const gain = m[4] ?? (m[5] !== undefined ? Number(m[5]) : undefined);
    return miniToGrid(m[2] ?? '', gain, min);
  } catch {
    return undefined;
  }
}

/** Changes the resolution of a grid (dropping steps that do not fit). */
export function resample(track: GridTrack, n: number): GridTrack {
  const steps = Array.from({ length: n }, emptyStep);
  track.steps.forEach((s, i) => {
    const pos = (i / track.steps.length) * n;
    if (s.on && Number.isInteger(pos)) steps[pos] = { ...s };
  });
  return { sound: track.sound, steps };
}
