/**
 * Live MCP control from the desktop shell (docs/specs/audio/mcp.md): the
 * Tauri process runs the agent tools on the project files and asks the
 * editor to save before and to reload after; the editor also plays and
 * selects on request. Browser builds have no live mode.
 */

import { app } from '../project/app-state.svelte.js';
import { patterns } from '../pattern/pattern-state.svelte.js';
import { isTauri } from '../project/fs.js';

export interface AgentStatus {
  enabled: boolean;
  listening: boolean;
  port: number;
  token: string;
  url: string;
  command: string;
  portChanged: boolean;
  sessions: number;
  undoSteps: number;
  error: string | null;
}

interface AgentRequest {
  id: number;
  action: string;
  args: { voice?: string; pattern?: string; files?: string[] } | null;
}

type Mode = 'voice' | 'pattern';
type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

class AgentBridge {
  status = $state.raw<AgentStatus | null>(null);
  #invoke: Invoke | undefined;
  #setMode: ((mode: Mode) => Promise<void>) | undefined;

  get available(): boolean {
    return isTauri();
  }

  async init(setMode: (mode: Mode) => Promise<void>): Promise<void> {
    if (!isTauri() || this.#invoke) return;
    this.#setMode = setMode;
    const { invoke } = await import('@tauri-apps/api/core');
    const { listen } = await import('@tauri-apps/api/event');
    this.#invoke = invoke as Invoke;
    await listen<AgentStatus>('trommel://agent-status', (e) => (this.status = e.payload));
    await listen<AgentRequest>('trommel://agent-request', (e) => void this.#answer(e.payload));
    this.status = await invoke<AgentStatus>('agent_status');
  }

  async #answer(req: AgentRequest): Promise<void> {
    try {
      const value = await this.#handle(req.action, req.args ?? {});
      await this.#invoke?.('agent_reply', { id: req.id, ok: true, value: value ?? null, error: null });
    } catch (err) {
      await this.#invoke?.('agent_reply', { id: req.id, ok: false, value: null, error: String(err) });
    }
  }

  #patternFile(name: string): string {
    const file = `patterns/${name}.ts`;
    if (!patterns.files.includes(file)) throw new Error(`no pattern \`${name}\``);
    return file;
  }

  #voice(id: string): string {
    if (!app.voices.some((v) => v.id === id)) throw new Error(`no voice \`${id}\``);
    return id;
  }

  async #handle(action: string, args: NonNullable<AgentRequest['args']>): Promise<unknown> {
    switch (action) {
      case 'flush':
        await app.flushSave();
        await patterns.flush();
        return null;
      case 'reload': {
        await app.reload();
        const files = args.files ?? [];
        if (files.some((f) => f.startsWith('patterns/')) || files.some((f) => f.startsWith('voices/'))) {
          await patterns.scan();
          if (patterns.selected) await patterns.select(patterns.selected);
        }
        return null;
      }
      case 'transport_play':
      case 'editor_select': {
        const play = action === 'transport_play';
        if (args.voice) {
          const id = this.#voice(args.voice);
          await this.#setMode?.('voice');
          await app.select(id);
          if (play) await app.trigger();
          return { voice: id, playing: play };
        }
        if (args.pattern) {
          await patterns.scan();
          const file = this.#patternFile(args.pattern);
          await this.#setMode?.('pattern');
          await patterns.select(file);
          if (play) await patterns.play();
          return { pattern: args.pattern, playing: play };
        }
        throw new Error('give `voice` or `pattern`');
      }
      case 'transport_stop':
        patterns.stop();
        app.stopLoop();
        (await app.engine()).stopAll();
        return { stopped: true };
      default:
        throw new Error(`unknown editor action \`${action}\``);
    }
  }

  /** A modal dialog makes agent calls fail fast (`null` when it closed). */
  busy(reason: string | null): void {
    void this.#invoke?.('agent_set_busy', { reason });
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.status = (await this.#invoke?.<AgentStatus>('agent_set_enabled', { enabled })) ?? this.status;
  }

  async regenerateToken(): Promise<void> {
    this.status = (await this.#invoke?.<AgentStatus>('agent_regenerate_token')) ?? this.status;
  }

  async disconnect(): Promise<void> {
    await this.#invoke?.('agent_disconnect');
  }

  /** Undoes the last agent change and reloads the editor. */
  async undo(): Promise<void> {
    const tool = await this.#invoke?.<string | null>('agent_undo');
    if (!tool) return;
    await this.#handle('reload', { files: ['voices/', 'patterns/'] });
    app.status = `Agent-Änderung rückgängig gemacht (${tool})`;
  }
}

export const agent = new AgentBridge();
