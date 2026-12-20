import { apiUrl } from './apiBase';
import { pinnedGenerationSeed, savedSongDuration } from './generationInputs';
import type { NativeLibrarySong, Song } from '../types';

export type NativeSongReaction = {
  liked: boolean;
  liked_at: string | null;
  rating: number | null;
  revision: string | null;
};

export class NativeReactionConflict extends Error {
  constructor(readonly current: NativeSongReaction) {
    super('Song reaction changed');
  }
}

export class NativeReactionNotFound extends Error {
  constructor() {
    super('Native like failed (404)');
  }
}

function readNativeSongReaction(value: unknown): NativeSongReaction {
  const reaction = value as NativeSongReaction | null | undefined;
  if (typeof reaction?.liked !== 'boolean'
      || (reaction.liked_at !== null && typeof reaction.liked_at !== 'string')
      || (reaction.revision !== null && typeof reaction.revision !== 'string')
      || (reaction.rating !== null && (!Number.isInteger(reaction.rating) || reaction.rating < 1 || reaction.rating > 5))) {
    throw new Error('Invalid native song reaction');
  }
  return reaction;
}

export function mapNativeSongReaction({ liked, liked_at, rating, revision }: NativeSongReaction) {
  const date = liked && liked_at !== null ? nativeDate(liked_at) : undefined;
  return {
    liked,
    likedAtRaw: liked_at ?? undefined,
    likedAt: date && Number.isFinite(date.getTime()) ? date : undefined,
    rating: rating ?? undefined,
    reactionRevision: revision ?? undefined,
  };
}

function audioVersions(metadata: Record<string, unknown>): import('../types').SongVersion[] | undefined {
  const list = metadata.audio_versions;
  if (!Array.isArray(list) || list.length === 0) return undefined;
  return list.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const entry = item as Record<string, unknown>;
    if (typeof entry.id !== 'string') return [];
    return [{
      id: entry.id,
      label: typeof entry.label === 'string' ? entry.label : '',
      createdAt: typeof entry.created_at === 'string' ? entry.created_at : '',
      settings: entry.settings && typeof entry.settings === 'object' ? (entry.settings as Record<string, unknown>) : undefined,
    }];
  });
}

interface NativePlaylist {
  id: string;
  name: string;
  description: string | null;
  song_ids: string[];
  preferred_song_id?: string;
  created_at: string;
  updated_at: string;
}

function nativeDate(value: string): Date {
  const epochSeconds = Number(value);
  if (Number.isFinite(epochSeconds) && (epochSeconds > 0 || /^\+?0+$/.test(value))) {
    return new Date(epochSeconds * 1000);
  }
  return new Date(value);
}

