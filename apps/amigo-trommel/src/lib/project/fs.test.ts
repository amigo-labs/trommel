import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TauriProjectFs } from './fs.js';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

describe('TauriProjectFs', () => {
  beforeEach(() => invoke.mockReset());

  it('sends file names as an ASCII header', async () => {
    invoke.mockResolvedValueOnce({ name: 'p', hasMarker: true });
    const fs = await TauriProjectFs.current();
    await fs?.writeBytes('samples/Trömmel 100%.wav', new Uint8Array([1]));
    const [cmd, , options] = invoke.mock.calls[1] ?? [];
    expect(cmd).toBe('project_write');
    const header: string = options.headers['x-trommel-path'];
    expect(header).toMatch(/^[\x21-\x7e]+$/);
    expect(decodeURIComponent(header)).toBe('samples/Trömmel 100%.wav');
  });
});
