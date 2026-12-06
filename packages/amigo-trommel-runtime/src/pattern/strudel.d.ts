// Type declarations for the Strudel API (Strudel ships no typings).
// Covers the functions commonly used in Trommel patterns; shipped with
// @amigo/trommel so pattern files type-check in strict mode.

declare module '@strudel/core' {
  export interface Fraction {
    valueOf(): number;
  }
  export interface TimeSpan {
    begin: Fraction;
    end: Fraction;
  }
  export interface Hap<T = unknown> {
    whole?: TimeSpan;
    part: TimeSpan;
    value: T;
    hasOnset(): boolean;
  }

  /** A pattern argument: a value, a mini-notation string or a pattern. */
  export type PatternLike<T = unknown> = T | string | Pattern<T>;
  type Transform = (p: Pattern) => Pattern;

  export class Pattern<T = unknown> {
    queryArc(begin: number, end: number): Hap<T>[];
    // controls
    s(v: PatternLike<string>): Pattern;
    sound(v: PatternLike<string>): Pattern;
    note(v: PatternLike<string | number>): Pattern;
    n(v: PatternLike<number>): Pattern;
    gain(v: PatternLike<number>): Pattern;
    velocity(v: PatternLike<number>): Pattern;
    pan(v: PatternLike<number>): Pattern;
    set(v: Record<string, unknown>): Pattern;
    // time
    slow(f: PatternLike<number>): Pattern;
    fast(f: PatternLike<number>): Pattern;
    early(t: PatternLike<number>): Pattern;
    late(t: PatternLike<number>): Pattern;
    rev(): Pattern;
    ply(n: PatternLike<number>): Pattern;
    segment(n: PatternLike<number>): Pattern;
    euclid(pulses: number, steps: number, rotation?: number): Pattern;
    struct(p: PatternLike<boolean>): Pattern;
    mask(p: PatternLike<boolean>): Pattern;
    // conditional / generative
    every(n: number, f: Transform): Pattern;
    firstOf(n: number, f: Transform): Pattern;
    lastOf(n: number, f: Transform): Pattern;
    sometimes(f: Transform): Pattern;
    sometimesBy(p: number, f: Transform): Pattern;
    often(f: Transform): Pattern;
    rarely(f: Transform): Pattern;
    almostNever(f: Transform): Pattern;
    almostAlways(f: Transform): Pattern;
    degrade(): Pattern;
    degradeBy(p: number): Pattern;
    // layering
    off(t: PatternLike<number>, f: Transform): Pattern;
    superimpose(...fs: Transform[]): Pattern;
    layer(...fs: Transform[]): Pattern;
    jux(f: Transform): Pattern;
    // arithmetic
    add(v: PatternLike<number>): Pattern;
    sub(v: PatternLike<number>): Pattern;
    mul(v: PatternLike<number>): Pattern;
    range(min: number, max: number): Pattern;
  }

  export function stack(...patterns: PatternLike[]): Pattern;
  export function cat(...patterns: PatternLike[]): Pattern;
  export function seq(...patterns: PatternLike[]): Pattern;
  export function sequence(...patterns: PatternLike[]): Pattern;
  export function fastcat(...patterns: PatternLike[]): Pattern;
  export function slowcat(...patterns: PatternLike[]): Pattern;
  export function polymeter(...patterns: PatternLike[]): Pattern;
  export function choose(...values: unknown[]): Pattern;
  export function pure<T>(value: T): Pattern<T>;
  export const silence: Pattern;
  export function s(v: PatternLike<string>): Pattern;
  export function sound(v: PatternLike<string>): Pattern;
  export function note(v: PatternLike<string | number>): Pattern;
  export function n(v: PatternLike<number>): Pattern;
  export function gain(v: PatternLike<number>): Pattern;
  export function rev(p: PatternLike): Pattern;
  export const sine: Pattern<number>;
  export const saw: Pattern<number>;
  export const rand: Pattern<number>;
}

declare module '@strudel/mini' {
  export function miniAllStrings(): void;
  export function mini(source: string): import('@strudel/core').Pattern;
}
