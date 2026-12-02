import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const desktop = vi.hoisted(() => ({ value: false }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock('./externalLinks', () => ({ isDesktop: () => desktop.value }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { restartOrRecheck } = await import('./studioRestart');

const reload = vi.fn();

beforeEach(() => {
  desktop.value = false;
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
  reload.mockReset();
  invoke.mockReset();
});

describe('restartOrRecheck in a browser', () => {
  it('reloads the page once the service answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'ok' })));
    await restartOrRecheck();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('says so when the service answers with a refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    await expect(restartOrRecheck()).rejects.toThrow('503');
    expect(reload).not.toHaveBeenCalled();
  });

  it('says so when the service is up but not well', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'starting' })));
    await expect(restartOrRecheck()).rejects.toThrow('starting');
    expect(reload).not.toHaveBeenCalled();
  });

  it('passes a lost connection on to the caller', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(restartOrRecheck()).rejects.toThrow('Failed to fetch');
  });
});

describe('restartOrRecheck in the desktop app', () => {
  it('restarts the service and reloads', async () => {
    desktop.value = true;
    invoke.mockResolvedValue(undefined);
    await restartOrRecheck();
    expect(invoke).toHaveBeenCalledWith('restart_offline_studio');
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not reload when the restart fails', async () => {
    desktop.value = true;
    invoke.mockRejectedValue(new Error('no process'));
    await expect(restartOrRecheck()).rejects.toThrow('no process');
    expect(reload).not.toHaveBeenCalled();
  });
});
