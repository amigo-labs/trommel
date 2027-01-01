import { join, normalize } from './paths.js';

export interface FsEntry {
  name: string;
  kind: 'file' | 'directory';
}

/**
 * File-system access to a `.trommel` project directory. Paths are
 * project-relative (`voices/drums/kick.ts`). Projects live on the real file
 * system — never in browser storage.
 */
export interface ProjectFs {
  readonly name: string;
  readonly writable: boolean;
  list(dir: string): Promise<FsEntry[]>;
  exists(path: string): Promise<boolean>;
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
}

/** Recursively lists files below `dir` (project-relative paths). */
export async function walkFiles(fs: ProjectFs, dir: string): Promise<string[]> {
  if (!(await fs.exists(dir))) return [];
  const out: string[] = [];
  for (const entry of await fs.list(dir)) {
    const path = join(dir, entry.name);
    if (entry.kind === 'directory') out.push(...(await walkFiles(fs, path)));
    else out.push(path);
  }
  return out.sort();
}

/** In-memory project (tests, read-only demo). */
export class MemoryProjectFs implements ProjectFs {
  readonly #files = new Map<string, Uint8Array>();

  constructor(
    readonly name: string,
    files: Record<string, string | Uint8Array> = {},
    readonly writable = true,
  ) {
    for (const [path, content] of Object.entries(files)) this.#set(path, content);
  }

  #set(path: string, content: string | Uint8Array): void {
    this.#files.set(normalize(path), typeof content === 'string' ? new TextEncoder().encode(content) : content);
  }

  async list(dir: string): Promise<FsEntry[]> {
    const prefix = normalize(dir);
    const entries = new Map<string, FsEntry['kind']>();
    for (const path of this.#files.keys()) {
      if (prefix && !path.startsWith(`${prefix}/`)) continue;
      const rest = prefix ? path.slice(prefix.length + 1) : path;
      const [head, ...tail] = rest.split('/');
      if (head) entries.set(head, tail.length ? 'directory' : 'file');
    }
    return [...entries].map(([name, kind]) => ({ name, kind })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async exists(path: string): Promise<boolean> {
    const p = normalize(path);
    if (this.#files.has(p)) return true;
    return [...this.#files.keys()].some((k) => k.startsWith(`${p}/`));
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const bytes = this.#files.get(normalize(path));
    if (!bytes) throw new Error(`file not found: ${path}`);
    return bytes;
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path));
  }

  async writeText(path: string, text: string): Promise<void> {
    this.#assertWritable();
    this.#set(path, text);
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    this.#assertWritable();
    this.#set(path, bytes);
  }

  #assertWritable(): void {
    if (!this.writable) throw new Error(`project "${this.name}" is read-only`);
  }
}

/** Loads a read-only project served over HTTP (`index.json` lists files). */
export async function fetchProject(baseUrl: string, writable = false): Promise<MemoryProjectFs> {
  const index = (await (await fetch(`${baseUrl}/index.json`)).json()) as { name: string; files: string[] };
  const files: Record<string, Uint8Array> = {};
  await Promise.all(
    index.files.map(async (path) => {
      const res = await fetch(`${baseUrl}/${path}`);
      files[path] = new Uint8Array(await res.arrayBuffer());
    }),
  );
  return new MemoryProjectFs(index.name, files, writable);
}

// ------------------------------------------------- File System Access API

type DirHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
};

/** Project directory opened via the File System Access API (Chromium). */
export class BrowserProjectFs implements ProjectFs {
  readonly writable = true;

  constructor(private readonly root: FileSystemDirectoryHandle) {}

  get name(): string {
    return this.root.name;
  }

  static isSupported(): boolean {
    return typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
  }

