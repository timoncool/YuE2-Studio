import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSongReactions } from '../App';
import { translations } from '../i18n/translations';
import { API_BASE } from './apiBase';
import type { NativeLibrarySong } from '../types';
import { mapNativeLibrarySong, setNativeSongLiked, setNativeSongRating, trashNativeSongs, type NativeSongReaction } from './nativeLibrary';
import { librarySongsNow, queryClient, useLibrarySongs } from './studioQueries';
import { deleteTrashedSong, emptyTrash, eraseTrashedSong, RecycleBinRefusal } from './nativeLibrary';

const nativeSong: NativeLibrarySong = {
  id: 'song/id',
  title: 'Native track',
  caption: '',
  lyrics: '',
  engine_id: 'native-engine',
  created_at: '1',
};

describe('single trash entry deletion', () => {
  const entry = { song: mapNativeLibrarySong(nativeSong), with: 0, trashedAt: new Date(42000), goneAt: new Date(90000) };
  const refusal = "the system's recycle bin did not take these files, so the song stays in the studio's bin: locked";

  afterEach(() => { vi.unstubAllGlobals(); });

  it('distinguishes the single DELETE refusal without losing the original error text', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: refusal }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ error: refusal }, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ error: 'other ' + refusal }, { status: 409 }))
      .mockRejectedValueOnce(new TypeError(refusal))
      .mockResolvedValueOnce(Response.json({ error: refusal }, { status: 409 }));
    vi.stubGlobal('fetch', request);
    const rejected = deleteTrashedSong(nativeSong.id);
    await expect(rejected).rejects.toBeInstanceOf(RecycleBinRefusal);
    await expect(rejected).rejects.toThrow(refusal);
    for (const operation of [deleteTrashedSong, deleteTrashedSong, deleteTrashedSong, emptyTrash]) {
      const failed = operation(nativeSong.id);
      await expect(failed).rejects.not.toBeInstanceOf(RecycleBinRefusal);
      await expect(failed).rejects.toThrow(refusal);
    }
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('posts only the confirmed id and trash timestamp and requires explicit HTTP and deletion success', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ deleted: true }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ deleted: false, error: 'still there' }))
      .mockResolvedValueOnce(Response.json({ deleted: 'true' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ deleted: true }));
    vi.stubGlobal('fetch', request);
    await expect(eraseTrashedSong(entry)).rejects.toThrow('409');
    await expect(eraseTrashedSong(entry)).rejects.toThrow('still there');
    await expect(eraseTrashedSong(entry)).rejects.toMatchObject({ reason: 'unconfirmed' });
    await expect(eraseTrashedSong(entry)).rejects.toMatchObject({ reason: 'unconfirmed' });
    await expect(eraseTrashedSong(entry)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(Array(5).fill(['/v1/library/trash/song%2Fid/erase', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm_id: nativeSong.id, trashed_at: 42 }),
    }]));
  });

  it('rejects invalid identifiers, timestamps and groups before sending', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    for (const id of ['', '  ', '.', '..']) {
      await expect(eraseTrashedSong({ ...entry, song: { ...entry.song, id } })).rejects.toThrow();
    }
    for (const time of [0, -1000, 1001, NaN]) {
      await expect(eraseTrashedSong({ ...entry, trashedAt: new Date(time) })).rejects.toThrow();
    }
    await expect(eraseTrashedSong({ ...entry, with: 1 })).rejects.toMatchObject({ reason: 'invalidEntry' });
    expect(request).not.toHaveBeenCalled();
  });
});

it('recovers a catalogue song duration without copying replay-only fields', () => {
  const song = mapNativeLibrarySong({ ...nativeSong, engine_id: 'recipe-v1',
    generation_settings: { recipe: { title: 'Orchid' } },
    replay_request: { duration_seconds: 147, tokens: 'not reusable' } });
  expect(song.generationParams).toEqual({ recipe: { title: 'Orchid' }, duration_seconds: 147 });
});

