import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Playlist, Song } from '../types';

const reads = vi.hoisted(() => ({ playlists: [] as Playlist[], songs: [] as Song[] }));

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key, songCount: (count: number) => String(count) }),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('./KaraokeAction', () => ({ KaraokeAction: () => null }));
vi.mock('../services/adapters', () => ({ useAdapterLibrary: () => ({ installed: [], slots: [] }), usesFromSettings: () => [], localized: () => '' }));
vi.mock('../services/studioQueries', () => ({
  useKaraokeStatus: () => ({ data: { ready: false } }),
  useLibraryPlaylists: () => ({ data: reads.playlists }),
  useLibrarySongs: () => ({ data: reads.songs }),
  useLibraryTrashedSongs: () => ({ data: { songs: [] }, isSuccess: true }),
  updateLibraryPlaylists: (change: (playlists: Playlist[]) => Playlist[]) => { reads.playlists = change(reads.playlists); },
}));
vi.mock('./AlbumCover', () => ({ AlbumCover: () => null, SongCover: () => null }));
vi.mock('./SongDropdownMenu', async () => {
  const { useSongActions } = await import('../context/SongActionsContext');
  return { SongDropdownMenu: ({ song, isOpen, onClose }: { song: Song; isOpen: boolean; onClose: () => void }) => {
    const actions = useSongActions();
    return isOpen ? <button onClick={() => { actions.reusePrompt?.(song); onClose(); }}>reusePrompt</button> : null;
  } };
});

const { PlaylistDetail } = await import('./PlaylistDetail');
const { RightSidebar } = await import('./RightSidebar');
const { SongActionsProvider } = await import('../context/SongActionsContext');

vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

