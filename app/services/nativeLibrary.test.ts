import { describe, expect, it, vi } from 'vitest';
import { API_BASE } from './apiBase';
import type { NativeLibrarySong } from '../types';
import { mapNativeLibrarySong, setNativeSongLiked, setNativeSongRating, trashNativeSongs } from './nativeLibrary';

const nativeSong: NativeLibrarySong = {
  id: 'song/id',
  title: 'Native track',
  caption: '',
  lyrics: '',
  engine_id: 'native-engine',
  created_at: '1',
};

describe('mapNativeLibrarySong', () => {
  it.each(['1234', '0'])('preserves a like at %s without inventing a rating', likedAt => {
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
