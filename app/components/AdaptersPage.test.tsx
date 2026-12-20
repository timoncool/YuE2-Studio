import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { fetchAdapters, importAdapter, type AdapterState, type OfferedAdapter } from '../services/adapters';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import { AdaptersPage } from './AdaptersPage';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

vi.mock('../services/adapters', async importOriginal => ({
  ...await importOriginal<typeof import('../services/adapters')>(),
  fetchAdapters: vi.fn(),
  importAdapter: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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

it('isolates late Hub results and installs only compatible Flash files at the listed revision', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  window.addEventListener('yue:adapters-changed', changed);
  vi.mocked(fetchAdapters).mockResolvedValue({
    slots: [], installed: [], catalog: [], engine_checked: false, download: null, installing: [],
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
    vi.mocked(fetchAdapters).mockRejectedValueOnce(new Error('Status unavailable'));
    await act(async () => button('adaptersDownloadSelected').click());
    expect(changed).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(changed).toHaveBeenCalledTimes(1);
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