function numberMetadata(metadata: Record<string, unknown> | null | undefined, key: string): number | undefined {
  const value = metadata?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringMetadata(metadata: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** The one user of this desktop studio; every song in its library is theirs. */
export const LOCAL_USER_ID = 'local-studio';
export const aceMusicEngineName = 'acemusic.cpp';

/** Engine IDs persisted by the standalone studios survive library migration. */
export function nativeMusicEngineName(id: string | undefined): string {
  switch (id) {
    case 'acestep-cpp': return 'ACE-Step';
    case 'minimaxmusic-cpp': return 'MiniMax Music 3';
    case 'audio.cpp': return 'audio.cpp';
    case 'hotstep': return 'HOT-Step';
    case 'acemusic-cpp': return aceMusicEngineName;
    case 'recipe-v1': return 'Studio Runtime';
    default: return 'YuE2';
  }
}

export function cloudMusicModel(song: Song): string | undefined {
  const model = song.generationParams?.model;
  return song.ditModel === 'openrouter' && typeof model === 'string' && model.trim() ? model : undefined;
}

/** Save the provider's spelling with each take; older library records have only the ID. */
export function cloudMusicModelName(song: Song): string | undefined {
  if (song.ditModel !== 'openrouter') return undefined;
  const name = song.generationParams?.model_name;
  return typeof name === 'string' && name.trim() ? name : cloudMusicModel(song);
}

/** Old local songs may have sparse settings. Restore only reusable values from the
 * full record: never copy a replay request or performance tokens into a draft. */
function savedParameters(song: NativeLibrarySong) {
  const settings = song.generation_settings ?? undefined;
  if (!settings?.recipe && !['yue2-cpp', 'acestep-cpp', 'audio.cpp', 'hotstep', 'acemusic-cpp', 'recipe-v1'].includes(song.engine_id)) return settings;
  const recipe = settings?.recipe as import('./musicRecipes').MusicRecipe | undefined;
  if (recipe?.family === 'ace_music' && Array.isArray(recipe.fields)
      && ['acemusic-cpp', 'hotstep', 'audio.cpp'].includes(song.engine_id)) {
    const parameters = settings?.parameters as import('./musicRecipes').RecipeParameters | undefined;
    const mode = parameters?.duration_mode;
    // Neither replay timing nor the recording can reconstruct the original plan.
    if ((mode === 'target' || mode === 'limit')
        && recipe.fields.some(field => field?.key === 'duration_mode' && field.type === 'select')) return settings;
    if (parameters?.auto_duration === true
        && recipe.fields.some(field => field?.key === 'auto_duration' && field.type === 'boolean')) return settings;
  }
  const replay = song.replay_request as Record<string, unknown> | undefined;
  const resolved: Record<string, unknown> = {};
  if (savedSongDuration(settings) === undefined) {
    const duration = savedSongDuration(replay, savedSongDuration(song.metadata));
    if (duration !== undefined) resolved.duration_seconds = duration;
  }
  if (song.engine_id !== 'yue2-cpp' && song.engine_id !== 'acestep-cpp') {
    return Object.keys(resolved).length ? { ...settings, ...resolved } : settings;
  }
  const sources = [settings, replay, song.metadata];
  for (const key of ['seed', 'lm_seed']) {
    for (const source of sources) {
      const raw = source?.[key];
      const value = pinnedGenerationSeed(raw);
      if (value !== undefined || (typeof raw === 'string' && /^\d+$/.test(raw.trim()))) {
        // A decimal string outside JS precision must stay visible, not
        // become a rounded number or a different fallback from metadata.
        resolved[key] = value ?? raw;
        break;
      }
    }
  }
  if (song.engine_id === 'yue2-cpp') {
    const abc = sources.map(source => source?.abc).find(value => typeof value === 'string' && value.trim());
    if (abc) resolved.abc = abc;
  }
  return Object.keys(resolved).length ? { ...settings, ...resolved } : settings;
}

export function mapNativeLibrarySong(song: NativeLibrarySong): Song {
  const metadata = song.metadata ?? {};
  const tags = Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === 'string') : [];
  const seconds = numberMetadata(metadata, 'duration_seconds') ?? numberMetadata(metadata, 'duration');
  const rating = numberMetadata(metadata, 'rating');
  const reaction = mapNativeSongReaction({
    liked: metadata.liked === true,
    liked_at: stringMetadata(metadata, 'liked_at') ?? null,
    rating: rating !== undefined && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
    revision: stringMetadata(metadata, 'reaction_revision') ?? null,
  });

  return {
    id: song.id,
    userId: LOCAL_USER_ID,
    title: song.title,
    lyrics: song.lyrics,
    style: song.caption,
    // The address changes with the record, so a new cover is shown at once
    // instead of the old one from the browser's cache.
    coverUrl: typeof metadata.cover_filename === 'string'
      ? apiUrl(`/v1/library/songs/${encodeURIComponent(song.id)}/cover${song.updated_at ? `?v=${encodeURIComponent(song.updated_at)}` : ''}`)
      : '',
    coverSource: stringMetadata(metadata, 'cover_source'),
    coverPlaceholder: stringMetadata(metadata, 'cover_placeholder'),
    duration: seconds && seconds > 0 ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '0:00',
    durationSeconds: seconds,
    createdAt: nativeDate(song.created_at),
    madeByJob: stringMetadata(metadata, 'job_id'),
    ...reaction,
    recorded: metadata.recorded === true,
    fromPerson: song.source === 'mic' || song.source === 'audio_import',
    note: stringMetadata(metadata, 'note'),
    tags,
    derived: (() => {
      const derived = metadata.derived as { from?: unknown; from_title?: unknown; tool?: unknown; settings?: unknown } | null | undefined;
      if (!derived || typeof derived.from !== 'string' || typeof derived.tool !== 'string') return null;
      return { from: derived.from, fromTitle: typeof derived.from_title === 'string' ? derived.from_title : '', tool: derived.tool, settings: (derived.settings ?? undefined) as Record<string, unknown> | undefined };
    })(),
    // The address changes with the record, so a switched version is fetched
    // again instead of replayed from the browser's cache.
    audioUrl: song.audio_path
      ? apiUrl(`/v1/library/media/${encodeURIComponent(song.id)}${song.updated_at ? `?v=${encodeURIComponent(song.updated_at)}` : ''}`)
      : undefined,
    isPublic: false,
    ditModel: song.engine_id,
    lmModel: song.profile_id || undefined,
    bpm: numberMetadata(metadata, 'bpm'),
    keyScale: stringMetadata(metadata, 'key_scale') ?? stringMetadata(metadata, 'keyScale'),
    timeSignature: stringMetadata(metadata, 'time_signature') ?? stringMetadata(metadata, 'timeSignature'),
    generationParams: savedParameters(song),
    nativeReplayAvailable: song.replay_available ?? Boolean(song.replay_request && song.audio_codes),
    replayModelFiles: song.replay_model_files,
    cutShort: song.cut_short,
    tracksAsked: numberMetadata(metadata, 'tracks_asked'),
    // Karaoke timings, when someone has made them. The video studio and the
    // LRC download have always read this field.
    lrcContent: stringMetadata(metadata, 'lrc'),
    audioVersions: audioVersions(metadata),
    activeVersion: stringMetadata(metadata, 'active_version'),
  };
}

export async function loadNativeLibrarySongs(): Promise<Song[]> {
  const response = await fetch('/v1/library/songs');
  if (!response.ok) {
    throw new Error(`Native library request failed (${response.status})`);
  }
  const songs: NativeLibrarySong[] = await response.json();
  return songs.map(mapNativeLibrarySong);
}

/** Stored in the native playlist description so albums survive restarts and backups without a schema migration. */
export const ALBUM_DESCRIPTION_PREFIX = '[YuE2-Studio:album:v1]\\n'.replace('\\n', '\n');
/** Backwards-compatible envelope for collection artwork and metadata. */
export const COLLECTION_DESCRIPTION_PREFIX = '[YuE2-Studio:collection:v2]\\n'.replace('\\n', '\n');

export function encodeCollectionDescription(collection: Pick<import('../types').Playlist, 'kind' | 'description' | 'coverUrl'>): string | null {
  const description = collection.description ?? '';
  if (collection.coverUrl) {
    return COLLECTION_DESCRIPTION_PREFIX + JSON.stringify({
      kind: collection.kind === 'album' ? 'album' : 'playlist',
      description,
      coverUrl: collection.coverUrl,
    });
  }
  return collection.kind === 'album' ? ALBUM_DESCRIPTION_PREFIX + description : description || null;
}

export function mapNativePlaylist(playlist: NativePlaylist): import('../types').Playlist {
  const rawDescription = playlist.description || '';
  let description = rawDescription;
  let kind: 'album' | 'playlist' = 'playlist';
  let coverUrl: string | undefined;
  if (rawDescription.startsWith(COLLECTION_DESCRIPTION_PREFIX)) {
    try {
      const decoded: unknown = JSON.parse(rawDescription.slice(COLLECTION_DESCRIPTION_PREFIX.length));
      if (!decoded || typeof decoded !== 'object') throw new Error('Invalid collection details');
      const details = decoded as Record<string, unknown>;
      description = typeof details.description === 'string' ? details.description : '';
      kind = details.kind === 'album' ? 'album' : 'playlist';
      if (typeof details.coverUrl === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(details.coverUrl)) coverUrl = details.coverUrl;
    } catch {
      description = rawDescription;
    }
  } else if (rawDescription.startsWith(ALBUM_DESCRIPTION_PREFIX)) {
    kind = 'album';
    description = rawDescription.slice(ALBUM_DESCRIPTION_PREFIX.length);
  }
  return {
    ...(kind === 'album' ? { kind } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    id: playlist.id,
    name: playlist.name,
    description: description || undefined,
    songIds: playlist.song_ids,
    ...(playlist.preferred_song_id ? { preferredSongId: playlist.preferred_song_id } : {}),
    created_at: playlist.created_at,
    song_count: playlist.song_ids.length,
    isPublic: false,
  };
}

export async function loadNativePlaylists(): Promise<import('../types').Playlist[]> {
  const response = await fetch('/v1/library/playlists');
  if (!response.ok) throw new Error(`Native playlists request failed (${response.status})`);
  const playlists: NativePlaylist[] = await response.json();
  return playlists.map(mapNativePlaylist);
}

/** Save the exact album order in the native library so all screens and future
 * launches agree, rather than keeping a browser-only preference. */
export async function reorderNativeAlbums(ids: string[]): Promise<import('../types').Playlist[]> {
  const response = await fetch('/v1/library/albums/order', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!response.ok) {
    const body: { error?: string } | null = await response.json().catch(() => null);
    throw new Error(body?.error || `Album order could not be saved (${response.status})`);
  }
  const playlists: NativePlaylist[] = await response.json();
  return playlists.map(mapNativePlaylist);
}

export async function getNativePlaylist(id: string): Promise<import('../types').Playlist | null> {
  const response = await fetch(`/v1/library/playlists/${encodeURIComponent(id)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Native playlist request failed (${response.status})`);
  return mapNativePlaylist(await response.json());
}

export async function createNativePlaylist(name: string, description: string, songIds: string[] = [], kind: 'playlist' | 'album' = 'playlist'): Promise<import('../types').Playlist> {
  const response = await fetch('/v1/library/playlists', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description: encodeCollectionDescription({ description, kind }), song_ids: songIds }),
  });
  if (!response.ok) throw new Error(`Native playlist creation failed (${response.status})`);
  return mapNativePlaylist(await response.json());
}

