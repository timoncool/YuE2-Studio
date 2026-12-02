import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '../context/I18nContext';
import type { Song } from '../types';
import { KaraokeAction } from './KaraokeAction';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const firstSong = { id: 'first', title: 'First song', lyrics: '', audioUrl: '/first.flac' } as Song;
const secondSong = { ...firstSong, id: 'second', title: 'Second song', audioUrl: '/second.flac' };

let host: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  localStorage.setItem('language', 'en');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['karaoke-status'], { enabled: true, ready: true, provider: 'parakeet' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
});

async function show(song: Song, onSongChange?: (song: Song) => void) {
  await act(async () => root.render(
    <QueryClientProvider client={client}><I18nProvider><KaraokeAction song={song} onSongChange={onSongChange} /></I18nProvider></QueryClientProvider>,
  ));
}

describe('karaoke recognition and sidebar selection', () => {
  it.each([
    ['the no-words error', () => Response.json({ code: 'karaoke.no-words' }, { status: 422 })],
    ['a blank transcript', () => Response.json({ text: ' ', source: 'vocals' })],
  ])('keeps %s scoped to the song being recognised', async (_reason, noWords) => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/karaoke/status') return Response.json({ enabled: true, ready: true, provider: 'parakeet' });
      if (url === '/v1/lyrics/recognise' && init?.method === 'POST') return noWords();
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    await show(firstSong);
    const recognise = host.querySelector('button')!;
    expect(recognise.textContent).toBe('Recognise the words');
    await act(async () => recognise.click());
    expect(host.textContent).toBe('No words heard.');

    await show(secondSong);
    const recogniseSecond = host.querySelector('button')!;
    expect(recogniseSecond?.textContent).toBe('Recognise the words');
    expect(recogniseSecond.disabled).toBe(false);
    expect(host.textContent).not.toContain('No words heard.');

    await show(firstSong);
    expect(host.textContent).toBe('No words heard.');
  });

  it.each([true, false])('refreshes the lyrics after a save conflict (props already updated: %s)', async propsUpdated => {
    let finishRecognition!: (response: Response) => void;
    const recognised = new Promise<Response>(resolve => { finishRecognition = resolve; });
    const handwritten = { id: firstSong.id, title: firstSong.title, lyrics: 'Handwritten lyrics',
      caption: '', audio_path: 'first.flac', engine_id: 'yue2-cpp', created_at: '2026-12-02T00:00:00Z' };
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/karaoke/status') return Response.json({ enabled: true, ready: true, provider: 'parakeet' });
      if (url === '/v1/lyrics/recognise' && init?.method === 'POST') return recognised;
      if (url === '/v1/library/songs/first/lyrics' && init?.method === 'PUT') {
        return Response.json({ code: 'song_lyrics_changed' }, { status: 409 });
      }
      if (url === '/v1/library/songs/first') return Response.json(handwritten);
      if (url === '/v1/library/songs/first/karaoke' && init?.method === 'POST') return Response.json({ lrc: '[00:00.00]Handwritten lyrics' });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetcher);

    const onSongChange = vi.fn();
    await show({ ...firstSong, lyrics: '  ' }, onSongChange);
    await act(async () => host.querySelector('button')!.click());

    if (propsUpdated) await show({ ...firstSong, lyrics: handwritten.lyrics }, onSongChange);
    await act(async () => finishRecognition(Response.json({ text: 'Recognised lyrics', source: 'mix' })));

    const writes = fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(writes.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ['/v1/library/songs/first/lyrics', { lyrics: 'Recognised lyrics', expected_lyrics: '  ' }],
    ]);
    expect(fetcher).toHaveBeenCalledWith('/v1/library/songs/first', { cache: 'no-store' });
    expect(onSongChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: firstSong.id, lyrics: handwritten.lyrics }));
    expect(host.querySelector('button')?.textContent).toBe('Make karaoke');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('The recognised words were not applied because the song already has lyrics.');
    await act(async () => host.querySelector('button')!.click());
    expect(fetcher).toHaveBeenCalledWith('/v1/library/songs/first/karaoke', expect.objectContaining({ method: 'POST' }));
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);

    await show(secondSong);
    expect(host.querySelector('[role="status"]')).toBeNull();
  });
});
