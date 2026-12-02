import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSongReactions } from '../App';
import { translations } from '../i18n/translations';
import { API_BASE } from './apiBase';
import type { NativeLibrarySong } from '../types';
import { mapNativeLibrarySong, setNativeSongLiked, setNativeSongRating, trashNativeSongs } from './nativeLibrary';
import { librarySongsNow, queryClient, useLibrarySongs } from './studioQueries';

const nativeSong: NativeLibrarySong = {
  id: 'song/id',
  title: 'Native track',
  caption: '',
  lyrics: '',
  engine_id: 'native-engine',
  created_at: '1',
};

describe('song reactions in the library cache', () => {
  const library = { queryKey: ['library', 'songs'], exact: true };
  let root: Root | undefined;

  async function mountReactions(records: NativeLibrarySong[]) {
    queryClient.setQueryData(library.queryKey, records.map(mapNativeLibrarySong));
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const notify = vi.fn<Parameters<typeof useSongReactions>[1]>();
    let actions!: ReturnType<typeof useSongReactions>;
    function Reactions() {
      useLibrarySongs();
      actions = useSongReactions(key => translations.en[key] ?? key, notify);
      return null;
    }
    root = createRoot(document.createElement('div'));
    await act(() => root!.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Reactions))));
    return { actions, notify };
  }

  function pendingResponse() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>(finish => { resolve = finish; });
    return { promise, resolve };
  }

  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['before', 'after'])('refetches when the overlapping read resolves %s the write response', async order => {
    const unliked = { ...nativeSong, metadata: { liked: false } };
    const liked = { ...nativeSong, metadata: { liked: true, liked_at: '10' } };
    const overlapping = pendingResponse();
    const put = pendingResponse();
    const read = vi.fn()
      .mockReturnValueOnce(overlapping.promise)
      .mockImplementation(async () => Response.json([unliked]));
    vi.stubGlobal('fetch', vi.fn((url: string) => url.endsWith('/liked') ? put.promise : read()));
    const { actions } = await mountReactions([unliked]);
    let save!: Promise<void>;
    let firstRead!: Promise<void>;
    await act(async () => {
      firstRead = queryClient.refetchQueries(library);
      save = actions.setSongLiked(nativeSong.id, true);
    });
    expect(librarySongsNow()?.[0].liked).toBe(true);

    const finishRead = () => act(async () => {
      overlapping.resolve(Response.json([unliked]));
      await firstRead;
    });
    const finishWrite = () => act(async () => {
      put.resolve(Response.json(liked));
      await save;
    });
    if (order === 'before') {
      await finishRead();
      expect(librarySongsNow()?.[0].liked).toBe(true);
      await finishWrite();
    } else {
      await finishWrite();
      await finishRead();
    }

    await act(async () => {
      await vi.waitFor(() => {
        expect(read).toHaveBeenCalledTimes(2);
        expect(librarySongsNow()?.[0].liked).toBe(false);
      });
    });
  });

  it('keeps Undo usable while a stale library read is being reconciled', async () => {
    const liked = { ...nativeSong, metadata: { liked: true, liked_at: '10' } };
    const unliked = { ...nativeSong, metadata: {} };
    const overlapping = pendingResponse();
    const fresh = pendingResponse();
    let stored: NativeLibrarySong = liked;
    const read = vi.fn()
      .mockReturnValueOnce(overlapping.promise)
      .mockReturnValueOnce(fresh.promise)
      .mockImplementation(async () => Response.json([stored]));
    const write = vi.fn(async (body: string) => {
      stored = JSON.parse(body).liked ? liked : unliked;
      return Response.json(stored);
    });
    vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
      url.endsWith('/liked') ? write(String(options?.body)) : read());
    const { actions, notify } = await mountReactions([liked]);
    let firstRead!: Promise<void>;
    await act(async () => {
      firstRead = queryClient.refetchQueries(library);
      actions.unlikeSongs([nativeSong.id]);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    await act(async () => {
      overlapping.resolve(Response.json([liked]));
      await firstRead;
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(librarySongsNow()?.[0].liked).toBe(false);
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith(JSON.stringify({ liked: true, liked_at: '10' })));
      fresh.resolve(Response.json([unliked]));
      await vi.waitFor(() => {
        expect(queryClient.isFetching(library)).toBe(0);
        expect(librarySongsNow()?.[0].likedAt).toEqual(new Date(10000));
      });
    });
  });

  it.each([true, false])('retries a failed rating only if the reaction is unchanged (agent edit: %s)', async agentEdited => {
    const original = { ...nativeSong, metadata: { liked: true, liked_at: '10', rating: 1 } };
    const rated = { ...original, metadata: { ...original.metadata, rating: 2 } };
    const fromAgent = { ...original, metadata: { ...original.metadata, rating: 5 } };
    const write = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockImplementation(async () => Response.json(rated));
    vi.stubGlobal('fetch', async (url: string) => url.endsWith('/rating') ? write() : Response.json([fromAgent]));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    await act(async () => {
      actions.setSongRating(nativeSong.id, 2);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    expect(librarySongsNow()?.[0].rating).toBe(1);
    if (agentEdited) {
      await act(async () => { await queryClient.refetchQueries(library); });
      expect(librarySongsNow()?.[0].rating).toBe(5);
    }
    await act(async () => { notify.mock.lastCall?.[2]?.onClick(); });
    expect(write).toHaveBeenCalledTimes(agentEdited ? 1 : 2);
    expect(librarySongsNow()?.[0].rating).toBe(agentEdited ? 5 : 2);
  });

  it('retries every still-current failed Undo without resending the likes that were restored', async () => {
    const ids = ['first', 'second', 'changed', 'like-failed'];
    const records = ids.map(id => ({ ...nativeSong, id, metadata: { liked: true, liked_at: '10', rating: 3 } }));
    const stored = new Map<string, NativeLibrarySong>(records.map(song => [song.id, song]));
    const failedOnce = new Set<string>();
    const request = vi.fn(async (url: string, options: RequestInit) => {
      const [, , , , id, field] = url.split('/');
      const song = stored.get(id)!;
      const body = JSON.parse(String(options.body));
      const restoringLike = field === 'liked' && body.liked;
      const failFirstAttempt = id === 'like-failed' ? restoringLike : field === 'rating';
      if (failFirstAttempt && !failedOnce.has(url)) {
        failedOnce.add(url);
        return new Response(null, { status: 500 });
      }
      const metadata = field === 'rating' ? { ...song.metadata, rating: body.rating }
        : body.liked ? { liked: true, liked_at: body.liked_at } : { liked: false };
      const next = { ...song, metadata };
      stored.set(id, next);
      return Response.json(next);
    });
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions(records);
    await act(async () => {
      actions.unlikeSongs(ids);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    expect(notify.mock.lastCall?.[0]).toBe('Removed from liked songs: 4');
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    });
    expect(notify.mock.lastCall?.[0]).toBe('Could not fully restore to liked songs: 4.');
    const retry = notify.mock.lastCall?.[2];
    expect(retry?.label).toBe('Retry');

    await act(async () => {
      actions.setSongRating('changed', 5);
      await vi.waitFor(() => expect(stored.get('changed')?.metadata?.rating).toBe(5));
    });
    request.mockClear();
    await act(async () => {
      retry?.onClick();
      await vi.waitFor(() => {
        for (const id of ['first', 'second', 'like-failed']) {
          expect(stored.get(id)?.metadata).toEqual({ liked: true, liked_at: '10', rating: 3 });
          expect(librarySongsNow()?.find(song => song.id === id)).toMatchObject({
            liked: true, likedAt: new Date(10000), rating: 3,
          });
        }
      });
    });
    const calls = request.mock.calls.map(([url, options]) => [url, JSON.parse(String(options.body))]);
    expect(calls).toEqual([
      ['/v1/library/songs/first/rating', { rating: 3 }],
      ['/v1/library/songs/second/rating', { rating: 3 }],
      ['/v1/library/songs/like-failed/liked', { liked: true, liked_at: '10' }],
      ['/v1/library/songs/like-failed/rating', { rating: 3 }],
    ]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(stored.get('changed')?.metadata?.rating).toBe(5);
  });
});

describe('mapNativeLibrarySong', () => {
  it.each(['1234', '0', '00', '+00'])('preserves a like at %s without inventing a rating', likedAt => {
    const song = mapNativeLibrarySong({ ...nativeSong, metadata: { liked: true, liked_at: likedAt } });
    expect(song.liked).toBe(true);
    expect(song.likedAt).toEqual(new Date(Number(likedAt) * 1000));
    expect(song.rating).toBeUndefined();
  });

  it.each([1, 2, 3, 4, 5])('maps stored rating %s', rating => {
    expect(mapNativeLibrarySong({ ...nativeSong, metadata: { liked: true, rating } }).rating).toBe(rating);
  });

  it.each([0, 6, 2.5, '5', true, null])('ignores invalid rating %s', rating => {
    expect(mapNativeLibrarySong({ ...nativeSong, metadata: { liked: true, rating } }).rating).toBeUndefined();
  });

  it('leaves the rating unset without metadata', () => {
    expect(mapNativeLibrarySong(nativeSong).rating).toBeUndefined();
    expect(mapNativeLibrarySong({ ...nativeSong, metadata: null }).rating).toBeUndefined();
  });

  it('uses the native media route only when the library record has audio', () => {
    const withAudio = mapNativeLibrarySong({
      id: 'song id/with space',
      title: 'Native track',
      audio_path: 'outputs/native-track.mp3',
      caption: 'warm synthpop',
      lyrics: 'one line',
      metadata: {},
      generation_settings: {},
      engine_id: 'native-engine',
      profile_id: 'recommended',
      replay_request: { caption: 'warm synthpop' },
      audio_codes: [1, 2, 3],
      created_at: '1',
    });
    const withoutAudio = mapNativeLibrarySong({
      id: 'silent-song',
      title: 'No audio yet',
      audio_path: null,
      caption: '',
      lyrics: '',
      metadata: {},
      generation_settings: {},
      engine_id: 'native-engine',
      created_at: '1',
    });

    expect(withAudio.audioUrl).toBe(`${API_BASE}/v1/library/media/song%20id%2Fwith%20space`);
    const switched = mapNativeLibrarySong({
      id: 'a', title: 'A', audio_path: 'a.wav', caption: '', lyrics: '', engine_id: 'e', created_at: '1', updated_at: '7',
      metadata: { active_version: 'v1', audio_versions: [{ id: 'v1', label: 'Mastered', created_at: '7' }] },
    });
    // a switched version changes the address, so the browser fetches it again
    expect(switched.audioUrl).toBe(`${API_BASE}/v1/library/media/a?v=7`);
    expect(switched.activeVersion).toBe('v1');
    expect(switched.audioVersions?.[0].label).toBe('Mastered');
    expect(withAudio.nativeReplayAvailable).toBe(true);
    expect(withoutAudio.audioUrl).toBeUndefined();
    expect(withoutAudio.nativeReplayAvailable).toBe(false);
  });
});

it('writes rating changes and restores a like at its original epoch timestamp', async () => {
  const request = vi.fn(async (path: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const metadata = path.endsWith('/rating')
      ? { liked: true, rating: body.rating }
      : { liked: body.liked, liked_at: body.liked_at };
    return Response.json({ ...nativeSong, metadata });
  });
  vi.stubGlobal('fetch', request);
  try {
    expect((await setNativeSongRating(nativeSong.id, 4)).rating).toBe(4);
    expect((await setNativeSongRating(nativeSong.id, null)).rating).toBeUndefined();
    expect((await setNativeSongLiked(nativeSong.id, true)).liked).toBe(true);
    expect((await setNativeSongLiked(nativeSong.id, true, new Date(1234500))).likedAt).toEqual(new Date(1234000));
    expect((await setNativeSongLiked(nativeSong.id, false)).liked).toBe(false);
    expect(request.mock.calls.map(([path, options]) => [path, options.method, options.headers, JSON.parse(String(options.body))])).toEqual([
      ['/v1/library/songs/song%2Fid/rating', 'PUT', { 'Content-Type': 'application/json' }, { rating: 4 }],
      ['/v1/library/songs/song%2Fid/rating', 'PUT', { 'Content-Type': 'application/json' }, { rating: null }],
      ['/v1/library/songs/song%2Fid/liked', 'PUT', { 'Content-Type': 'application/json' }, { liked: true }],
      ['/v1/library/songs/song%2Fid/liked', 'PUT', { 'Content-Type': 'application/json' }, { liked: true, liked_at: '1234' }],
      ['/v1/library/songs/song%2Fid/liked', 'PUT', { 'Content-Type': 'application/json' }, { liked: false }],
    ]);
    request.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await expect(setNativeSongRating(nativeSong.id, 0)).rejects.toThrow('Native rating failed (400)');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('undoes the original group once and keeps independently selected takes separate', async () => {
  const calls = vi.fn(async (url: string) => Response.json({
    moved_ids: url.endsWith('/original') ? ['original', 'stem', 'hidden-stem'] : ['cover'],
  }));
  vi.stubGlobal('fetch', calls);
  try {
    const moved = await trashNativeSongs([
      { id: 'stem', derived: { from: 'original', fromTitle: 'Original', tool: 'stems' } },
      { id: 'original' },
      { id: 'cover', derived: { from: 'original', fromTitle: 'Original', tool: 'cover' } },
    ]);
    expect(calls.mock.calls.map(([path]) => path)).toEqual([
      '/v1/library/songs/original', '/v1/library/songs/cover',
    ]);
    expect(moved.removed).toEqual(new Set(['original', 'stem', 'hidden-stem', 'cover']));
    expect(moved.restore).toEqual(['original', 'cover']);
    expect(moved.failed).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});
