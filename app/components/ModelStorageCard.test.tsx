import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { translations } from '../i18n/translations';
import { MUSIC_CATALOGUE_CHANGED, useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { ModelStorageCard } from './ModelStorageCard';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const move = (running: boolean) => ({
  running, folder: null, done_bytes: running ? 10 : 100, total_bytes: 100, moved: [], error: null, engine_error: null,
});
const status = (directory: string, running: boolean) => Response.json({
  storage: { directory, chosen: directory, default: '/default', free_bytes: 1000, total_bytes: 2000, used_bytes: 100, folders: [] },
  move: move(running),
});
const pick = (directory: string) => Response.json({
  picked: true, path: directory, directory, copy_bytes: 100, free_bytes: 1000,
});

it('refreshes the model catalogue only after confirmed relocation and reads the same path on reopening', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let directory = '/models-before';
  let candidate = '/models-after';
  let refused = false;
  let awaitingConfirmation = false;
  let pendingRead: ((response: Response) => void) | undefined;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/v1/music/audio-cpp/models')) return Response.json({
      engine: 'audio.cpp', models: [{ id: 'minimax_music3', configured_directory: directory, ready: true, missing: [] }],
    });
    if (url.endsWith('/v1/storage/pick')) return pick(candidate);
    if (options?.method === 'PUT') {
      if (refused) return Response.json({ error: 'destination is read-only' }, { status: 409 });
      awaitingConfirmation = true;
      return Response.json({ move: move(false) });
    }
    if (directory === '/models-after') return status(directory, false);
    if (awaitingConfirmation) {
      return new Promise<Response>(resolve => { pendingRead = resolve; });
    }
    return status(directory, false);
  });
  vi.stubGlobal('fetch', request);
  function Catalogue() {
    const profile = useNativeMusicProfiles('audio.cpp').profile;
    return <output>{profile?.configured_directory}</output>;
  }
  const render = (open: boolean) => act(async () => root.render(<><Catalogue />{open && <ModelStorageCard modelsPage />}</>));
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
  const currentPath = () => host.querySelector('p.font-mono')?.textContent;
  try {
    await render(true);
    expect(currentPath()).toBe('/models-before');
    expect(host.querySelector('output')?.textContent).toBe('/models-before');
    await act(async () => button(translations.en.storageChange).click());
    await act(async () => button('storageMove').click());
    expect(pendingRead).toBeDefined();
    expect(currentPath()).toBe('/models-before');
    expect(host.querySelector('output')?.textContent).toBe('/models-before');
    directory = '/models-after';
    await act(async () => pendingRead!(status(directory, false)));
    expect(currentPath()).toBe(directory);
    expect(host.querySelector('output')?.textContent).toBe(directory);
    await render(false);
    await render(true);
    expect(currentPath()).toBe(directory);

    refused = true;
    candidate = '/forbidden';
    await act(async () => button(translations.en.storageChange).click());
    await act(async () => button('storageMove').click());
    expect(currentPath()).toBe(directory);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain('storageDone');
    expect(request.mock.calls.filter(([url]) => url.endsWith('/v1/music/audio-cpp/models'))).toHaveLength(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(['snapshot', 'error', 'second PUT'] as const)('keeps the latest confirmed model storage state after an old GET: %s', async stale => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const polls: ((response: Response) => void)[] = [];
  let acceptPut: (response: Response) => void = () => undefined;
  let first = true;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/v1/storage/pick')) return pick('/third');
    if (options?.method === 'PUT') return new Promise<Response>(resolve => { acceptPut = resolve; });
    if (first) {
      first = false;
      return status('/first', true);
    }
    return new Promise<Response>(resolve => polls.push(resolve));
  });
  vi.stubGlobal('fetch', request);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
  const currentPath = () => host.querySelector('p.font-mono')?.textContent;
  try {
    await act(async () => root.render(<ModelStorageCard modelsPage />));
    expect(currentPath()).toBe('/first');
    act(() => { vi.advanceTimersByTime(1400); });
    expect(polls).toHaveLength(2);
    await act(async () => polls[1](status('/second', false)));
    expect(currentPath()).toBe('/second');
    expect(host.textContent).not.toContain('storageMoving');

    if (stale === 'second PUT') {
      await act(async () => button(translations.en.storageChange).click());
      act(() => button('storageMove').click());
      const puts = request.mock.calls.filter(([, options]) => options?.method === 'PUT');
      expect(puts).toHaveLength(1);
      expect(JSON.parse(String(puts[0][1]?.body))).toEqual({ directory: '/third' });
      expect(currentPath()).toBe('/second');
      expect(button('storageMove').disabled).toBe(true);
      // This old poll is returned while the new PUT has not resolved yet.
      await act(async () => polls[0](status('/first', true)));
      expect(currentPath()).toBe('/second');
      expect(host.textContent).not.toContain('storageMoving');
      await act(async () => acceptPut(Response.json({ move: move(true) })));
      expect(currentPath()).toBe('/second');
      expect(host.textContent).toContain('storageMoving');
      act(() => { vi.advanceTimersByTime(700); });
      await act(async () => polls[2](status('/third', false)));
      expect(currentPath()).toBe('/third');
    } else {
      await act(async () => polls[0](stale === 'error'
        ? Response.json({ error: 'stale poll failure' }, { status: 500 })
        : status('/first', true)));
      expect(currentPath()).toBe('/second');
      expect(host.textContent).not.toContain('storageMoving');
      expect(host.textContent).not.toContain('stale poll failure');
      act(() => { vi.advanceTimersByTime(1400); });
      expect(polls).toHaveLength(2);
    }
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('cancels a delayed directory selection without sending a transfer or changing the active directory', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let completePick: (response: Response) => void = () => undefined;
  const request = vi.fn(async (url: string, _options?: RequestInit) => url.endsWith('/v1/storage/pick')
    ? new Promise<Response>(resolve => { completePick = resolve; })
    : status('/existing', false));
  vi.stubGlobal('fetch', request);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  try {
    await act(async () => root.render(<ModelStorageCard modelsPage />));
    act(() => button(translations.en.storageChange)!.click());
    expect(button(translations.en.storageChange)?.disabled).toBe(true);
    expect(host.querySelector('p.font-mono')?.textContent).toBe('/existing');
    await act(async () => completePick(pick('/candidate')));
    act(() => button('cancel')!.click());
    expect(button('storageMove')).toBeUndefined();
    expect(host.querySelector('p.font-mono')?.textContent).toBe('/existing');
    expect(request.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('refreshes models after a successful retry to the same storage directory', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const changed = vi.fn();
  window.addEventListener(MUSIC_CATALOGUE_CHANGED, changed);
  let finished = false;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/v1/storage/pick')) return pick('/existing');
    if (options?.method === 'PUT') {
      finished = true;
      return Response.json({ move: move(false) });
    }
    if (!finished) return status('/existing', false);
    const confirmed = await status('/existing', false).json();
    confirmed.move.moved = [{ name: 'models', bytes: 100, error: null }];
    return Response.json(confirmed);
  });
  vi.stubGlobal('fetch', request);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
  try {
    await act(async () => root.render(<ModelStorageCard modelsPage />));
    expect(changed).not.toHaveBeenCalled();
    await act(async () => button(translations.en.storageChange).click());
    expect(changed).not.toHaveBeenCalled();
    await act(async () => button('storageMove').click());
    expect(host.querySelector('p.font-mono')?.textContent).toBe('/existing');
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener(MUSIC_CATALOGUE_CHANGED, changed);
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
