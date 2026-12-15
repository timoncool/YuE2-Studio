import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../context/AuthContext';
import { SongActionsProvider } from '../context/SongActionsContext';
import { SongList } from './SongList';
import type { Song } from '../types';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', songCount: (count: number) => String(count), t: (key: string) => key }) }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const queries = new QueryClient();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const made = (id: string, age: number, rating?: number): Song => ({
  id, title: id, createdAt: new Date(1000 - age), style: '', lyrics: '', audioUrl: '/song.wav', duration: '1:00',
  liked: rating !== undefined, rating,
} as Song);

function list(songs: Song[], actions: Record<string, unknown>, onToggleLike = vi.fn()) {
  const liked = new Set(songs.filter(song => song.liked).map(song => song.id));
  return (
    <QueryClientProvider client={queries}>
      <AuthProvider>
        <SongActionsProvider value={actions}>
          <SongList songs={songs} currentSong={null} selectedSong={null} likedSongIds={liked} isPlaying={false}
            onPlay={() => {}} onSelect={() => {}} onToggleLike={onToggleLike} onAddToPlaylist={() => {}} />
        </SongActionsProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

const shown = () => [...host.querySelectorAll('[data-mcp-context]')].map(row => row.getAttribute('data-mcp-context')!.split(':')[0].replace('song ', ''));
const press = (text: string) => act(() => {
  const button = [...document.querySelectorAll('button, [role="menuitemradio"]')].find(entry => entry.textContent?.trim() === text) as HTMLElement | undefined;
  expect(button, text).toBeTruthy();
  button!.click();
});

it('keeps only the songs with level 4 or 5 under the filter and lets it replace the liked filter', () => {
  act(() => root.render(list([made('a', 1, 5), made('b', 2, 3), made('c', 3, 4), made('d', 4)], {})));
  expect(shown()).toEqual(['a', 'b', 'c', 'd']);
  press('filters');
  press('filterRating4');
  expect(shown()).toEqual(['a', 'c']);
  press('liked');
  expect(shown()).toEqual(['a', 'b', 'c']);
  press('filterRating4');
  expect(shown()).toEqual(['a', 'c']);
});

it('reads the higher levels first under the rating order', () => {
  act(() => root.render(list([made('a', 1, 3), made('b', 2, 5), made('c', 3), made('d', 4, 3)], {})));
  press('sortNewest');
  press('sortRatingHigh');
  expect(shown()).toEqual(['b', 'a', 'd', 'c']);
});

it('holds the rows still while a heart menu is open, and reorders once it is closed', () => {
  const songs = [made('a', 1, 3), made('b', 2, 4)];
  act(() => root.render(list(songs, { rateSong: vi.fn(), unlikeSongs: vi.fn() })));
  press('sortNewest');
  press('sortRatingHigh');
  expect(shown()).toEqual(['b', 'a']);

  const heartOf = (id: string) => host.querySelector<HTMLElement>(`[data-mcp-context^="song ${id}:"] button[aria-label^="like"]`)!;
  act(() => heartOf('b').click());
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  act(() => root.render(list([made('a', 1, 5), made('b', 2, 4)], { rateSong: vi.fn(), unlikeSongs: vi.fn() })));
  expect(shown()).toEqual(['b', 'a']);
  expect(heartOf('b')).not.toBeNull();

  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  act(() => { document.querySelector('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(shown()).toEqual(['a', 'b']);
});

it('takes the like back from the selection with one undoable call that keeps the levels', () => {
  const unlikeSongs = vi.fn();
  const onToggleLike = vi.fn();
  act(() => root.render(list([made('a', 1, 5), made('b', 2, 2)], { unlikeSongs }, onToggleLike)));
  press('select');
  act(() => {
    const key = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, cancelable: true });
    window.dispatchEvent(key);
  });
  press('unlikeSelected');
  expect(unlikeSongs).toHaveBeenCalledWith(['a', 'b']);
  expect(onToggleLike).not.toHaveBeenCalled();
});
