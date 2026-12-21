import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { fetchAdapters, importAdapter, type AdapterState, type OfferedAdapter } from '../services/adapters';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import { AdaptersPage } from './AdaptersPage';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

vi.mock('./TrainingPanel', () => ({
  TrainingPanel: () => <div>Training panel</div>,
}));

vi.mock('../services/adapters', async importOriginal => ({
  ...await importOriginal<typeof import('../services/adapters')>(),
  fetchAdapters: vi.fn(),
  importAdapter: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  { choice: 'trainingNav', selected: 'trainingNav', content: 'Training panel' },
  { choice: 'adaptersInstalledTab', selected: 'adaptersInstalledTab', content: 'adaptersEmpty' },
  { choice: null, selected: 'adaptersCatalogTab', content: 'adaptersSelectHint' },
])('defaults to the catalogue only without a tab choice before the first empty read (choice: $choice)', async ({ choice, selected, content }) => {
  let finishRead!: (state: AdapterState) => void;
  vi.mocked(fetchAdapters).mockReset().mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const selectedTab = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  try {
    await act(async () => root.render(<AdaptersPage />));
    expect(fetchAdapters).toHaveBeenCalledWith('yue2-cpp');
    expect(selectedTab()).toContain('adaptersInstalledTab');
    if (choice) {
      const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent?.includes(choice))!;
      act(() => tab.click());
      expect(selectedTab()).toContain(choice);
      if (choice === 'trainingNav') expect(host.textContent).toContain(content);
    }
    await act(async () => finishRead({
      slots: [], installed: [], catalog: [], engine_checked: false, download: null, installing: [],
    }));
    expect(selectedTab()).toContain(selected);
    expect(host.textContent).toContain(content);
  } finally {
    act(() => root.unmount());
  }
});

