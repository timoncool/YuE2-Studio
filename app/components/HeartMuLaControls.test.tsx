import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { queryClient } from '../services/studioQueries';
import { AudioCppModelInstall, emptyHeartMuLaDraft, HeartMuLaControls } from './HeartMuLaControls';
import { stableAudioPromptRequired } from './StableAudioControls';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'https:', hostname: 'tauri.localhost' }));

afterEach(() => queryClient.clear());

it('shows Slovenian model settings and keeps the model name in both install states', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const installer = (installing: boolean) => <AudioCppModelInstall model="stable_audio" bytes={0}
    language="sl" onInstalled={vi.fn()} windowRow={{ downloadedLabel: '', setPendingInstalls: vi.fn(),
      model: { id: 'stable_audio', ready: false, installing } }} />;
  try {
    act(() => root.render(<>
      <HeartMuLaControls values={emptyHeartMuLaDraft} onChange={vi.fn()} language="sl" />
      {installer(false)}
    </>));
    expect([...host.querySelectorAll('label')].map(label => label.textContent)).toEqual([
      'Temperatura', 'Top-k', 'Dolžina bloka kodeka (s)', 'Vodenje kodeka',
    ]);
    expect(stableAudioPromptRequired('sl')).toBe('Vnesite glasbeni poziv.');
    expect(host.querySelector('button')?.textContent).toBe('Namesti Stable Audio 3');
    act(() => root.render(installer(true)));
    expect(host.textContent).toContain('Nameščam Stable Audio 3 …');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ['heartmula', '/v1/music/audio-cpp/models', '/v1/music/audio-cpp/models/install', '/v1/music/audio-cpp/models/install'],
  ['hotstep-ace-step-1.5', '/v1/music/native/hotstep/profiles', '/v1/music/native/hotstep/ace-step-1.5/install', '/v1/music/native/hotstep/install'],
])('cancels the active %s model and can start it again', async (model, catalogue, installPath, cancelPath) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let installing = false;
  let cancelled = false;
  const mutations: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (init?.method === 'POST' || init?.method === 'DELETE') {
      expect(JSON.parse(init.body as string)).toEqual({ model });
      mutations.push(`${init.method} ${path}`);
      installing = init.method === 'POST';
      cancelled = !installing;
      return Response.json(installing ? { installing } : { cancelled });
    }
    expect(path).toBe(catalogue);
    const rows = [{ id: model, ready: false, installing, download: {
      downloaded_bytes: 40, total_bytes: 100, done: !installing, error: cancelled ? 'cancelled' : undefined,
    } }];
    return Response.json({ [catalogue.endsWith('/profiles') ? 'profiles' : 'models']: rows });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const press = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes(label))!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  };
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()}
      target={{ catalogue, installPath, label: model }} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await press('Install ');
    expect(host.textContent).toContain('40%');
    await press('cancelDownload');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('40%');
    await press('Install ');
    expect(host.textContent).toContain('40%');
    expect(mutations).toEqual([`POST ${installPath}`, `DELETE ${cancelPath}`, `POST ${installPath}`]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('installs a model identified by a compatible server catalogue route', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installPath = '/v1/music/native/hotstep/new-model/install';
  const catalogue = '/v1/music/native/hotstep/profiles';
  const model = 'new-compatible-model';
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      expect(url).toMatch(/\/v1\/music\/native\/hotstep\/new-model\/install$/);
      expect(JSON.parse(init.body as string)).toEqual({ model });
      return Response.json({ installing: true });
    }
    expect(url).toMatch(/\/v1\/music\/native\/hotstep\/profiles$/);
    return Response.json({ profiles: [{ id: model, ready: false }] });
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()}
      target={{ catalogue, installPath, label: 'New compatible model' }} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('button')?.textContent).toBe('Install New compatible model');
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('uses the desktop service address and observes the same installation after remount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let installing = false;
  let starts = 0;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:8791\/v1\/music\/audio-cpp\/models/);
    if (init?.method === 'POST') {
      starts++;
      installing = true;
      return Response.json({ started: true, installing: true });
    }
    return Response.json({models: [{id: 'heartmula', ready: false, installing,
      download: installing ? {downloaded_bytes: 40, total_bytes: 100, done: false} : null}]});
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const finished = vi.fn();
  let root = createRoot(host);
  try {
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={finished} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('40%');
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={finished} />));
    expect(host.textContent).not.toContain('Install HeartMuLa');
    expect(host.textContent).toContain('40%');
    expect(starts).toBe(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shares a single catalogue read across idle rows without polling', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetcher = vi.fn(async (url: string) => {
    expect(url).toMatch(/\/v1\/music\/audio-cpp\/models$/);
    return Response.json({ models: [{ id: 'heartmula', ready: false }, { id: 'stable_audio', ready: false }] });
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<>
      <AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={vi.fn()} />
      <AudioCppModelInstall model="stable_audio" bytes={0} language="en" onInstalled={vi.fn()} />
    </>));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reads HOT-Step progress a second after starting, before the install POST answers', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const model = 'hotstep-ace-step-1.5';
  let catalogueReads = 0;
  let finishInstall!: (response: Response) => void;
  const pendingInstall = new Promise<Response>(resolve => { finishInstall = resolve; });
  let installing = false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      installing = true;
      return pendingInstall;
    }
    expect(url).toMatch(/\/v1\/music\/native\/hotstep\/profiles$/);
    catalogueReads++;
    return Response.json({ profiles: [{ id: model, ready: false, installing,
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()} />));
    await advance(5);
    expect(catalogueReads).toBe(1);
    await act(async () => host.querySelector('button')!.click());
    await advance(999);
    expect(catalogueReads).toBe(1);
    await advance(5);
    expect(catalogueReads).toBe(2);
    expect(host.textContent).toContain('40%');
    expect(host.textContent).toContain('cancelDownload');
    await act(async () => finishInstall(Response.json({ installing: true })));
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([true, false])('keeps an unconfirmed accepted install active (POST accepted: %s)', async accepted => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let status: 'idle' | 'unavailable' | 'installing' = 'idle';
  let reads = 0;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (!accepted) return Response.json({ error: 'Install rejected' }, { status: 409 });
      status = 'unavailable';
      return Response.json({ installing: true });
    }
    reads++;
    if (status === 'unavailable') return Response.json({ error: 'Catalogue unavailable' }, { status: 503 });
    const installing = status === 'installing';
    return Response.json({ models: [{ id: 'heartmula', ready: false, installing,
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={1_000_000_000} language="en" onInstalled={vi.fn()} />));
    await advance(5);
    expect(host.querySelector('button')?.textContent).toContain('Download');
    await act(async () => host.querySelector('button')!.click());
    await advance(5);
    if (!accepted) {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.querySelector('button')?.textContent).toContain('Download');
      return;
    }
    expect(reads).toBe(2);
    expect(host.textContent).toContain('Installing HeartMuLa');
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    await advance(1_005);
    expect(reads).toBe(3);
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    status = 'installing';
    await advance(1_005);
    expect(host.textContent).toContain('40%');
    status = 'idle';
    await advance(1_005);
    expect(host.querySelector('button')?.textContent).toContain('Download');
    expect(host.textContent).not.toContain('cancelDownload');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