describe.each(['acemusic-cpp', 'hotstep', 'audio.cpp'])('%s Flash plan duration', engine_id => {
  const recipe = { family: 'ace_music', fields: [
    { key: 'duration_mode', type: 'select', options: ['target', 'limit'] },
    { key: 'auto_duration', type: 'boolean' },
  ] };
  const record = { ...nativeSong, engine_id, metadata: { duration_seconds: 97 },
    replay_request: { duration_seconds: 115, music_tokens: 'not reusable' } };

  describe.each([{ duration_mode: 'target' }, { duration_mode: 'limit' }, { auto_duration: true }])(
    'with parameters %j', parameters => {
      it.each([{}, { duration_seconds: 0 }, { duration_seconds: 'invalid' },
        { duration_seconds: 180 }, { duration_seconds: 97 }])('preserves the original timing %j', timing => {
        const settings = Object.freeze({ recipe, parameters, ...timing });
        const song = mapNativeLibrarySong({ ...record, generation_settings: settings });
        expect(song.generationParams).toEqual(settings);
        expect(song).toMatchObject({ durationSeconds: 97, duration: '1:37' });
        expect(mapNativeLibrarySong({ ...record, generation_settings: settings, replay_request: null })
          .generationParams).toEqual(settings);
      });
    });

  it.each([{ fields: [] }, { fields: [null, { key: 'duration_mode', type: 'text' }] }, { fields: 'invalid' }])(
    'keeps replay then recording precedence without declared controls (%j)', ({ fields }) => {
      const settings = { recipe: { ...recipe, fields }, parameters: { duration_mode: 'target', auto_duration: true } };
      const legacy = { ...record, generation_settings: settings };
      expect(mapNativeLibrarySong(legacy).generationParams).toEqual({ ...settings, duration_seconds: 115 });
      expect(mapNativeLibrarySong({ ...legacy, replay_request: null }).generationParams)
        .toEqual({ ...settings, duration_seconds: 97 });
    });
});

