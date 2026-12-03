import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineStarting } from './EngineStarting';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.mock('../services/studioQueries', () => ({ SELF_READ: { 'x-hub-skip': '1' } }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('engine start poll', () => {
  it('offers Diagnostics when the engine runtime cannot be installed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: true,
      json: async () => url === '/setup/status' ? { engine_runtime: { ready: false, error: 'installation failed' } } : {},
    })));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<EngineStarting />));

    const note = host.querySelector('[role="alert"]');
    expect(note?.textContent).toContain('engineStartFailed');
    expect([...note!.querySelectorAll('button')].some(button => button.textContent === 'Diagnostics')).toBe(true);
  });

  it('a page drawn again with a new onReady asks no sooner than the pause', async () => {
    vi.useFakeTimers();
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/health') asked += 1;
      return { ok: true, status: 200, json: async () => ({ music_engine: { reachable: false }, engine_bundle_present: true }) } as Response;
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const draw = () => root.render(<EngineStarting onReady={() => undefined} />);
    await act(async () => draw());
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const first = asked;
    expect(first).toBe(1);
    for (let again = 0; again < 5; again++) await act(async () => draw());
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(asked).toBe(first);
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(asked).toBe(first + 1);
  });
});
