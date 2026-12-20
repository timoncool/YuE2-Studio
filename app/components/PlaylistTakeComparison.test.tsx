import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { selectNativePlaylistPreferredTake } from '../services/nativeLibrary';
import type { Song } from '../types';
import { PlaylistTakeComparison } from './PlaylistTakeComparison';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));
vi.mock('../services/nativeLibrary', () => ({
  selectNativePlaylistPreferredTake: vi.fn(async (_playlist: string, id: string) => id),
}));
vi.mock('../services/studioQueries', () => ({ updateLibraryPlaylists: vi.fn() }));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

const songs: Song[] = ['Base', 'Step 1', 'Step 2'].map((title, index) => ({
  id: String(index), title, audioUrl: '/take-' + index, lyrics: 'Same lyrics',
  coverUrl: '', duration: '0:35', createdAt: new Date(), tags: [], style: '',
}));
const playlistId = 'checkpoint-listen-v2-hash';
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render(takes = songs, playing = false, preferredSongId?: string, id = playlistId) {
  const playlist = { id, name: 'Test', songIds: takes.map(song => song.id), preferredSongId };
  await act(async () => root.render(<PlaylistTakeComparison key={id} playlist={playlist} songs={takes}
    playerIsPlaying={playing} onError={message => { throw new Error(message); }} onOpenLibraryTake={vi.fn()} />));
}

async function press(name: string) {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === name);
  expect(button?.disabled, name).toBe(false);
  await act(async () => button!.click());
}

const sources = () => [...host.querySelectorAll('audio')].map(audio => audio.getAttribute('src'));

it.each([
  ['checkpoint-listen-v1-run', true], [playlistId, true], ['regular', false],
  ['checkpoint-listen-v3-run', false], ['checkpoint-listen-v20-run', false],
  ['other-checkpoint-listen-v2-run', false],
] as const)('opens only checkpoint v1/v2: %s', async (id, open) => {
  await render(songs, false, undefined, id);
  expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe(String(open));
  expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(open ? 2 : 0);
});

it.each([
  { random: 0.1, first: 2, second: 0, side: 'A', selected: '2' },
  { random: 0.9, first: 0, second: 2, side: 'B', selected: '2' },
  { random: 0.9, first: 0, second: 2, side: 'A', selected: '0' },
])('keeps the blind mapping and saves only the revealed side $side ($random)', async ({ random, first, second, side, selected }) => {
  await render(songs, false, '2');
  const original = host.querySelector('audio');
  const draw = vi.spyOn(Math, 'random').mockReturnValue(random);
  await press('Listen blind');
  expect(host.querySelector('audio')).not.toBe(original);
  expect(sources()).toEqual([songs[first].audioUrl, songs[second].audioUrl]);
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  expect(host.textContent).not.toMatch(/Base|Step|preferred|Preferred|Open in Library|Compare sung words|processCompareHint/);
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  await press(side);
  const audible = [...host.querySelectorAll('audio')].find(audio => !audio.muted);
  const reordered = [...songs].reverse();
  await render(reordered, false, '1');
  expect(draw).toHaveBeenCalledTimes(1);
  expect([...host.querySelectorAll('audio')].find(audio => !audio.muted)).toBe(audible);
  expect(audible?.getAttribute('src')).toBe('/take-' + selected);
  await press('Choose ' + side);
  expect(host.textContent).toContain('Your choice: ' + side);
  expect(host.textContent).toContain('A: ' + (3 - first) + '. ' + songs[first].title);
  expect(host.textContent).toContain('B: ' + (3 - second) + '. ' + songs[second].title);
  await render(songs, false, selected === '2' ? '0' : '2');
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe(side);
  expect(selectNativePlaylistPreferredTake).not.toHaveBeenCalled();
  await press('Mark as preferred take');
  expect(selectNativePlaylistPreferredTake).toHaveBeenCalledExactlyOnceWith(playlistId, selected);
});

it('reveals without choosing or writing and allows a fresh round', async () => {
  await render();
  await press('Listen blind');
  const pair = sources();
  await press('Reveal without choosing');
  expect(sources()).toEqual(pair);
  expect(host.textContent).toContain('Base');
  expect(host.textContent).not.toContain('Your choice');
  await press('Listen blind');
  expect(host.textContent).not.toContain('Base');
  expect(selectNativePlaylistPreferredTake).not.toHaveBeenCalled();
});

it.each(['removed', 'url', 'single', 'playing', 'collapsed'])('discards the round when %s', async reason => {
  await render();
  await press('Listen blind');
  if (reason !== 'url' && reason !== 'playing') await press('Choose B');
  const tracks = [...host.querySelectorAll('audio')];
  if (reason === 'removed') await render(songs.slice(1));
  if (reason === 'url') await render(songs.map(song => song.id === '1' ? { ...song, audioUrl: '/changed' } : song));
  if (reason === 'single') await render(songs.slice(0, 1));
  if (reason === 'playing') await render(songs, true);
  if (reason === 'collapsed') await press('Compare takes');
  for (const track of tracks) expect(host.contains(track)).toBe(false);
  await render();
  if (reason === 'collapsed') await press('Compare takes');
  expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(2);
  await press('Listen blind');
  await press('Reveal without choosing');
  expect(host.textContent).not.toContain('Your choice');
  expect(selectNativePlaylistPreferredTake).not.toHaveBeenCalled();
});