it.each(['playlist', 'album'] as const)('moves a song up and down in a %s without losing hidden tracks', async (kind) => {
  const { encodeCollectionDescription, loadNativePlaylists } = await import('../services/nativeLibrary');
  const collection: Playlist = { id: 'work', kind, name: 'Reorder workspace', songIds: ['A', 'X', 'B', 'C'] };
  const description = encodeCollectionDescription(collection);
  let stored = { id: collection.id, name: collection.name, description, song_ids: collection.songIds };
  reads.playlists = [collection];
  reads.songs = ['A', 'B', 'C'].map(title => ({
    id: title, title, style: '', lyrics: '', coverUrl: '', duration: '0:10', createdAt: new Date(0), tags: [],
  }));
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/playlists/work' && init?.method === 'PUT') {
      stored = { ...stored, ...JSON.parse(String(init.body)) };
      return Response.json(stored);
    }
    if (url === '/v1/library/playlists' && !init?.method) return Response.json([stored]);
    throw new Error(`Unexpected playlist request: ${init?.method} ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const noOp = () => {};
  const play = vi.fn();
  const select = vi.fn();
  const onError = vi.fn();
  const render = (key: string) => act(() => root.render(
    <PlaylistDetail key={key} playlistId={collection.id} onBack={noOp} onPlaySong={play} onCreateHere={noOp}
      onReuseHere={noOp} onSelect={select} onOpenLibraryTake={noOp} currentSong={null} isPlaying={false} notify={noOp} onError={onError} />,
  ));
  const button = (direction: 'up' | 'down', title: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="Move ${direction}: ${title}"]`);
  const expectOrder = (titles: string[]) => {
    expect([...host.querySelectorAll('li[data-mcp-context]')].map(row => row.getAttribute('data-mcp-context')))
      .toEqual(titles.map(title => `song ${title}: ${title}`));
    expect(button('up', titles[0])).toBeNull();
    expect(button('down', titles[titles.length - 1])).toBeNull();
  };

  try {
    render('before');
    expectOrder(['A', 'B', 'C']);
    const up = button('up', 'B')!;
    await act(async () => {
      up.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      up.click();
    });
    reads.playlists = await loadNativePlaylists();
    render('after-up');
    expect(reads.playlists[0].songIds).toEqual(['B', 'X', 'A', 'C']);
    expectOrder(['B', 'A', 'C']);

    await act(async () => button('down', 'B')!.click());
    reads.playlists = await loadNativePlaylists();
    render('after-down');
    expect(reads.playlists[0].songIds).toEqual(['A', 'X', 'B', 'C']);
    expectOrder(['A', 'B', 'C']);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toEqual([
      ['/v1/library/playlists/work', expect.objectContaining({
        method: 'PUT', body: JSON.stringify({ name: collection.name, description, song_ids: ['B', 'X', 'A', 'C'] }),
      })],
      ['/v1/library/playlists/work', expect.objectContaining({
        method: 'PUT', body: JSON.stringify({ name: collection.name, description, song_ids: ['A', 'X', 'B', 'C'] }),
      })],
    ]);
    expect(play).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('marks the better word match only on request and restores the badge from the library read', async () => {
  const first = { id: 'first', title: 'Same title', tags: [], createdAt: new Date(0), style: '', lyrics: 'Come back home', duration: '0:10', audioUrl: '/v1/library/media/one.wav' } as Song;
  const second = { ...first, id: 'second', audioUrl: '/v1/library/media/two.wav' };
  const stored = { id: 'work', name: 'Drafts', song_ids: [first.id, second.id] };
  reads.songs = [first, second];
  reads.playlists = [{ id: 'work', name: 'Drafts', songIds: stored.song_ids }];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/lyrics/recognise') {
      return Response.json({ text: JSON.parse(String(init?.body)).song_id === 'first' ? 'come back home' : 'come home', source: 'vocals' });
    }
    if (init?.method === 'PUT') return Response.json({ preferred_song_id: 'first', changed: true });
    return Response.json([{ ...stored, preferred_song_id: 'first' }]);
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const noOp = () => {};
  const openTake = vi.fn();
  const render = (key: string) => act(() => root.render(
    <PlaylistDetail key={key} playlistId="work" onBack={noOp} onPlaySong={noOp} onCreateHere={noOp}
      onReuseHere={noOp} onSelect={noOp} onOpenLibraryTake={openTake} currentSong={null} isPlaying={false} notify={noOp} onError={noOp} />,
  ));
  const button = (label: string) => Array.from(host.querySelectorAll('button'))
    .find(element => element.textContent?.trim() === label)!;
  const row = (id: string) => host.querySelector(`[data-mcp-context="song ${id}: Same title"]`)!;
  try {
    render('before');
    await act(async () => button('Compare takes').click());
    await act(async () => button('Open in Library').click());
    expect(openTake).toHaveBeenCalledWith(reads.songs[1]);
    const [a, b] = Array.from(host.querySelectorAll('audio'));
    expect(a.muted).toBe(true);
    Object.defineProperty(a, 'readyState', { value: 1 });
    b.currentTime = 3.25;
    await act(async () => button('A').click());
    expect(a.muted).toBe(false);
    expect(b.muted).toBe(true);
    expect(a.currentTime).toBe(3.25);
    await act(async () => button('Open in Library').click());
    expect(openTake).toHaveBeenLastCalledWith(first);
    expect(button('Mark take A as preferred')).toBeUndefined();
    await act(async () => button('Compare sung words').click());
    expect(host.textContent).toContain('A: 100% · B: 67%');
    expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    await act(async () => button('Mark take A as preferred').click());
    expect(fetcher).toHaveBeenCalledWith('/v1/library/playlists/work/preferred-take', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ song_id: first.id }),
    }));
    const { loadNativePlaylists } = await import('../services/nativeLibrary');
    reads.playlists = await loadNativePlaylists();
    render('reopened');
    expect(row(first.id).textContent).toContain('Preferred take');
    expect(row(second.id).textContent).not.toContain('Preferred take');
    expect(reads.playlists[0].songIds).toEqual([first.id, second.id]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('opens the selected take’s songbook in its workspace and only removes its membership', async () => {
  const take = (id: string): Song => ({
    id, title: 'Same title', style: 'Folk', lyrics: 'Verse', coverUrl: '', duration: '0:20',
    createdAt: new Date(0), tags: [], audioUrl: `/v1/library/media/${id}`,
    generationParams: { abc: id === 'first'
      ? 'X:1\nM:4/4\nL:1/4\nK:C\n"C"C D E G|\nw:Or-i-gi-nal'
      : 'X:1\nM:4/4\nL:1/4\nK:D\n"D"D E F A|\nw:Dif-fer-ent take' },
  });
  const source = take('first');
  const duplicate = take('second');
  reads.songs = [source, duplicate];
  reads.playlists = [{ id: 'work', name: 'Song workspace', songIds: [source.id] } as Playlist];
  const create = vi.fn();
  const reuseHere = vi.fn();
  const globalReuse = vi.fn();
  const removeFromLibrary = vi.fn();
  const onError = vi.fn();
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    return Response.json({ id: 'work', name: 'Song workspace', song_ids: request.song_ids });
  });
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function Workspace() {
    const [selected, select] = useState<Song | null>(null);
    return (
      <SongActionsProvider value={{ reusePrompt: globalReuse, remove: removeFromLibrary }}>
        <PlaylistDetail playlistId="work" onBack={() => {}} onPlaySong={() => {}} onSelect={select} onOpenLibraryTake={select}
          onCreateHere={create} onReuseHere={reuseHere} currentSong={null} isPlaying={false}
          notify={() => {}} onError={onError} />
        <RightSidebar song={selected} onUnlike={() => undefined} onRate={() => undefined} />
      </SongActionsProvider>
    );
  }
  const render = () => act(() => root.render(<Workspace />));
  const exactButton = (label: string) => [...node.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!;
  const click = (button: HTMLButtonElement) => act(async () => button.click());
  const row = (song: Song) => node.querySelector(`[data-mcp-context="song ${song.id}: ${song.title}"]`)!;

  try {
    render();
    await click(exactButton('create'));
    expect(create).toHaveBeenCalledOnce();
    await click(exactButton('addSongs'));
    await click(exactButton('add'));
    expect(reads.playlists[0].songIds).toEqual([source.id, duplicate.id]);
    render();
    await click(row(duplicate).querySelector('button[aria-label="moreActions"]')!);
    await click(exactButton('reusePrompt'));
    expect(reuseHere).toHaveBeenCalledWith(duplicate);
    expect(globalReuse).not.toHaveBeenCalled();

    await click(row(duplicate).querySelector('button[aria-label="songDetails"]')!);
    await click(exactButton('Songbook'));
    const sheet = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="Songbook"]')!;
    expect(sheet().open).toBe(true);
    expect(sheet().querySelector('strong')?.textContent).toBe('D');
    expect(sheet().textContent).toContain('Dif-');
    await click(sheet().querySelector('button[aria-label="Close songbook"]')!);

    await click(row(duplicate).querySelector('button[aria-label="removeFromPlaylist"]')!);
    render();
    expect(row(duplicate)).toBeNull();
    await click(row(source).querySelector('button[aria-label="songDetails"]')!);
    await click(exactButton('Songbook'));
    expect(sheet().querySelector('strong')?.textContent).toBe('C');
    expect(sheet().textContent).toContain('Or-');
    expect(sheet().textContent).not.toContain('Dif-');
    expect(reads.playlists[0].songIds).toEqual([source.id]);
    expect(reads.songs.map(song => song.audioUrl)).toEqual([source.audioUrl, duplicate.audioUrl]);
    expect(removeFromLibrary).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith('/v1/library/')).map(([url, init]) => [url, init?.method])).toEqual([
      ['/v1/library/playlists/work', 'PUT'], ['/v1/library/playlists/work', 'PUT'],
    ]);
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['playlist', 'album'] as const)('moves %s songs by click and preserves hidden membership after reopening', async (kind) => {
  const { encodeCollectionDescription, loadNativePlaylists } = await import('../services/nativeLibrary');
  reads.songs = ['A', 'B', 'C'].map((id): Song => ({
    id, title: id, style: '', lyrics: '', coverUrl: '', duration: '0:10', createdAt: new Date(0), tags: [],
  }));
  const stored = { id: 'work', name: 'Drafts', description: encodeCollectionDescription({ kind }), song_ids: ['A', 'X', 'B', 'C'] };
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/playlists/work' && init?.method === 'PUT') {
      stored.song_ids = JSON.parse(String(init.body)).song_ids;
      return Response.json(stored);
    }
    if (url === '/v1/library/playlists' && init === undefined) return Response.json([stored]);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const noOp = () => {};
  const onPlaySong = vi.fn();
  const onSelect = vi.fn();
  const onError = vi.fn();
  const reopen = async (key: string) => {
    reads.playlists = await loadNativePlaylists();
    act(() => root.render(
      <PlaylistDetail key={key} playlistId="work" onBack={noOp} onPlaySong={onPlaySong} onCreateHere={noOp}
        onReuseHere={noOp} onSelect={onSelect} onOpenLibraryTake={noOp} currentSong={null} isPlaying={false} notify={noOp} onError={onError} />,
    ));
  };
  const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const visibleRows = () => Array.from(host.querySelectorAll('li[data-mcp-context]'), row => row.getAttribute('data-mcp-context'));

  try {
    await reopen('before');
    expect(visibleRows()).toEqual(['song A: A', 'song B: B', 'song C: C']);
    expect(button('Move up: A')).toBeNull();
    expect(button('Move down: C')).toBeNull();
    expect(button('Move down: A')?.textContent).toBe('Down');
    expect(button('Move up: C')?.textContent).toBe('Up');

    const up = button('Move up: B')!;
    await act(async () => {
      up.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      up.click();
    });
    await reopen('after-up');
    expect(reads.playlists[0].songIds).toEqual(['B', 'X', 'A', 'C']);
    expect(visibleRows()).toEqual(['song B: B', 'song A: A', 'song C: C']);
    expect(button('Move up: B')).toBeNull();

    await act(async () => button('Move down: B')!.click());
    await reopen('after-down');
    expect(reads.playlists[0].songIds).toEqual(['A', 'X', 'B', 'C']);
    expect(visibleRows()).toEqual(['song A: A', 'song B: B', 'song C: C']);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toEqual(
      [['B', 'X', 'A', 'C'], ['A', 'X', 'B', 'C']].map(song_ids => [
        '/v1/library/playlists/work', expect.objectContaining({
          method: 'PUT', body: JSON.stringify({ name: stored.name, description: stored.description, song_ids }),
        }),
      ]),
    );
    expect(onSelect).not.toHaveBeenCalled();
    expect(onPlaySong).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
