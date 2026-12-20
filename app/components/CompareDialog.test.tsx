import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Playlist, Song } from '../types';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

type CompareProps = {
  original: string;
  processed: string;
  labels: [string, string];
  initialSide: 'before' | 'after';
  note: React.ReactNode;
  onSideChange: (side: 'before' | 'after') => void;
  onSideError: (side: 'before' | 'after', transport: { position: number; playing: boolean }) => void;
  action: (side: 'before' | 'after') => React.ReactNode;
};
let compare: CompareProps | undefined;
let heard: 'before' | 'after' = 'before';
vi.mock('./kit/AudioCompare', () => ({
  AudioCompare: (props: CompareProps) => {
    compare = props;
    return <section data-testid="compare">{props.note}{props.action(heard)}</section>;
  },
}));
const prefer = vi.fn(async (_list: string, song: string) => song);
const writeNote = vi.fn<(id: string, note: string) => Promise<Song>>();
vi.mock('../services/nativeLibrary', () => ({
  selectNativePlaylistPreferredTake: (list: string, song: string) => prefer(list, song),
  setNativeSongNote: (id: string, note: string) => writeNote(id, note),
}));
const patchLists = vi.fn();
const patchSongs = vi.fn<(update: (songs: Song[]) => Song[]) => void>();
vi.mock('../services/studioQueries', () => ({
  updateLibraryPlaylists: (update: unknown) => patchLists(update),
  updateLibrarySongs: (update: (songs: Song[]) => Song[]) => patchSongs(update),
}));

const { CompareDialog } = await import('./CompareDialog');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  compare = undefined;
  heard = 'before';
  prefer.mockClear();
  patchLists.mockClear();
  writeNote.mockReset();
  patchSongs.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const take = (id: string, age: number, extra: Partial<Song> = {}): Song => ({
  id, title: `Song ${id}`, createdAt: new Date(10_000 - age), style: '', lyrics: '', audioUrl: `/${id}.flac`, duration: '1:00', ...extra,
} as Song);

const songs = [
  take('a', 5, { madeByJob: 'job-1' }),
  take('x', 1),
  take('b', 4, { madeByJob: 'job-1' }),
  take('c', 3, { madeByJob: 'job-1' }),
  take('p', 2),
  take('z', 6),
];
const playlist = { id: 'pl', name: 'List', kind: 'playlist', songIds: ['a', 'p', 'b'] } as unknown as Playlist;

function mount(overrides: Partial<React.ComponentProps<typeof CompareDialog>> = {}) {
  const handlers = {
    onLike: vi.fn(async () => undefined),
    onUnlike: vi.fn(),
    onRate: vi.fn(),
    onTrash: vi.fn(async () => undefined),
    onOpenLibrary: vi.fn(),
    onClose: vi.fn(),
  };
  act(() => root.render(
    <CompareDialog request={{ a: songs[0] }} songs={songs} playlists={[]} {...handlers} {...overrides} />,
  ));
  return handlers;
}

