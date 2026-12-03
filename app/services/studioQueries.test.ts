import { QueryClientProvider } from '@tanstack/react-query';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { NativeLibrarySong } from '../types';
import { librarySongsNow, queryClient, useLibrarySongs } from './studioQueries';
import { stemForRestore } from './toolsSong';

it('R26-RST-RETRY: the second library change wins during the first retry', async () => {
  const before: NativeLibrarySong = {
    id: 'old-source', title: 'Old source', audio_path: 'old.wav', caption: '', lyrics: '',
    engine_id: 'imported-audio', created_at: '2026-01-01', updated_at: '2026-01-01',
  };
  const after = { ...before, id: 'new-source', title: 'New source', audio_path: 'new.wav' };
  const stem: NativeLibrarySong = { ...before, id: 'stem', title: 'Current stem', audio_path: 'stem.wav',
    metadata: { derived: { tool: 'stems', from: after.id, settings: { stem: 'vocals' } } } };
  let finishFirstRetry!: (value: Response) => void;
  const firstRetry = new Promise<Response>(resolve => { finishFirstRetry = resolve; });
  let finishSecondRetry!: (value: Response) => void;
  const secondRetry = new Promise<Response>(resolve => { finishSecondRetry = resolve; });
  const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response('initial library failure', { status: 503 }))
    .mockReturnValueOnce(firstRetry)
    .mockReturnValueOnce(secondRetry);
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const tick = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  function RestoreLibrary() {
    const library = useLibrarySongs(true, true);
    const source = library.data && stemForRestore(library.data, stem.id, key => key).sourceId;
    return createElement('output', { 'data-source': source }, library.error?.message || library.status);
  }

  try {
    await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(RestoreLibrary))));
    await tick();
    expect(request).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('503 initial library failure');
    expect(librarySongsNow()).toBeUndefined();

    await act(async () => { window.dispatchEvent(new Event('yue:library-changed')); });
    await tick(2000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(librarySongsNow()).toBeUndefined();

    await act(async () => { window.dispatchEvent(new Event('yue:library-changed')); });
    await tick(2000);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => finishSecondRetry(Response.json([stem, after])));
    await tick();
    expect(host.querySelector('output')?.dataset.source).toBe(after.id);

    await act(async () => finishFirstRetry(Response.json([before])));
    await tick();
    expect(host.textContent).toBe('success');
    expect(librarySongsNow()?.map(song => song.id)).toEqual([stem.id, after.id]);
    expect(host.querySelector('output')?.dataset.source).toBe(after.id);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
