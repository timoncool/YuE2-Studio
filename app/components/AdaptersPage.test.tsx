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
    await act(async () => button('adaptersDownloadSelected').click());
    const post = request.mock.calls.find(([url]) => url.endsWith('/install'));
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ repo, revision, family, paths: ['good.safetensors'] });
    act(() => button('MiniMax Music 3').click());
    await tick();
    expect(host.textContent).toContain('adaptersHubEmpty');
    expect(host.textContent).not.toContain('good.safetensors');
  } finally {
    act(() => root.unmount());
    host.remove();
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
