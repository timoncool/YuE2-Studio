import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Playlist, Song } from '../types';
import { SearchPage } from './SearchPage';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key === 'search' ? 'Поиск' : key, language: 'ru' }),
}));

const firstSong: Song = {
  id: 'song-1',
  title: 'Morning Light',
  lyrics: 'Rise and shine',
  style: 'pop',
  coverUrl: '',
  duration: '1:00',
  createdAt: new Date(0),
  tags: [],
};
const secondSong: Song = {
  ...firstSong,
  id: 'song-2',
  title: 'Night Sky',
  lyrics: 'Under the silver moon',
};
const songs = [firstSong, secondSong];
const playlists: Playlist[] = [{ id: 'playlist-1', name: 'Evening Mix' }];

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  host.remove();
});

function show(node: React.ReactNode) {
  act(() => root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>));
}

function searchField() {
  const label = [...host.querySelectorAll('label')].find(element => element.textContent === 'Поиск');
  if (!label || !(label.control instanceof HTMLInputElement)) {
    throw new Error('The search label must name an input');
  }
  expect(label.hidden).toBe(false);
  expect(label.getAttribute('aria-hidden')).toBeNull();
  expect(label.compareDocumentPosition(label.control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  return label.control;
}

function enterQuery(input: HTMLInputElement, query: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function resultButton(title: string) {
  return [...host.querySelectorAll('button')].find(button => button.textContent?.includes(title));
}

it('keeps the visible label while searching by title and lyrics, playing a result, and clearing', () => {
  const onPlaySong = vi.fn();

  function Owner() {
    const [query, setQuery] = useState('');
    return <SearchPage songs={songs} playlists={playlists} query={query} onQueryChange={setQuery} onPlaySong={onPlaySong} />;
  }

  show(<Owner />);
  const input = searchField();
  expect(host.textContent).toContain('recent');
  expect(resultButton(firstSong.title)).toBeDefined();
  expect(resultButton(secondSong.title)).toBeDefined();

  enterQuery(input, '  MORNING  ');
  expect(searchField()).toBe(input);
  expect(input.value).toBe('  MORNING  ');
  expect(resultButton(firstSong.title)).toBeDefined();
  expect(resultButton(secondSong.title)).toBeUndefined();

  enterQuery(input, 'silver moon');
  expect(resultButton(firstSong.title)).toBeUndefined();
  const foundSong = resultButton(secondSong.title);
  expect(foundSong).toBeDefined();
  act(() => foundSong!.click());
  expect(onPlaySong).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: secondSong.id }), [secondSong]);

  enterQuery(input, 'no matching track');
  expect(host.textContent).toContain('noResults');
  expect(resultButton(secondSong.title)).toBeUndefined();

  act(() => host.querySelector<HTMLButtonElement>('button[title="clear"]')!.click());
  expect(input.value).toBe('');
  expect(host.textContent).not.toContain('noResults');
  expect(host.textContent).toContain('recent');
  expect(resultButton(firstSong.title)).toBeDefined();
  expect(resultButton(secondSong.title)).toBeDefined();
});

it('passes query changes to its owner and restores playlist results after remounting', () => {
  const onQueryChange = vi.fn();
  const onNavigateToPlaylist = vi.fn();

  function Owner() {
    const [query, setQuery] = useState('');
    const [playlistId, setPlaylistId] = useState<string | null>(null);

    if (playlistId !== null) {
      return <button onClick={() => setPlaylistId(null)}>Back to search</button>;
    }

    return (
      <SearchPage
        songs={songs}
        playlists={playlists}
        query={query}
        onQueryChange={value => {
          onQueryChange(value);
          setQuery(value);
        }}
        onNavigateToPlaylist={id => {
          onNavigateToPlaylist(id);
          setPlaylistId(id);
        }}
      />
    );
  }

  show(<Owner />);
  const input = searchField();
  enterQuery(input, 'Evening');
  expect(onQueryChange).toHaveBeenCalledExactlyOnceWith('Evening');
  expect(input.value).toBe('Evening');

  act(() => resultButton('Evening Mix')!.click());
  expect(onNavigateToPlaylist).toHaveBeenCalledExactlyOnceWith('playlist-1');
  expect(host.querySelector('input')).toBeNull();
  act(() => resultButton('Back to search')!.click());

  const remountedInput = searchField();
  expect(remountedInput).not.toBe(input);
  expect(remountedInput.value).toBe('Evening');
  expect(resultButton('Evening Mix')).toBeDefined();

  act(() => host.querySelector<HTMLButtonElement>('button[title="clear"]')!.click());
  expect(onQueryChange).toHaveBeenLastCalledWith('');
  expect(remountedInput.value).toBe('');
  expect(resultButton('Evening Mix')).toBeUndefined();
  expect(host.textContent).toContain('recent');
});
