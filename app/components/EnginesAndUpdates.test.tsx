import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { EnginesAndUpdates } from './EnginesAndUpdates';
import { engineCardText } from '../i18n/engineCards';
import { queryClient } from '../services/studioQueries';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => queryClient.clear());

it('names the component catalogue and checks it and the release plan for updates', async () => {
  let refreshed = 0;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/setup/update') return Response.json({
      plan: { version: '5.0.1', updated: [], added: [], download: 0, freed: 1, show: true,
        retired: refreshed ? [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] : [] },
      job: null,
    });
    if (url === '/v1/components') return Response.json({
      sequence: 12, published: '2026-11-23', source: refreshed ? 'downloaded' : 'built-in', checked_at: refreshed ? 1_795_400_000 : null,
      refresh_problem: refreshed ? null : 'unreachable', refresh_error: refreshed ? null : 'no answer',
    });
    if (url === '/v1/components/refresh') {
      expect(options?.method).toBe('POST');
      refreshed += 1;
      return Response.json({ sequence: 12 });
    }
    if (url.endsWith('/profiles')) return Response.json({ engine_installed: false, profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: false, models: [] });
    if (url === '/v1/music/native/acestep-cpp/runtime') return Response.json({ supported: true, installed: false, revision: 'd058cd86564abbad' });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Download list no. 12');
    expect(host.textContent).toContain('the one built into this version');
    expect(host.textContent).toContain(engineCardText.en.catalogueUnreachable);
    expect(host.querySelector('[role="status"] button')?.textContent).toBe('Try again');
    expect(host.textContent).not.toContain('no answer.');
    expect(host.querySelector('[data-engine="acestep-cpp"]')?.textContent).toContain('d058cd86564a');
    const refresh = [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!;
    expect(host.textContent).toContain('Component catalogue: Download list no. 12');
    expect(host.textContent).not.toContain('OpenRouter');
    expect(host.textContent).not.toContain('Old engine');
    await act(async () => refresh.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(refreshed).toBe(1);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    expect(host.textContent).toContain('Old engine');
    expect(request.mock.calls.filter(([url]) => url === '/setup/update')).toHaveLength(2);
    for (const path of ['/v1/music/audio-cpp/models', '/v1/music/native/hotstep/profiles']) {
      expect(request.mock.calls.filter(([url]) => url === path)).toHaveLength(2);
    }
    expect(request.mock.calls.some(([url]) => String(url).startsWith('/v1/components/music-engines'))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('shows an unreachable warning if the failed refresh leaves no fresh outcome (stale rejection: %s)', async (stale) => {
  let statusReads = 0;
  const request = vi.fn(async (url: string) => {
    if (url === '/v1/components/refresh') {
      if (stale) throw new TypeError('Failed to fetch');
      return Response.json({ error: 'refresh failed' }, { status: 502 });
    }
    if (url === '/v1/components') {
      statusReads += 1;
      return Response.json({ sequence: 12, published: '2026-11-23', source: 'built-in', checked_at: 1_795_400_000,
        refresh_problem: stale ? 'rejected' : null, refresh_error: stale ? 'older refresh problem' : null });
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(statusReads).toBe(2);
    expect(host.textContent).toContain(engineCardText.en.catalogueUnreachable);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueRejected);
    expect(host.textContent).not.toContain('older refresh problem');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(['not_found', 'rejected'] as const)('uses the fresh %s status when the manual refresh returns 502', async (problem) => {
  let checked = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/components/refresh') {
      checked = true;
      return Response.json({ error: 'refresh failed' }, { status: 502 });
    }
    if (url === '/v1/components') return Response.json({
      sequence: 12, published: '2026-11-23', source: 'built-in',
      refresh_problem: checked ? problem : null, refresh_error: checked ? 'raw refresh problem' : null,
    });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Download list no. 12');
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(checked).toBe(true);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    const notice = host.querySelector('[role="status"]');
    if (problem === 'not_found') {
      expect(notice).toBeNull();
    } else {
      expect(notice?.textContent).toContain(engineCardText.en.catalogueRejected);
      expect(notice?.querySelector('button')?.textContent).toBe('Try again');
      expect(notice?.querySelector('details:not([open])')?.textContent).toContain('raw refresh problem');
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('puts a failed components read on the catalogue line without dropping the engine cards', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/components') return Response.json({ error: 'Catalogue refused' }, { status: 500 });
    if (url === '/engine/options') return Response.json({ executable: '/engines/yue-server' });
    if (url.endsWith('/profiles')) return Response.json({ engine_installed: true, profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('[data-engine="local"]')?.textContent).toContain('/engines/yue-server');
    expect(host.querySelector('[data-engine="acestep-cpp"]')?.textContent).toContain('ACE-Step');
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const note = host.querySelector('section > [role="alert"]')!;
    expect(note.textContent).toContain('Could not read the engine state');
    expect(note.textContent).not.toContain('Diagnostics');
    await act(async () => [...note.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
    expect(note.textContent).toContain('Catalogue refused');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows one offline note, offers retry after three failed reads, and restores the model list on reconnect', async () => {
  vi.useFakeTimers();
  let reachable = false;
  let statusReads = 0;
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url === '/setup/status' && new Headers(options?.headers).has('x-hub-skip')) statusReads += 1;
    if (!reachable) throw new TypeError('Failed to fetch');
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: true, models: [
      { id: 'heartmula', ready: false, install_path: '/v1/music/audio-cpp/models/install' },
    ] });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [] });
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    if (url === '/v1/components') return Response.json({
      sequence: 12, published: '2026-11-23', source: 'built-in', refresh_problem: 'unreachable',
    });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const download = () => host.querySelector<HTMLButtonElement>('[data-engine="audio.cpp"] button');
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await advance(5);
    expect(statusReads).toBe(1);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('serviceUnavailable');
    expect(host.querySelector('[role="status"] button')).toBeNull();
    expect(host.querySelectorAll('[aria-hidden="true"] > .animate-pulse')).toHaveLength(4);
    expect(host.querySelector('[data-engine]')).toBeNull();
    await advance(2_000);
    expect(statusReads).toBe(2);
    expect(host.querySelector('[role="status"] button')).toBeNull();
    await advance(2_000);
    expect(statusReads).toBe(3);
    expect(host.querySelector('[role="status"] button')?.textContent).toBe('studioOfflineRetry');

    reachable = true;
    await advance(2_000);
    await advance(5);
    expect(host.textContent).not.toContain('serviceUnavailable');
    expect(download()?.disabled).toBe(false);
    expect(host.textContent).toContain(engineCardText.en.catalogueUnreachable);

    reachable = false;
    await advance(2_000);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[role="status"] button')).toBeNull();
    expect(download()?.disabled).toBe(true);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('keeps the native runtime download mounted while reconnect reloads profiles and then starts weights', async () => {
  vi.useFakeTimers();
  const engine = 'acestep-cpp';
  const path = `/v1/music/native/${engine}`;
  const profile = { id: 'light', label: 'Light', recommended: true, ready: false, missing: ['weights'], total_bytes: 100 };
  let reachable = true;
  let holdProfiles = false;
  let installed = false;
  let finishProfiles!: () => void;
  const profileReload = new Promise<void>(resolve => { finishProfiles = resolve; });
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (!reachable) throw new TypeError('Failed to fetch');
    if (url === `${path}/profiles`) {
      if (holdProfiles && !new Headers(options?.headers).has('x-hub-skip')) await profileReload;
      return Response.json({ engine, engine_installed: installed, profiles: [profile] });
    }
    if (url === `${path}/runtime`) {
      if (options?.method === 'POST') return Response.json({ started: true });
      return Response.json({ supported: true, installed, bytes: 100,
        download: { downloaded_bytes: 25, total_bytes: 100, done: installed } });
    }
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const ace = () => host.querySelector(`[data-engine="${engine}"]`)!;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await advance(5);
    await act(async () => ace().querySelector('button')!.click());
    const cancel = ace().querySelector('button');
    expect(cancel?.textContent).toBe('Cancel');
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    reachable = false;
    await advance(2_000);
    expect(cancel?.closest('fieldset[disabled]')).not.toBeNull();
    reachable = true;
    holdProfiles = true;
    await advance(2_000);
    await advance(5);
    expect(host.textContent).not.toContain('serviceUnavailable');
    expect(ace().querySelector('button')).toBe(cancel);
    expect(cancel?.closest('fieldset[disabled]')).toBeNull();
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    installed = true;
    await advance(1_000);
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Downloading the model');
    expect(request.mock.calls.filter(([url, options]) => url === `${path}/profiles/install` && options?.method === 'POST')).toHaveLength(1);
    await act(async () => finishProfiles());
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