export async function updateNativePlaylist(id: string, playlist: import('../types').Playlist, songIds = playlist.songIds || []): Promise<import('../types').Playlist> {
  const response = await fetch(`/v1/library/playlists/${encodeURIComponent(id)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: playlist.name, description: encodeCollectionDescription(playlist), song_ids: songIds }),
  });
  if (!response.ok) throw new Error(`Native playlist update failed (${response.status})`);
  return mapNativePlaylist(await response.json());
}

export async function deleteNativePlaylist(id: string): Promise<void> {
  const response = await fetch(`/v1/library/playlists/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`Native playlist deletion failed (${response.status})`);
}

export async function selectNativePlaylistPreferredTake(id: string, songId: string): Promise<string> {
  const response = await fetch(`/v1/library/playlists/${encodeURIComponent(id)}/preferred-take`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ song_id: songId }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.preferred_song_id !== 'string') {
    throw new Error(result?.error || `Preferred take could not be saved (${response.status})`);
  }
  return result.preferred_song_id;
}

export async function renameNativeSong(id: string, title: string): Promise<Song> {
  const response = await fetch(`/v1/library/songs/${encodeURIComponent(id)}/title`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!response.ok) throw new Error(`Native song rename failed (${response.status})`);
  return mapNativeLibrarySong(await response.json());
}