  static async pick(): Promise<BrowserProjectFs> {
    const picker = (globalThis as unknown as {
      showDirectoryPicker: (o: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    return new BrowserProjectFs(await picker({ mode: 'readwrite' }));
  }

  async #dir(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let dir = this.root;
    for (const part of normalize(path).split('/').filter(Boolean)) {
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return dir;
  }

  async #file(path: string, create = false): Promise<FileSystemFileHandle> {
    const p = normalize(path);
    const i = p.lastIndexOf('/');
    const dir = await this.#dir(i < 0 ? '' : p.slice(0, i), create);
    return dir.getFileHandle(p.slice(i + 1), { create });
  }

  async list(dir: string): Promise<FsEntry[]> {
    const handle = (await this.#dir(dir)) as DirHandle;
    const out: FsEntry[] = [];
    for await (const entry of handle.values()) out.push({ name: entry.name, kind: entry.kind });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.#file(path);
      return true;
    } catch {
      try {
        await this.#dir(path);
        return true;
      } catch {
        return false;
      }
    }
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const file = await (await this.#file(path)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  async readText(path: string): Promise<string> {
    return (await (await this.#file(path)).getFile()).text();
  }

  async writeText(path: string, text: string): Promise<void> {
    const writable = await (await this.#file(path, true)).createWritable();
    await writable.write(text);
    await writable.close();
  }

  async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    const writable = await (await this.#file(path, true)).createWritable();
    await writable.write(bytes as Uint8Array<ArrayBuffer>);
    await writable.close();
  }
}

// ------------------------------------------------------------------ Tauri

type Invoke = <T>(cmd: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<T>;

interface Opened {
  name: string;
  hasMarker: boolean;
}

/** Whether the editor runs inside the Tauri desktop shell. */
export function isTauri(): boolean {
  return typeof (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ === 'object';
}

/** Project folder opened via the desktop shell's native commands. */
export class TauriProjectFs implements ProjectFs {
  readonly writable = true;

  private constructor(
    readonly name: string,
    private readonly invoke: Invoke,
    /** Whether `project.trommel` exists. */
    public hasMarker = true,
  ) {}

  /** Creates `project.trommel` (only on the user's request). */
  async createMarker(): Promise<void> {
    await this.invoke<boolean>('project_create_marker');
    this.hasMarker = true;
  }

  /** Shows the native folder picker; `undefined` when cancelled. */
  static async pick(): Promise<TauriProjectFs | undefined> {
    const { invoke } = await import('@tauri-apps/api/core');
    const opened = await invoke<Opened | null>('open_project');
    return opened ? new TauriProjectFs(opened.name, invoke as Invoke, opened.hasMarker) : undefined;
  }

  /** The project the shell already opened (command line, menu, second start). */
  static async current(): Promise<TauriProjectFs | undefined> {
    const { invoke } = await import('@tauri-apps/api/core');
    const opened = await invoke<Opened | null>('project_current');
    return opened ? new TauriProjectFs(opened.name, invoke as Invoke, opened.hasMarker) : undefined;
  }

  /** Opens a folder from the recent list. */
  static async openRecent(path: string): Promise<TauriProjectFs> {
    const { invoke } = await import('@tauri-apps/api/core');
    const opened = await invoke<Opened>('open_recent', { path });
    return new TauriProjectFs(opened.name, invoke as Invoke, opened.hasMarker);
  }

  list(dir: string): Promise<FsEntry[]> {
    return this.invoke<FsEntry[]>('project_list', { dir: normalize(dir) });
  }

  exists(path: string): Promise<boolean> {
    return this.invoke<boolean>('project_exists', { path: normalize(path) });
  }

  async readBytes(path: string): Promise<Uint8Array> {
    return new Uint8Array(await this.invoke<ArrayBuffer>('project_read', { path: normalize(path) }));
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path));
  }

  writeText(path: string, text: string): Promise<void> {
    return this.writeBytes(path, new TextEncoder().encode(text));
  }

  writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    return this.invoke<void>('project_write', bytes, {
      // HTTP headers carry ASCII only; the shell decodes it.
      headers: { 'x-trommel-path': encodeURIComponent(normalize(path)) },
    });
  }
}