describe('song reactions in the library cache', () => {
  const library = { queryKey: ['library', 'songs'], exact: true };
  const emptyReaction = { liked: false, liked_at: null, rating: null, revision: 'unlike' };
  let root: Root | undefined;

  function storedReaction(song: NativeLibrarySong): NativeSongReaction {
    return {
      liked: song.metadata?.liked === true,
      liked_at: (song.metadata?.liked_at as string | undefined) ?? null,
      rating: (song.metadata?.rating as number | undefined) ?? null,
      revision: (song.metadata?.reaction_revision as string | undefined) ?? null,
    };
  }

  function conflict(song: NativeLibrarySong) {
    return Response.json({ code: 'reaction_conflict', current_reaction: storedReaction(song) }, { status: 409 });
  }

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
    const unliked = { ...nativeSong, metadata: { reaction_revision: 'unlike' } };
    const overlapping = pendingResponse();
    const fresh = pendingResponse();
    let stored: NativeLibrarySong = liked;
    const read = vi.fn()
      .mockReturnValueOnce(overlapping.promise)
      .mockReturnValueOnce(fresh.promise)
      .mockImplementation(async () => Response.json([stored]));
    const write = vi.fn(async (body: { liked: boolean }) => {
      const previous_reaction = storedReaction(stored);
      stored = body.liked ? liked : unliked;
      return Response.json(body.liked ? stored : { song: stored, previous_reaction });
    });
    vi.stubGlobal('fetch', (url: string, options?: RequestInit) =>
      url.endsWith('/liked') ? write(JSON.parse(String(options?.body))) : read());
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
      await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith({
        liked: true, liked_at: '10', rating: null, expected_reaction: emptyReaction,
      }));
      fresh.resolve(Response.json([unliked]));
      await vi.waitFor(() => {
        expect(queryClient.isFetching(library)).toBe(0);
        expect(librarySongsNow()?.[0].likedAt).toEqual(new Date(10000));
      });
    });
  });

  it.each([
    { agentEdit: 'changed', stamp: '8640000000001', likedAt: undefined },
    { agentEdit: 'cycled', stamp: '8640000000001', likedAt: undefined },
    { agentEdit: 'none', stamp: '8640000000001', likedAt: undefined },
    { agentEdit: 'none', stamp: '2026-12-01', likedAt: new Date('2026-12-01') },
    { agentEdit: 'none', stamp: '2026-12-01T12:00:00', likedAt: new Date(2026, 11, 1, 12) },
  ])('undoes the actual server reaction (agent edit: $agentEdit, timestamp: $stamp)', async ({ agentEdit, stamp, likedAt }) => {
    const original = { ...nativeSong, metadata: { liked: true, liked_at: stamp, rating: 3, reaction_revision: 'cached' } };
    const unliked = { ...nativeSong, metadata: { reaction_revision: 'unlike' } };
    const fromAgent = { ...original, metadata: { liked: true, liked_at: '20', rating: 5, reaction_revision: 'agent-like' } };
    const cycled = { ...unliked, metadata: { reaction_revision: 'agent-unlike' } };
    let stored: NativeLibrarySong = { ...original, metadata: { ...original.metadata, rating: 5, reaction_revision: 'before-unlike' } };
    const request = vi.fn(async (_url: string, options: RequestInit) => {
      const { include_previous, expected_reaction, ...desired } = JSON.parse(String(options.body));
      const previous_reaction = storedReaction(stored);
      if (include_previous) {
        stored = unliked;
        return Response.json({ song: stored, previous_reaction });
      }
      if (previous_reaction.liked !== expected_reaction.liked
          || previous_reaction.liked_at !== expected_reaction.liked_at
          || previous_reaction.rating !== expected_reaction.rating
          || previous_reaction.revision !== expected_reaction.revision) return conflict(stored);
      stored = { ...original, metadata: { ...desired, reaction_revision: 'restored' } };
      return Response.json(stored);
    });
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    expect(librarySongsNow()?.[0]).toMatchObject({ likedAt, likedAtRaw: stamp, rating: 3 });
    await act(async () => {
      actions.unlikeSongs([nativeSong.id, nativeSong.id]);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    if (agentEdit === 'changed') stored = fromAgent;
    if (agentEdit === 'cycled') stored = cycled;
    expect(librarySongsNow()?.[0].liked).toBe(false);
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => {
        if (agentEdit === 'none') expect(stored.metadata?.reaction_revision).toBe('restored');
        else expect(notify).toHaveBeenCalledTimes(2);
      });
    });
    expect(request.mock.calls.map(([, options]) => JSON.parse(String(options.body)))).toEqual([
      { liked: false, include_previous: true },
      { liked: true, liked_at: stamp, rating: 5, expected_reaction: emptyReaction },
    ]);
    if (agentEdit === 'none') {
      expect(notify).toHaveBeenCalledTimes(1);
      expect(stored.metadata).toEqual({ liked: true, liked_at: stamp, rating: 5, reaction_revision: 'restored' });
      expect(librarySongsNow()?.[0]).toMatchObject({ liked: true, likedAt, likedAtRaw: stamp, rating: 5, reactionRevision: 'restored' });
    } else {
      expect(notify.mock.lastCall).toEqual(['Could not fully restore to liked songs: 1.', 'error', undefined]);
      const current = agentEdit === 'changed' ? fromAgent : cycled;
      expect(stored).toEqual(current);
      expect(librarySongsNow()?.[0]).toMatchObject(mapNativeLibrarySong(current));
    }
  });

  it.each(['changed', 'cycled', 'none'])('retries a failed rating only if the stored reaction is unchanged (agent edit: %s)', async agentEdit => {
    const original = { ...nativeSong, metadata: { liked: true, liked_at: '10', rating: 1, reaction_revision: 'before' } };
    const rated = { ...original, metadata: { ...original.metadata, rating: 2, reaction_revision: 'rated' } };
    const fromAgent = { ...original, metadata: { ...original.metadata, rating: agentEdit === 'cycled' ? 1 : 5, reaction_revision: 'agent' } };
    let stored = original;
    const write = vi.fn<(body: { rating: number; expected_reaction?: NativeSongReaction }) => Promise<Response>>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockImplementation(async ({ expected_reaction }) => {
        const current = storedReaction(stored);
        if (!expected_reaction || expected_reaction.rating !== current.rating
            || expected_reaction.revision !== current.revision) return conflict(stored);
        stored = rated;
        return Response.json(stored);
      });
    vi.stubGlobal('fetch', (_url: string, options: RequestInit) => write(JSON.parse(String(options.body))));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    await act(async () => {
      actions.setSongRating(nativeSong.id, 2);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    expect(librarySongsNow()?.[0].rating).toBe(1);
    if (agentEdit !== 'none') stored = fromAgent;
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => {
        if (agentEdit !== 'none') expect(notify).toHaveBeenCalledTimes(2);
        else expect(stored.metadata.rating).toBe(2);
      });
    });
    expect(write.mock.calls).toEqual([
      [{ rating: 2 }],
      [{ rating: 2, expected_reaction: storedReaction(original) }],
    ]);
    const current = agentEdit === 'none' ? rated : fromAgent;
    expect(stored).toEqual(current);
    expect(librarySongsNow()?.[0]).toMatchObject(mapNativeLibrarySong(current));
    if (agentEdit !== 'none') expect(notify.mock.lastCall).toEqual(['Could not save the rating.', 'error', undefined]);
  });

  it.each([2, null])('resolves a rating Retry for %s when the server saved the write but the response was lost', async rating => {
    const original = { ...nativeSong, metadata: { liked: true, liked_at: '10', rating: 1, reaction_revision: 'before' } };
    const saved = { ...original, metadata: { ...original.metadata, rating, reaction_revision: 'saved' } };
    let stored: NativeLibrarySong = original;
    const write = vi.fn<(body: unknown) => Promise<Response>>()
      .mockImplementationOnce(async () => {
        stored = saved;
        throw new TypeError('Failed to fetch');
      })
      .mockImplementation(async () => conflict(stored));
    vi.stubGlobal('fetch', (_url: string, options: RequestInit) => write(JSON.parse(String(options.body))));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    await act(async () => {
      actions.setSongRating(nativeSong.id, rating);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    const retry = notify.mock.lastCall?.[2];
    expect(retry?.label).toBe('Retry');
    await act(async () => {
      retry?.onClick();
      await vi.waitFor(() => expect(librarySongsNow()?.[0].reactionRevision).toBe('saved'));
    });
    expect(write.mock.calls).toEqual([
      [{ rating }],
      [{ rating, expected_reaction: storedReaction(original) }],
    ]);
    expect(librarySongsNow()?.[0]).toMatchObject({ liked: true, rating: rating ?? undefined });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('reconciles an Undo after its response was lost (timestamp edited: %s)', async timestampEdited => {
    const stamp = '8640000000001';
    const original = { ...nativeSong, metadata: { liked: true, liked_at: stamp, rating: 3 } };
    let stored: NativeLibrarySong = original;
    const write = vi.fn<(body: unknown) => Promise<Response>>()
      .mockImplementationOnce(async () => {
        const previous_reaction = storedReaction(stored);
        stored = { ...nativeSong, metadata: { reaction_revision: 'unlike' } };
        return Response.json({ song: stored, previous_reaction });
      })
      .mockImplementationOnce(async () => {
        stored = { ...original, metadata: { ...original.metadata, reaction_revision: 'restored' } };
        throw new TypeError('Failed to fetch');
      })
      .mockImplementation(async () => conflict(stored));
    vi.stubGlobal('fetch', (_url: string, options: RequestInit) => write(JSON.parse(String(options.body))));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    await act(async () => {
      actions.unlikeSongs([nativeSong.id]);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    });
    const retry = notify.mock.lastCall?.[2];
    expect(retry?.label).toBe('Retry');
    if (timestampEdited) {
      stored = { ...original, metadata: { ...original.metadata, liked_at: `+${stamp}`, reaction_revision: 'agent' } };
    }
    const current = mapNativeLibrarySong(stored);
    await act(async () => {
      retry?.onClick();
      await vi.waitFor(() => expect(librarySongsNow()?.[0].reactionRevision).toBe(current.reactionRevision));
    });

    const undo = { liked: true, liked_at: stamp, rating: 3, expected_reaction: emptyReaction };
    expect(write.mock.calls).toEqual([[{ liked: false, include_previous: true }], [undo], [undo]]);
    expect(librarySongsNow()?.[0]).toMatchObject(current);
    expect(notify).toHaveBeenCalledTimes(timestampEdited ? 3 : 2);
    if (timestampEdited) {
      expect(notify.mock.lastCall).toEqual(['Could not fully restore to liked songs: 1.', 'error', undefined]);
    }
  });

  it('retries still-current failed Undo requests without resending successful or missing restores', async () => {
    const ids = ['first', 'second', 'changed', 'restored', 'deleted'];
    const records = ids.map(id => ({ ...nativeSong, id, metadata: { liked: true, liked_at: '10', rating: 3 } }));
    const stored = new Map<string, NativeLibrarySong>(records.map(song => [song.id, song]));
    const failedOnce = new Set<string>();
    const request = vi.fn(async (url: string, options: RequestInit) => {
      const [, , , , id, field] = url.split('/');
      const song = stored.get(id);
      if (!song) return new Response(null, { status: 404 });
      const body = JSON.parse(String(options.body));
      if (body.expected_reaction && id !== 'restored' && !failedOnce.has(url)) {
        failedOnce.add(url);
        return new Response(null, { status: 500 });
      }
      const metadata = field === 'rating' ? { ...song.metadata, rating: body.rating, reaction_revision: 'rated' }
        : body.liked ? { liked: true, liked_at: body.liked_at, rating: body.rating, reaction_revision: 'restored' }
          : { liked: false, reaction_revision: 'unlike' };
      const next = { ...song, metadata };
      stored.set(id, next);
      return Response.json(body.include_previous ? { song: next, previous_reaction: storedReaction(song) } : next);
    });
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions(records);
    await act(async () => {
      actions.unlikeSongs(ids);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    expect(notify.mock.lastCall?.[0]).toBe('Removed from liked songs: 5');
    stored.delete('deleted');
    await act(async () => {
      queryClient.setQueryData(library.queryKey, [...stored.values()].map(mapNativeLibrarySong));
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    });
    expect(notify.mock.lastCall?.[0]).toBe('Could not fully restore to liked songs: 4.');
    expect(request).toHaveBeenCalledWith('/v1/library/songs/deleted/liked', expect.objectContaining({
      body: JSON.stringify({ liked: true, liked_at: '10', rating: 3, expected_reaction: emptyReaction }),
    }));
    expect(stored.get('first')?.metadata).toEqual({ liked: false, reaction_revision: 'unlike' });
    expect(stored.get('restored')?.metadata).toEqual({ liked: true, liked_at: '10', rating: 3, reaction_revision: 'restored' });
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
        for (const id of ['first', 'second']) {
          expect(stored.get(id)?.metadata).toEqual({ liked: true, liked_at: '10', rating: 3, reaction_revision: 'restored' });
          expect(librarySongsNow()?.find(song => song.id === id)).toMatchObject({
            liked: true, likedAt: new Date(10000), rating: 3,
          });
        }
      });
    });
    const calls = request.mock.calls.map(([url, options]) => [url, JSON.parse(String(options.body))]);
    expect(calls).toEqual([
      ['/v1/library/songs/first/liked', { liked: true, liked_at: '10', rating: 3, expected_reaction: emptyReaction }],
      ['/v1/library/songs/second/liked', { liked: true, liked_at: '10', rating: 3, expected_reaction: emptyReaction }],
    ]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(stored.get('changed')?.metadata?.rating).toBe(5);
  });

  it('does not offer Retry when every Undo target is missing', async () => {
    const original = { ...nativeSong, metadata: { liked: true, liked_at: '10' } };
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({
        song: { ...nativeSong, metadata: { reaction_revision: 'unlike' } },
        previous_reaction: storedReaction(original),
      }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { actions, notify } = await mountReactions([original]);
    await act(async () => {
      actions.unlikeSongs([nativeSong.id]);
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    });
    await act(async () => {
      notify.mock.lastCall?.[2]?.onClick();
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(notify.mock.lastCall).toEqual(['Could not fully restore to liked songs: 1.', 'error', undefined]);
  });
});

describe('mapNativeLibrarySong', () => {
  it.each(['1234', '0', '00', '+00'])('preserves a like at %s without inventing a rating', likedAt => {
    const song = mapNativeLibrarySong({ ...nativeSong, metadata: { liked: true, liked_at: likedAt } });
    expect(song.liked).toBe(true);
    expect(song.likedAt).toEqual(new Date(Number(likedAt) * 1000));
    expect(song.likedAtRaw).toBe(likedAt);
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

  it('recovers resolved seeds and score for legacy YuE2 songs without replaying the old voice', () => {
    const record = { ...nativeSong, engine_id: 'yue2-cpp',
      generation_settings: { seed: -1, lm_seed: null, abc: '', steps: 17 },
      replay_request: { seed: '0', abc: 'X:1\nK:C\nCDE', semantic_tokens: 'do not restore' },
      metadata: { lm_seed: 4294967295 },
    };
    expect(mapNativeLibrarySong(record).generationParams).toEqual({
      seed: 0, lm_seed: 4294967295, abc: record.replay_request.abc, steps: 17,
    });
    const settings = { seed: 22, lm_seed: 42, abc: 'Edited' };
    expect(mapNativeLibrarySong({ ...record, generation_settings: settings }).generationParams).toEqual(settings);
    expect(mapNativeLibrarySong({ ...record, engine_id: 'audio.cpp' }).generationParams).toEqual(record.generation_settings);
  });

  it('recovers legacy ACE timing and seed without copying the original render inputs', () => {
    const settings = Object.freeze({ seed: -1, duration: 0, inference_steps: 12 });
    const replay = Object.freeze({ seed: '0', duration: 148.5, audio_codes: 'old performance', abc: 'old score' });
    const record = { ...nativeSong, engine_id: 'acestep-cpp', caption: 'Edited prompt', lyrics: 'Edited lyrics',
      generation_settings: settings, replay_request: replay, metadata: { duration_seconds: 141.3 } };
    const song = mapNativeLibrarySong(record);
    expect(song).toMatchObject({ style: 'Edited prompt', lyrics: 'Edited lyrics', durationSeconds: 141.3 });
    expect(song.generationParams).toEqual({ ...settings, seed: 0, duration_seconds: 148.5 });
    expect(mapNativeLibrarySong({ ...record, replay_request: null }).generationParams).toEqual({ ...settings, duration_seconds: 141.3 });
    expect(settings.seed).toBe(-1);
    expect(replay.audio_codes).toBe('old performance');
  });

  it('keeps the exact listed YuE2 seed instead of substituting different metadata', () => {
    const song = mapNativeLibrarySong({ ...nativeSong, engine_id: 'yue2-cpp',
      generation_settings: { seed: '9007199254740993', lm_seed: ' 0 ', abc: 'X:1\nK:C\nC|' },
      metadata: { seed: 44, lm_seed: 43 },
    });
    expect(song.generationParams).toMatchObject({ seed: '9007199254740993', lm_seed: 0 });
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
    request.mockResolvedValueOnce(Response.json({ error: 'Invalid rating', code: 'invalid_rating' }, { status: 400 }));
    await expect(setNativeSongRating(nativeSong.id, 0)).rejects.toThrow('[invalid_rating] Invalid rating');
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