/** Moves selected songs to the bin and records the groups this operation can undo. */
export async function trashNativeSongs(songs: Pick<Song, 'id' | 'derived'>[]): Promise<{
  removed: Set<string>;
  restore: string[];
  failed: string[];
}> {
  const removed = new Set<string>();
  const restore: string[] = [];
  const failed: string[] = [];
  // A selected original can move its stems in the same operation.
  const isStem = (song: Pick<Song, 'derived'>) => song.derived?.tool === 'stems';
  const ordered = [...songs.filter(song => !isStem(song)), ...songs.filter(isStem)];
  for (const song of ordered) {
    if (removed.has(song.id)) continue;
    try {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(song.id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Native song deletion failed (${response.status})`);
      const result = await response.json().catch(() => null) as { moved_ids?: string[] } | null;
      const moved = result?.moved_ids ?? [song.id];
      if (moved.includes(song.id)) restore.push(song.id);
      removed.add(song.id);
      for (const id of moved) removed.add(id);
    } catch (error) {
      console.error('Failed to delete song:', error);
      failed.push(song.id);
    }
  }
  return { removed, restore, failed: failed.filter(id => !removed.has(id)) };
}

/** A song in the library's bin: when it went there, when it goes for good, how many songs went with it. */
export interface TrashedSong {
  song: Song;
  trashedAt: Date;
  goneAt: Date;
  with: number;
}

export class RecycleBinRefusal extends Error {}

export class TrashEraseError extends Error {
  constructor(readonly reason: 'invalidEntry' | 'unconfirmed') {
    super(reason);
  }
}

async function trashRequest<T>(path: string, method: string, payload?: object): Promise<T> {
  const response = await fetch(path, payload === undefined ? { method } : {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
  if (response.status === 409 && method === 'DELETE' && path !== '/v1/library/trash'
      && typeof body?.error === 'string'
      && body.error.startsWith("the system's recycle bin did not take these files, so the song stays in the studio's bin: ")) {
    throw new RecycleBinRefusal(body.error);
  }
  if (response.ok && body === null && path.endsWith('/erase') && method === 'POST') {
    throw new TrashEraseError('unconfirmed');
  }
  if (!response.ok || body === null) throw new Error(typeof body?.error === 'string' ? body.error : `the bin did not answer (${response.status})`);
  return body;
}

export async function listTrash(): Promise<{ songs: TrashedSong[]; days: number }> {
  const body = await trashRequest<{ songs: Array<NativeLibrarySong & { trashed_at: number; gone_at: number; with: number }>; days: number }>('/v1/library/trash', 'GET');
  return {
    days: body.days,
    songs: body.songs.map(song => ({ song: mapNativeLibrarySong(song), trashedAt: new Date(song.trashed_at * 1000), goneAt: new Date(song.gone_at * 1000), with: song.with })),
  };
}

export async function restoreTrashedSong(id: string): Promise<void> {
  await trashRequest(`/v1/library/trash/${encodeURIComponent(id)}/restore`, 'POST');
}

export async function deleteTrashedSong(id: string): Promise<void> {
  await trashRequest(`/v1/library/trash/${encodeURIComponent(id)}`, 'DELETE');
}

export function canEraseSingleSong(entry: TrashedSong): boolean {
  const { id } = entry.song;
  const seconds = entry.trashedAt.getTime() / 1000;
  return entry.with === 0 && typeof id === 'string' && id.trim().length > 0 && id !== '.' && id !== '..'
    && Number.isInteger(seconds) && seconds > 0;
}

export async function eraseTrashedSong(entry: TrashedSong): Promise<void> {
  if (!canEraseSingleSong(entry)) throw new TrashEraseError('invalidEntry');
  const { id } = entry.song;
  const result = await trashRequest<{ deleted: boolean; error?: unknown }>(
    `/v1/library/trash/${encodeURIComponent(id)}/erase`, 'POST',
    { confirm_id: id, trashed_at: entry.trashedAt.getTime() / 1000 },
  );
  if (result.deleted !== true) {
    if (typeof result.error === 'string' && result.error.trim()) throw new Error(result.error);
    throw new TrashEraseError('unconfirmed');
  }
}

export async function emptyTrash(): Promise<void> {
  await trashRequest('/v1/library/trash', 'DELETE');
}

async function writeNativeSongReaction(id: string, field: 'liked' | 'rating', payload: object): Promise<Response> {
  const response = await fetch(`/v1/library/songs/${encodeURIComponent(id)}/${field}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    if (field === 'liked' && response.status === 404) throw new NativeReactionNotFound();
    const body: { error?: string; code?: string; current_reaction?: unknown } =
      (field === 'rating' || response.status === 409) && response.headers.get('content-type')?.includes('application/json')
        ? await response.json()
        : {};
    if (response.status === 409 && body.code === 'reaction_conflict') {
      throw new NativeReactionConflict(readNativeSongReaction(body.current_reaction));
    }
    if (field === 'liked') throw new Error(`Native like failed (${response.status})`);
    const detail = body.error || `Native rating failed (${response.status})`;
    throw new Error(body.code ? `[${body.code}] ${detail}` : detail);
  }
  return response;
}

/** The thumbs-up, set or taken back in the library; answers with the song as stored. */
export async function setNativeSongLiked(id: string, liked: boolean, likedAt?: Date): Promise<Song> {
  const response = await writeNativeSongReaction(id, 'liked', {
    liked,
    liked_at: liked && likedAt ? String(Math.floor(likedAt.getTime() / 1000)) : undefined,
  });
  return mapNativeLibrarySong(await response.json() as NativeLibrarySong);
}

export async function unlikeNativeSong(id: string): Promise<{ song: Song; previous: NativeSongReaction }> {
  const response = await writeNativeSongReaction(id, 'liked', { liked: false, include_previous: true });
  const { song, previous_reaction } = await response.json() as { song: NativeLibrarySong; previous_reaction: unknown };
  return { song: mapNativeLibrarySong(song), previous: readNativeSongReaction(previous_reaction) };
}

export async function restoreNativeSongReaction(id: string, { liked, liked_at, rating }: NativeSongReaction, expected: NativeSongReaction): Promise<Song> {
  const response = await writeNativeSongReaction(id, 'liked', { liked, liked_at, rating, expected_reaction: expected });
  return mapNativeLibrarySong(await response.json() as NativeLibrarySong);
}

export async function setNativeSongRating(id: string, rating: number | null, expected?: NativeSongReaction): Promise<Song> {
  const response = await writeNativeSongReaction(id, 'rating', { rating, expected_reaction: expected });
  return mapNativeLibrarySong(await response.json() as NativeLibrarySong);
}

/** The person's note on a song, kept in the library; empty takes it away. */
export async function setNativeSongNote(id: string, note: string): Promise<Song> {
  const response = await fetch(`/v1/library/songs/${encodeURIComponent(id)}/note`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note }),
  });
  if (!response.ok) throw new Error(`Saving the note failed (${response.status})`);
  return mapNativeLibrarySong(await response.json() as NativeLibrarySong);
}

/**
 * Likes an earlier version kept in the window's own storage, moved into the
 * library: a like of a song that is gone goes with it. Answers with the ones
 * the service could not take now, for the next start.
 */
export async function moveStoredLikes(ids: string[]): Promise<string[]> {
  const left: string[] = [];
  for (const id of ids) {
    const response = await fetch(`/v1/library/songs/${encodeURIComponent(id)}/liked`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ liked: true }),
    }).catch((error: unknown) => {
      console.error('[ERROR] moving a like into the library:', error);
      return null;
    });
    if (!response || (!response.ok && response.status !== 404)) left.push(id);
  }
  return left;
}

export function parseDuration(value: string): number | undefined {
  const match = /^(\d+):(\d{2})$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
}
