import type { ProjectFs } from './fs.js';
import { dirname, join } from './paths.js';
import type { Transpile } from './transpile.js';

/** Bare module specifiers provided by the host (e.g. `@amigo/trommel`). */
export type HostModules = Record<string, Record<string, unknown>>;

const HOST_GLOBAL = '__trommel_host_modules__';

const IMPORT_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\2/g;

function toDataUrl(code: string): string {
  const bytes = new TextEncoder().encode(code);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `data:text/javascript;base64,${btoa(binary)}`;
}

/**
 * Evaluates TypeScript modules of a project in the current JS realm.
 * Each module is transpiled with SWC, its imports are rewritten to data:
 * URLs of their dependencies (or to shims of host modules) and then
 * imported. Cyclic imports between project files are not supported.
 */
export class ModuleLoader {
  readonly #urls = new Map<string, Promise<string>>();
  readonly #hostUrls = new Map<string, string>();

  constructor(
    private readonly fs: ProjectFs,
    private readonly transpile: Transpile,
    private readonly host: HostModules,
  ) {
    const g = globalThis as Record<string, unknown>;
    g[HOST_GLOBAL] = { ...(g[HOST_GLOBAL] as HostModules | undefined), ...host };
  }

  #hostShim(specifier: string): string {
    let url = this.#hostUrls.get(specifier);
    if (!url) {
      const mod = this.host[specifier];
      if (!mod) throw new Error(`unknown module "${specifier}"`);
      const names = Object.keys(mod).filter((n) => /^[A-Za-z_$][\w$]*$/.test(n));
      const code =
        `const m = globalThis.${HOST_GLOBAL}[${JSON.stringify(specifier)}];\n` +
        names.map((n) => `export const ${n} = m.${n};`).join('\n');
      url = toDataUrl(code);
      this.#hostUrls.set(specifier, url);
    }
    return url;
  }

  async #resolve(fromFile: string, specifier: string): Promise<string> {
    const base = join(dirname(fromFile), specifier);
    const stem = base.replace(/\.(js|mjs|ts)$/, '');
    for (const candidate of [base, `${stem}.ts`, `${stem}/index.ts`]) {
      if (candidate.endsWith('.ts') && (await this.fs.exists(candidate))) {
        try {
          await this.fs.readText(candidate);
          return candidate;
        } catch {
          // directory with that name — keep looking
        }
      }
    }
    throw new Error(`${fromFile}: cannot resolve "${specifier}"`);
  }

  /** data: URL of the evaluated module at `path`. */
  moduleUrl(path: string, chain: readonly string[] = []): Promise<string> {
    if (chain.includes(path)) {
      return Promise.reject(new Error(`import cycle: ${[...chain, path].join(' → ')}`));
    }
    let url = this.#urls.get(path);
    if (!url) {
      url = this.#build(path, [...chain, path]);
      this.#urls.set(path, url);
      // Failed builds are retried on the next load.
      url.catch(() => this.#urls.delete(path));
    }
    return url;
  }

  async #build(path: string, chain: readonly string[]): Promise<string> {
    const js = await this.transpile(await this.fs.readText(path), path);
    const specifiers = new Set<string>();
    for (const m of js.matchAll(IMPORT_RE)) if (m[3]) specifiers.add(m[3]);
    const replacements = new Map<string, string>();
    for (const spec of specifiers) {
      if (spec.startsWith('.')) {
        replacements.set(spec, await this.moduleUrl(await this.#resolve(path, spec), chain));
      } else {
        replacements.set(spec, this.#hostShim(spec));
      }
    }
    const rewritten = js.replace(IMPORT_RE, (all, kw: string, q: string, spec: string) =>
      replacements.has(spec) ? `${kw}${q}${replacements.get(spec)}${q}` : all,
    );
    return toDataUrl(`${rewritten}\n//# sourceURL=trommel:///${path}`);
  }

  /** Imports a project module and returns its namespace. */
  async import(path: string): Promise<Record<string, unknown>> {
    const url = await this.moduleUrl(path);
    return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
  }
}