it('shows and finds a Kaggle card immediately after applying the catalogue, ignoring a stale poll', async () => {
  vi.useFakeTimers();
  const state = (catalog: OfferedAdapter[]): AdapterState => ({
    slots: [], installed: [], catalog, engine_checked: false, download: null, installing: [],
  });
  const previous: OfferedAdapter = {
    id: 'old-card', name: 'Previous card', description: 'Test', kind: 'style', slots: [], bytes: 10,
    installed: false, likes: 0, downloads: 0,
  };
  const kaggle: OfferedAdapter = {
    ...previous, id: 'new-card', name: 'New card', sources: ['kaggle'],
    page: 'https://www.kaggle.com/models/test/model/pyTorch/main/2',
  };
  let resolveStale!: (value: AdapterState) => void;
  const stale = new Promise<AdapterState>(resolve => { resolveStale = resolve; });
  vi.mocked(fetchAdapters).mockReset()
    .mockResolvedValueOnce(state([previous]))
    .mockReturnValueOnce(stale)
    .mockResolvedValue({ ...state([previous, kaggle]), catalogue_sequence: 22, hub_families: { orchid: 'Orchid Studio' } });

  const send = vi.fn(async () => Response.json({ started: true }));
  vi.stubGlobal('fetch', send);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AdaptersPage />));
    expect(host.textContent).toContain('Previous card');
    expect(host.textContent).not.toContain('Kaggle');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(fetchAdapters).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(host.textContent).toContain('Kaggle');
    expect(host.textContent).toContain('New card');
    await act(async () => { resolveStale(state([previous])); });
    expect(host.textContent).toContain('New card');

    const search = host.querySelector<HTMLInputElement>('input[aria-label="adaptersCatalogSearch"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Kaggle');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.textContent).not.toContain('Previous card');
    expect(host.textContent).toContain('New card');
    expect(send).not.toHaveBeenCalled();
    act(() => host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click());
    const install = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('adaptersDownloadSelected'))!;
    await act(async () => install.click());
    expect(send).toHaveBeenCalledWith('/v1/adapters/install', expect.objectContaining({ body: '{"ids":["new-card"]}' }));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'adaptersHubTab')!.click());
    expect(host.textContent).toContain('Orchid Studio');
    expect(host.textContent).not.toContain('ACE Music V1 Flash');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([false, true])('isolates late Hub results and installs only compatible Flash files at the listed revision (unavailable ACE-Step: %s)', async unavailable => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  let statusFailure = false;
  vi.mocked(fetchAdapters).mockReset().mockImplementation(async library => {
    if (unavailable && library === 'acestep-cpp') throw new Error('HTTP 404');
    if (statusFailure) {
      statusFailure = false;
      throw new Error('Status unavailable');
    }
    return { slots: [], installed: [], catalog: [], engine_checked: false, download: null, installing: [] };
  });
  const repo = 'owner/flash';
  const revision = 'a'.repeat(40);
  const family = 'ace-music-v1-flash';
  let resolveOld!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { resolveOld = resolve; });
  const request = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('family=yue2-cpp')) return old;
    if (url.endsWith('/install')) return Response.json({ started: true });
    if (url.includes('/files?')) return Response.json({ file: null, listing: {
      repo, revision, page: 'https://huggingface.co/' + repo, files: [
        { path: 'good.safetensors', bytes: 100, slots: ['dit'] },
        { path: 'foreign.safetensors', bytes: 100, slots: [], problem: 'wrong base' },
      ],
    } });
    return Response.json({ repos: url.endsWith('family=' + family)
      ? [{ repo, author: 'owner', tags: [], downloads: 1, likes: 1 }] : [] });
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!;
  const tick = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(1); }); };
  try {
    await act(async () => root.render(<AdaptersPage />));
    if (unavailable) await act(async () => button('ACE-Step').click());
    act(() => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2].click());
    await tick();
    act(() => button('ACE Music V1 Flash').click());
    await tick();
    await act(async () => resolveOld(Response.json({ repos: [] })));
    await act(async () => button('flash').click());
    expect(request.mock.calls.some(([url]) => url.endsWith('files?repo=owner%2Fflash&family=' + family))).toBe(true);
    const checks = host.querySelectorAll<HTMLButtonElement>('[role="checkbox"]');
    expect(checks[1].disabled).toBe(true);
    act(() => checks[0].click());
    statusFailure = true;
    await act(async () => button('adaptersDownloadSelected').click());
    expect(changed).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(changed).toHaveBeenCalledTimes(1);
    act(() => checks[0].click());
    expect(button('adaptersDownloadSelected').disabled).toBe(false);
    const post = request.mock.calls.find(([url]) => url.endsWith('/install'));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ repo, revision, family, paths: ['good.safetensors'] });
    act(() => button('MiniMax Music 3').click());
    await tick();
    expect(host.textContent).toContain('adaptersHubEmpty');
    expect(host.textContent).not.toContain('good.safetensors');
  } finally {
    window.removeEventListener('yue:adapters-changed', changed);
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

const terminal: AdapterState = {
  slots: [], installed: [], engine_checked: false, installing: [],
  download: { asset_id: 'style/model.safetensors', downloaded_bytes: 10, total_bytes: 10, done: true },
  catalog: [{
    id: 'style', name: 'Style', description: 'Test', kind: 'style', slots: [], bytes: 10,
    installed: false, likes: 0, downloads: 0,
  }],
};
const running: AdapterState = {
  ...terminal, installing: ['style'],
  download: { asset_id: 'style/model.safetensors', downloaded_bytes: 1, total_bytes: 10, done: false },
};

it('keeps repeated IDs local across slow reads, installs, edits and deletion', async () => {
  vi.useFakeTimers();
  const service = await vi.importActual<typeof import('../services/adapters')>('../services/adapters');
  vi.mocked(fetchAdapters).mockReset().mockImplementation(service.fetchAdapters);
  const mini = '/v1/adapters/families/minimaxmusic-cpp';
  const ace = '/v1/adapters/families/acestep-cpp';
  const state = (family: string, name: string) => ({
    ...terminal, family, model: null,
    slots: [{ id: 'dit', role: 'sound' }],
    catalog: [{ ...terminal.catalog[0], name, model: family === 'acestep-cpp' ? 'xl' : null }],
    installed: [{
      id: 'same/id', engine: family, name: 'Shared', description: name, kind: 'trained',
      slots: ['dit'], scales: { dit: 1 }, bytes: 10, origin: { type: 'trained' }, created_at: '',
    }],
  });
  let finishRead!: (response: Response) => void;
  let finishPost!: (response: Response) => void;
  let finishPatch!: (response: Response) => void;
  let reads = 0;
  const send = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Promise<Response>(resolve => { finishPost = resolve; });
    if (init?.method === 'PATCH') return new Promise<Response>(resolve => { finishPatch = resolve; });
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (url === mini && ++reads === 1) return new Promise<Response>(resolve => { finishRead = resolve; });
    if (url === mini) return Response.json(state('minimaxmusic-cpp', 'Fiona'));
    if (url === ace) return Response.json(state('acestep-cpp', 'Turbo'));
    if (url === '/v1/adapters') return Response.json(state('yue2-cpp', 'Original'));
    throw new Error(url);
  });
  vi.stubGlobal('fetch', send);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click());
  };
  const download = () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('adaptersDownloadSelected'))!;
  try {
    await act(async () => root.render(<AdaptersPage />));
    expect(host.textContent).toContain('Original');
    await click('adaptersCatalogTab');
    await click('MiniMax Music 3');
    expect(document.activeElement?.textContent).toBe('MiniMax Music 3');
    expect(host.textContent).not.toContain('Original');
    await click('ACE-Step');
    expect(host.textContent).toContain('Turbo');
    expect(host.textContent).toContain('XL');
    await click('MiniMax Music 3');
    await act(async () => finishRead(Response.json(state('minimaxmusic-cpp', 'Stale'))));
    expect(host.textContent).toContain('Fiona');
    expect(host.textContent).not.toContain('Stale');
    await installStyle(host);
    expect(send).toHaveBeenCalledWith(mini + '/install', expect.objectContaining({ body: '{"ids":["style"]}' }));
    await click('ACE-Step');
    expect(download().disabled).toBe(true);
    await click('adaptersSelectAll');
    await act(async () => finishPost(Response.json({ started: true })));
    expect(download().disabled).toBe(false);
    await click('adaptersInstalledTab');
    expect(host.textContent).toContain('Turbo');
    expect(host.textContent).not.toContain('ComfyUI');
    expect(host.querySelector('input[type="file"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[title="adaptersRename"]')!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[title="adaptersSave"]')!.click());
    expect(send).toHaveBeenCalledWith(ace + '/same%2Fid', expect.objectContaining({ method: 'PATCH' }));
    await click('MiniMax Music 3');
    await act(async () => finishPatch(Response.json({ error: 'Old error' }, { status: 409 })));
    expect(host.textContent).not.toContain('Old error');
    expect(host.querySelector('[title="adaptersSave"]')).toBeNull();
    expect(host.textContent).toContain('Fiona');
    act(() => host.querySelector<HTMLButtonElement>('[title="adaptersDelete"]')!.click());
    await act(async () => [...document.querySelectorAll('button')].find(b => b.textContent === 'adaptersDelete')!.click());
    expect(send).toHaveBeenCalledWith(mini + '/same%2Fid', { method: 'DELETE' });
    await click('YuE2');
    expect(host.textContent).toContain('Original');
    expect(host.textContent).not.toContain('Fiona');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('attributes shared progress only to the installing library and follows it past an unavailable library', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  let active = false;
  let unavailable = false;
  vi.stubGlobal('fetch', vi.fn(async () => {
    active = true;
    unavailable = true;
    return Response.json({ started: true });
  }));
  vi.mocked(fetchAdapters).mockReset().mockImplementation(async family => {
    if (unavailable && family === 'yue2-cpp') throw new Error('HTTP 404');
    return active ? running : terminal;
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const switchTo = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click());
  };
  try {
    await act(async () => root.render(<AdaptersPage />));
    await switchTo('MiniMax Music 3');
    await installStyle(host);
    expect(host.querySelector('[role="checkbox"]')).toBeNull();
    await switchTo('ACE-Step');
    expect(host.querySelector('[role="checkbox"]')).not.toBeNull();
    expect(host.textContent).toContain('adaptersCancel');
    await switchTo('YuE2');
    expect(host.textContent).not.toContain('Style');
    expect(host.textContent).toContain('adaptersCancel');
    act(() => root.render(null));
    active = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchAdapters).toHaveBeenLastCalledWith('minimaxmusic-cpp');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('reads YuE2 immediately on remount and shows a retained MiniMax failure only in MiniMax', async () => {
  vi.useFakeTimers();
  let status = terminal;
  vi.stubGlobal('fetch', vi.fn(async () => {
    status = running;
    return Response.json({ started: true });
  }));
  vi.mocked(fetchAdapters).mockReset().mockImplementation(async family => ({
    ...status, family, catalog: [{ ...terminal.catalog[0], name: 'Card ' + family }],
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const switchTo = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click());
  };
  try {
    await act(async () => root.render(<AdaptersPage />));
    await switchTo('MiniMax Music 3');
    await installStyle(host);
    await switchTo('YuE2');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    act(() => root.render(null));
    await act(async () => root.render(<AdaptersPage />));
    expect(host.textContent).toContain('Card yue2-cpp');
    expect(host.textContent).not.toContain('Card minimaxmusic-cpp');
    status = { ...terminal, download: { ...terminal.download!, error: 'MiniMax failed' } };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await switchTo('MiniMax Music 3');
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await switchTo('ACE-Step');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await switchTo('YuE2');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('refreshes Hub families and resets results on native catalogue updates before YuE2 resolves', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json({ repos: [] }));
  vi.stubGlobal('fetch', send);
  vi.mocked(fetchAdapters).mockReset()
    .mockReturnValueOnce(new Promise<AdapterState>(() => {}))
    .mockResolvedValueOnce({ ...terminal, hub_families: { orchid: 'Orchid' }, catalogue_sequence: 1 })
    .mockResolvedValue({ ...terminal, hub_families: { orchid: 'Orchid', rose: 'Rose' }, catalogue_sequence: 2 });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AdaptersPage />));
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'ACE-Step')!.click());
    act(() => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[2].click());
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(host.textContent).toContain('Orchid');
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(host.textContent).toContain('Rose');
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each(['mounted', 'foreign', 'background', 'offline', 'reconnect'])('recovers queue status separately from MiniMax content: %s', async mode => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  const host = document.createElement('div');
  const root = createRoot(host);
  let active = false;
  let broken = false;
  const click = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click());
  };
  const service = await vi.importActual<typeof import('../services/adapters')>('../services/adapters');
  vi.mocked(fetchAdapters).mockReset().mockImplementation(service.fetchAdapters);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/install')) {
      active = true;
      return Response.json({ started: true });
    }
    const family = url === '/v1/adapters' ? 'yue2-cpp' : url.split('/').pop();
    if (broken && (family !== 'acestep-cpp' || mode === 'offline' || mode === 'reconnect')) {
      return mode === 'foreign' ? Response.json({ ...running, family: 'acestep-cpp' }) : new Response(null, { status: 404 });
    }
    return Response.json({
      ...(active ? running : terminal), family, catalog: [{ ...terminal.catalog[0], name: 'Card ' + family }],
    });
  }));
  const log = vi.spyOn(console, 'error');
  try {
    await act(async () => root.render(<AdaptersPage />));
    await click('MiniMax Music 3');
    await installStyle(host);
    expect(host.textContent).toContain('adaptersCancel');
    if (mode === 'reconnect') {
      broken = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).toContain('adaptersCancel');
      expect(changed).not.toHaveBeenCalled();
      broken = false;
      active = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).not.toContain('adaptersCancel');
      expect(host.textContent).toContain('Card minimaxmusic-cpp');
      expect(changed).toHaveBeenCalledTimes(1);
      await click('adaptersSelectAll');
      expect([...host.querySelectorAll('button')].find(b => b.textContent?.includes('adaptersDownloadSelected'))!.disabled).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    } else if (mode === 'mounted' || mode === 'foreign') {
      broken = true;
      active = false;
      await click('ACE-Step');
      expect(host.textContent).toContain('Card acestep-cpp');
      expect(host.textContent).not.toContain('Card minimaxmusic-cpp');
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(changed).toHaveBeenCalledTimes(1);
      await click('adaptersSelectAll');
      expect([...host.querySelectorAll('button')].find(b => b.textContent?.includes('adaptersDownloadSelected'))!.disabled).toBe(false);
      await click('MiniMax Music 3');
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      broken = false;
      await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).toContain('Card minimaxmusic-cpp');
    } else {
      await click('ACE-Step');
      act(() => root.render(null));
      broken = true;
      active = false;
      await vi.advanceTimersByTimeAsync(5000);
      const calls = vi.mocked(fetchAdapters).mock.calls.length;
      await vi.advanceTimersByTimeAsync(10000);
      expect(fetchAdapters).toHaveBeenCalledTimes(calls);
      if (mode === 'offline') {
        expect(log).toHaveBeenCalledWith('LoRA download status unavailable', expect.any(Error));
        broken = false;
        await act(async () => root.render(<AdaptersPage />));
      }
    }
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    log.mockRestore();
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('does not claim another active download by ID before a rejected POST', async () => {
  vi.useFakeTimers();
  let rejectPost!: (response: Response) => void;
  const send = vi.fn().mockReturnValueOnce(new Promise<Response>(resolve => { rejectPost = resolve; }))
    .mockResolvedValueOnce(Response.json({ started: true }));
  vi.stubGlobal('fetch', send);
  let status = terminal;
  vi.mocked(fetchAdapters).mockReset().mockImplementation(async () => status);
  const host = document.createElement('div');
  const root = createRoot(host);
  const click = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click());
  };
  try {
    await act(async () => root.render(<AdaptersPage />));
    await click('MiniMax Music 3');
    await installStyle(host);
    status = running;
    await click('ACE-Step');
    await click('MiniMax Music 3');
    expect(host.querySelector('[role="checkbox"]')).not.toBeNull();
    await act(async () => rejectPost(Response.json({ error: 'Busy' }, { status: 409 })));
    status = { ...terminal, download: { ...terminal.download!, error: 'Foreign failure' } };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    status = running;
    await installStyle(host);
    expect(host.querySelector('[role="checkbox"]')).toBeNull();
    status = terminal;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('refreshes native installed cards immediately after Hub completion despite a stale read', async () => {
  vi.useFakeTimers();
  let resolveOld!: (state: AdapterState) => void;
  const old = new Promise<AdapterState>(resolve => { resolveOld = resolve; });
  let posted = false;
  let done = false;
  vi.mocked(fetchAdapters).mockReset().mockImplementation(async family => {
    if (!posted) return terminal;
    if (family === 'yue2-cpp') return done ? terminal : running;
    if (!done) return old;
    return { ...terminal, installed: [{
      id: 'style', engine: 'minimaxmusic-cpp', name: 'Fiona', description: '', kind: 'style',
      slots: ['dit'], scales: { dit: 1 }, origin: { type: 'hub' }, bytes: 10, created_at: '',
    }] };
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/install')) {
      posted = true;
      return Response.json({ started: true });
    }
    if (url.includes('/files?')) return Response.json({ file: 'style', listing: {
      repo: 'owner/weights', revision: 'a'.repeat(40), files: [{ path: 'style', adapter_id: 'style', slots: ['dit'], bytes: 10 }],
    } });
    return Response.json({ repos: [{ repo: 'owner/weights', author: 'owner', tags: [] }] });
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const click = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label))!.click());
  };
  try {
    await act(async () => root.render(<AdaptersPage />));
    await click('MiniMax Music 3');
    await click('adaptersInstalledTab');
    expect(host.textContent).toContain('adaptersEmpty');
    expect(host.textContent).not.toContain('adaptersImport');
    await click('adaptersHubTab');
    await click('MiniMax Music 3');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await click('weights');
    await click('adaptersDownloadSelected');
    await click('adaptersInstalledTab');
    done = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.textContent).toContain('Fiona');
    await act(async () => resolveOld(terminal));
    expect(host.textContent).toContain('Fiona');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

