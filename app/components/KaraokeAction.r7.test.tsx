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

async function show(song: Song) {
  await act(async () => root.render(
    <QueryClientProvider client={client}><I18nProvider><KaraokeAction song={song} /></I18nProvider></QueryClientProvider>,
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
});