const press = (text: string) => act(() => {
  const button = [...document.querySelectorAll('button')].find(entry => entry.textContent?.trim() === text) as HTMLButtonElement | undefined;
  expect(button, text).toBeTruthy();
  button!.click();
});
const key = (value: string, target: EventTarget = document.body, repeat = false) => {
  const event = new KeyboardEvent('keydown', { key: value, repeat, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
};
const listedTakes = () => {
  const field = document.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="B"]')!;
  act(() => field.focus());
  return [...document.querySelectorAll('[role="option"]')].map(option => option.textContent!);
};

const listen = (side: 'before' | 'after') => act(() => {
  heard = side;
  compare!.onSideChange(side);
});
const editor = () => document.querySelector('textarea')!;
const typeNote = (text: string) => act(() => {
  const field = editor();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

it('keeps drafts with the song across sides and B replacements without saving or rating typed digits', () => {
  const handlers = mount({ songs: songs.map(song => ({ ...song, note: `note ${song.id}` })) });
  press('A · songNote');
  expect(editor().value).toBe('note a');
  expect(editor().placeholder).toBe('songNotePlaceholder');
  expect(editor().labels![0].textContent).toContain('Song a');
  typeNote('draft A');
  listen('after');
  press('B · songNote');
  expect(editor().value).toBe('note c');
  typeNote('draft C');
  for (const digit of '012345') expect(key(digit, editor()).defaultPrevented).toBe(false);
  expect(handlers.onRate).not.toHaveBeenCalled();
  key('4');
  expect(compare?.processed).toBe('/b.flac');
  press('B · songNote');
  expect(editor().value).toBe('note b');
  listedTakes();
  act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent === 'Song c')!.click());
  expect(editor().value).toBe('draft C');
  listen('before');
  expect(editor().value).toBe('draft A');
  press('cancel');
  press('A · songNote');
  expect(editor().value).toBe('note a');
  expect(writeNote).not.toHaveBeenCalled();
});

it('submits once and patches only the original note when a delayed save finishes on another side', async () => {
  let finish!: (song: Song) => void;
  writeNote.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  mount();
  press('A · songNote');
  typeNote('  chorus  ');
  act(() => { press('save'); press('save'); });
  expect(writeNote).toHaveBeenCalledExactlyOnceWith('a', '  chorus  ');
  expect(editor().disabled).toBe(true);
  listen('after');
  press('B · songNote');
  typeNote('other draft');
  await act(async () => finish(take('a', 5, { note: 'chorus', title: 'old title' })));
  expect(editor().value).toBe('other draft');
  const updated = patchSongs.mock.calls[0][0](songs);
  expect(updated[0]).toEqual({ ...songs[0], note: 'chorus' });
  expect(updated[3]).toBe(songs[3]);
});

it('keeps a late failure on B and retries clearing its note with empty text', async () => {
  let fail!: (reason: Error) => void;
  writeNote.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; })).mockResolvedValueOnce(songs[3]);
  const current = songs.map(song => ({ ...song, note: 'old' }));
  mount({ songs: current });
  listen('after');
  press('B · songNote');
  typeNote('');
  press('save');
  listen('before');
  press('A · songNote');
  await act(async () => fail(new Error('disk full')));
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(editor().value).toBe('old');
  expect(patchSongs).not.toHaveBeenCalled();
  listen('after');
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Could not save the note');
  expect(editor().value).toBe('');
  await act(async () => { press('save'); });
  expect(writeNote.mock.calls).toEqual([['c', ''], ['c', '']]);
  expect(patchSongs.mock.calls[0][0](current)[3].note).toBeUndefined();
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('is a dialog titled by the comparison, with A on the song it came from and the first variant of its job on B', () => {
  mount();
  expect(document.querySelector('[role="dialog"][aria-modal="true"]')?.textContent).toContain('compareTitle');
  expect(document.querySelector<HTMLInputElement>('input[aria-label="A"]')!.value).toBe('Song a');
  expect(document.querySelector<HTMLInputElement>('input[aria-label="B"]')!.value).toBe('Song c');
  expect(compare?.original).toBe('/a.flac');
  expect(compare?.processed).toBe('/c.flac');
  expect(compare?.labels).toEqual(['A', 'B']);
  expect(compare?.initialSide).toBe('before');
});

it('lists the variants of the job first, then the playlist, then the newest, and never offers A on B', () => {
  mount({ request: { a: songs[0], playlistId: 'pl' }, playlists: [playlist] });
  const options = listedTakes();
  expect(options).toEqual(['Song c', 'Song b', 'Song p', 'Song x', 'Song z']);
});

it('asks for a second song, with the field B in focus, when none is given and the job has no other variant', () => {
  mount({ request: { a: songs[1] } });
  expect(document.querySelector('[role="status"]')?.textContent).toBe('compareChooseSecond');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('B');
  expect(document.querySelector('[data-testid="compare"]')).toBeNull();
});

it('keeps the heard side with a like when the songs share no playlist, and is left open', async () => {
  const handlers = mount();
  await act(async () => { press('compareKeep'); });
  expect(handlers.onLike).toHaveBeenCalledWith('a');
  expect(handlers.onClose).not.toHaveBeenCalled();
});