async function installStyle(host: HTMLElement) {
  act(() => host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click());
  const install = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('adaptersDownloadSelected'))!;
  await act(async () => install.click());
}

it('notifies once per accepted catalogue install, not for old done, rejected POST or stale progress', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  vi.mocked(fetchAdapters).mockReset().mockResolvedValue(terminal);
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ error: 'Rejected' }, { status: 409 }))
    .mockImplementation(async () => Response.json({ started: true })));
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await act(async () => root.render(<AdaptersPage />));
    await installStyle(host);
    await advance(5000);
    expect(changed).not.toHaveBeenCalled();
    let resolveStale!: (state: AdapterState) => void;
    vi.mocked(fetchAdapters).mockReturnValueOnce(new Promise(resolve => { resolveStale = resolve; }));
    await advance(5000);
    // The rejected selection is still checked.
    act(() => host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click());
    await installStyle(host);
    expect(changed).toHaveBeenCalledTimes(1);
    await act(async () => resolveStale(running));
    await advance(5000);
    expect(changed).toHaveBeenCalledTimes(1);
    vi.mocked(fetchAdapters).mockResolvedValueOnce(running);
    await installStyle(host);
    expect(changed).toHaveBeenCalledTimes(1);
    await advance(1000);
    expect(changed).toHaveBeenCalledTimes(2);
    vi.mocked(fetchAdapters).mockResolvedValueOnce(running);
    await advance(5000);
    expect(changed).toHaveBeenCalledTimes(2);
    await advance(11000);
    expect(changed).toHaveBeenCalledTimes(3);
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it.each([
  { asset: 'style/model.safetensors', installing: ['style'] },
  { asset: 'set', installing: ['second', 'style'] },
])('does not rearm $asset on late POST or allow resubmission during the next status read', async ({ asset, installing }) => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  let accept!: (response: Response) => void;
  const post = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { accept = resolve; }))
    .mockImplementation(async () => Response.json({ started: true }));
  vi.stubGlobal('fetch', post);
  const catalog = asset === 'set'
    ? [...terminal.catalog, { ...terminal.catalog[0], id: 'second', name: 'Second' }]
    : terminal.catalog;
  const idle = { ...terminal, catalog, download: { ...terminal.download!, asset_id: asset } };
  vi.mocked(fetchAdapters).mockReset()
    .mockResolvedValueOnce(idle)
    .mockResolvedValueOnce({ ...running, catalog, installing, download: { ...running.download!, asset_id: asset } })
    .mockResolvedValue(idle);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AdaptersPage />));
    const buttons = [...host.querySelectorAll('button')];
    act(() => buttons.find(button => button.textContent?.includes('adaptersSelectAll'))!.click());
    await act(async () => buttons.find(button => button.textContent?.includes('adaptersDownloadSelected'))!.click());
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ ids: catalog.map(entry => entry.id) });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(changed).toHaveBeenCalledTimes(1);
    await act(async () => accept(Response.json({ started: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(changed).toHaveBeenCalledTimes(1);

    let finish!: (state: AdapterState) => void;
    vi.mocked(fetchAdapters).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await installStyle(host);
    act(() => host.querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click());
    const install = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('adaptersDownloadSelected'))!;
    expect(install.disabled).toBe(true);
    act(() => install.click());
    expect(post).toHaveBeenCalledTimes(2);
    await act(async () => finish(terminal));
    expect(changed).toHaveBeenCalledTimes(2);
    expect(install.disabled).toBe(false);
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('checks a late accepted install after an unrelated download finished off page', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  let accept!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { accept = resolve; })));
  vi.mocked(fetchAdapters).mockReset()
    .mockResolvedValueOnce(terminal)
    .mockResolvedValueOnce({ ...running, installing: ['external'], download: { ...running.download!, asset_id: 'set' } })
    .mockResolvedValueOnce({ ...terminal, download: null })
    .mockResolvedValue(terminal);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AdaptersPage />));
    await installStyle(host);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    act(() => root.render(null));
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toHaveBeenCalledTimes(1);
    await act(async () => accept(Response.json({ started: true })));
    expect(changed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchAdapters).toHaveBeenCalledTimes(4);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('follows a late POST across navigation and remount without overlapping or polling after completion', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  let accept!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { accept = resolve; })));
  let finish!: (state: AdapterState) => void;
  vi.mocked(fetchAdapters).mockReset()
    .mockResolvedValueOnce(terminal)
    .mockResolvedValueOnce(running)
    .mockRejectedValueOnce(new Error('Offline'))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AdaptersPage />));
    await installStyle(host);
    act(() => root.render(null));
    await act(async () => accept(Response.json({ started: true })));
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchAdapters).toHaveBeenCalledTimes(4);
    await act(async () => root.render(<AdaptersPage />));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    act(() => root.render(null));
    expect(fetchAdapters).toHaveBeenCalledTimes(4);
    expect(changed).not.toHaveBeenCalled();
    finish({ ...terminal, download: { ...terminal.download!, error: 'partial failure' } });
    await vi.advanceTimersByTimeAsync(10000);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(fetchAdapters).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:adapters-changed', changed);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('disables LoRA file selection while an upload is pending', async () => {
  vi.mocked(fetchAdapters).mockResolvedValue({
    slots: [],
    installed: [],
    catalog: [],
    engine_checked: false,
    download: null,
    installing: [],
  });
  let rejectImport!: (reason: Error) => void;
  vi.mocked(importAdapter).mockReturnValueOnce(new Promise((_, reject) => {
    rejectImport = reject;
  }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(<AdaptersPage />));
    act(() => host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    const openImport = [...host.querySelectorAll('button')].find(button => button.textContent === 'adaptersImport')!;
    act(() => openImport.click());

    const picker = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === 'adaptersImport')!;
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const openPicker = vi.spyOn(input, 'click');
    expect(picker.disabled).toBe(false);
    act(() => picker.click());
    expect(openPicker).toHaveBeenCalledTimes(1);

    const file = new File(['weights'], 'adapter.safetensors');
    Object.defineProperty(input, 'files', { value: [file] });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(importAdapter).toHaveBeenCalledWith('', [file]);
    expect(picker.disabled).toBe(true);
    act(() => picker.click());
    expect(openPicker).toHaveBeenCalledTimes(1);

    await act(async () => rejectImport(new Error('Upload failed')));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(openImport.disabled).toBe(false);
    act(() => openImport.click());
    const reopenedPicker = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === 'adaptersImport')!;
    expect(reopenedPicker.disabled).toBe(false);
    act(() => reopenedPicker.click());
    expect(openPicker).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