it('makes the heard side the preferred take of the playlist both songs are in', async () => {
  heard = 'after';
  const handlers = mount({ request: { a: songs[0], b: songs[2], playlistId: 'pl' }, playlists: [playlist] });
  await act(async () => { press('compareKeep'); });
  expect(prefer).toHaveBeenCalledWith('pl', 'b');
  expect(handlers.onLike).not.toHaveBeenCalled();
  expect(patchLists).toHaveBeenCalledTimes(1);
});

it('puts the other song in the bin and closes, and names a failed save with a retry', async () => {
  const handlers = mount();
  await act(async () => { press('compareTrash'); });
  expect(handlers.onTrash).toHaveBeenCalledWith(expect.objectContaining({ id: 'c' }));
  expect(handlers.onClose).toHaveBeenCalledTimes(1);

  const failing = vi.fn()
    .mockRejectedValueOnce(new Error('disk full'))
    .mockResolvedValue(undefined);
  mount({ onLike: failing });
  await act(async () => { press('compareKeep'); });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('compareSaveError');
  await act(async () => { press('compareRetry'); });
  expect(failing).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('names a song that does not open and offers another', () => {
  mount();
  act(() => compare!.onSideError('after', { position: 0, playing: false }));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('compareSongError');
  expect(document.querySelector('[data-testid="compare"]')).not.toBeNull();
  press('compareChooseAnother');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('B');
});

it('opens the heard song in the library and closes', () => {
  const handlers = mount();
  press('compareOpenLibrary');
  expect(handlers.onOpenLibrary).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  expect(handlers.onClose).toHaveBeenCalledTimes(1);
});

it('puts a heart on each field that likes, and opens the levels once liked', () => {
  const handlers = mount();
  const hearts = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label^="like"]')];
  expect(hearts()).toHaveLength(2);
  act(() => hearts()[0].click());
  expect(handlers.onLike).toHaveBeenCalledWith('a');
});

it('rates the heard side with 1-5 and takes the level back with 0', () => {
  const handlers = mount({ songs: songs.map(song => (song.id === 'a' ? { ...song, liked: true, rating: 2 } : song)) });
  key('3');
  expect(handlers.onRate).toHaveBeenLastCalledWith('a', 3);
  expect(compare?.original).toBe('/a.flac');
  key('0');
  expect(handlers.onRate).toHaveBeenLastCalledWith('a', null);
  expect(document.querySelector('[data-testid="compare"]')?.textContent).toContain('compareRatingHint');
});

it('moves B on to the next song after B is rated, and says when the variants are over', () => {
  const handlers = mount({ songs: songs.map(song => (song.id === 'c' ? { ...song, liked: true, rating: 1 } : song)) });
  act(() => compare!.onSideChange('after'));
  key('0');
  expect(handlers.onRate).toHaveBeenLastCalledWith('c', null);
  expect(compare?.processed).toBe('/c.flac');

  for (const next of ['b', 'x', 'p', 'z']) {
    key('4');
    expect(compare?.processed).toBe(`/${next}.flac`);
    expect(document.querySelector('[role="status"]')).toBeNull();
  }
  key('5');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('compareRatingEnd');
  expect(compare?.processed).toBe('/z.flac');
  expect(compare?.original).toBe('/a.flac');
});

it('rates only one B take when a rating key is held', () => {
  const handlers = mount();
  act(() => compare!.onSideChange('after'));

  key('4');
  key('4', document.body, true);
  key('4', document.body, true);
  expect(handlers.onRate).toHaveBeenCalledExactlyOnceWith('c', 4);
  expect(compare?.processed).toBe('/b.flac');

  key('4');
  expect(handlers.onRate).toHaveBeenNthCalledWith(2, 'b', 4);
  expect(compare?.processed).toBe('/x.flac');
});

it('leaves the digits to a text field and to an open menu', () => {
  const handlers = mount();
  const field = document.querySelector<HTMLInputElement>('input[aria-label="A"]')!;
  key('3', field);
  expect(handlers.onRate).not.toHaveBeenCalled();

  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  key('3');
  expect(handlers.onRate).not.toHaveBeenCalled();
});
