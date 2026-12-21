import { QueryClient, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import type { NativeLibrarySong, Playlist, Song } from '../types';
import { apiUrl } from './apiBase';
import { listTrash, loadNativePlaylists, mapNativeLibrarySong, setNativeSongNote } from './nativeLibrary';
import { libraryFailure } from './toolsSong';

/**
 * The window's shared reads of the studio service. What several screens show
 * at once - the karaoke switch, the setup state, the assistant - is asked for
 * once and handed to all of them: a request per screen sent the same question
 * eight times on one click, and those waited ahead of the song being played.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // the service is on this computer: a failed read is shown, not retried in a loop
      retry: false,
      refetchOnWindowFocus: false,
      // and it answers with the computer offline, when the default mode would hold every read until a network comes back
      networkMode: 'always',
    },
    mutations: { networkMode: 'always' },
  },
});

/**
 * The header of a read the window makes by itself to keep its screens current - a status poll, the hardware, a list
 * read again: the hub does not count it as a feature used, so its counts are what a person or an agent asked for.
 */
export const SELF_READ: Record<string, string> = { 'x-hub-skip': '1' };

/** A state read the window makes by itself. */

export async function readJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { headers: SELF_READ });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
}

type StudioHealth = {
  settings_error?: {
    code: 'settings_corrupt';
    error: string;
    backup_path: string | null;
    backup_error: string | null;
  } | null;
};

export function useStudioHealth(enabled: boolean) {
  return useQuery({
    queryKey: ['studio-health'],
    queryFn: () => readJson<StudioHealth>('/health'),
    enabled,
  }, queryClient);
}

export interface KaraokeStatus {
  enabled?: boolean;
  ready?: boolean;
  openrouter_model?: string | null;
  /** The recogniser chosen for karaoke: parakeet, whisper, open_router or none. */
  provider?: string;
  /** The files of the chosen local recogniser: their weight in all, and what is on disk. */
  set?: { bytes?: number; installed_bytes?: number; ready?: boolean; files?: number };
  /** The recogniser's download while one runs, or how the last one ended. */
  active_download?: { asset_id?: string; downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null } | null;
}

const karaokeStatusKey = ['karaoke-status'] as const;

/** The karaoke switch and whether its recogniser is ready. */
export function useKaraokeStatus() {
  return useQuery({ queryKey: karaokeStatusKey, queryFn: () => readJson<KaraokeStatus>('/v1/karaoke/status'), refetchInterval: 15_000 });
}

/** The karaoke settings were written, here or by an agent. */
export function karaokeStatusChanged(): void {
  void queryClient.invalidateQueries({ queryKey: karaokeStatusKey });
}

const setupStatusKey = ['setup-status'] as const;
const setupStatusFilter = { queryKey: setupStatusKey, exact: true };
const failedSetupReads = new WeakMap<Query, number>();

/** Whether the models are on disk and the engine answers; each screen reads the fields it shows. */
export function useSetupStatus<T extends object>(watch = true) {
  return useQuery({
    queryKey: setupStatusKey,
    queryFn: async ({ client }) => {
      const query = client.getQueryCache().find(setupStatusFilter);
      try {
        const status = await readJson<T>('/setup/status');
        if (query) failedSetupReads.delete(query);
        return status;
      } catch (error) {
        if (query) failedSetupReads.set(query, (failedSetupReads.get(query) ?? 0) + 1);
        throw error;
      }
    },
    enabled: watch,
    refetchInterval: watch ? 2_000 : false,
  }, queryClient);
}

export function useStudioConnection(): { offline: boolean; failedPolls: number } {
  const setup = useSetupStatus();
  const query = queryClient.getQueryCache().find(setupStatusFilter);
  const failedPolls = setup.errorUpdateCount > 0 && query ? failedSetupReads.get(query) ?? 0 : 0;
  return { offline: setup.isError || failedPolls > 0, failedPolls };
}

export function setupStatusChanged(): void {
  void queryClient.invalidateQueries({ queryKey: setupStatusKey });
}

export type CatalogueModel = {
  weights_installed?: boolean;
  runtime_installed?: boolean;
  runtime_files?: string[];
  catalogue_sequence?: number;
  id: string;
  label?: string;
  name?: string;
  ready: boolean;
  flash_extra?: { id: 'hoppou_v3' | 'tokenizer'; ready: boolean; installing?: boolean; missing_bytes: number } | null;
  hissyfilter?: { ready: boolean; missing_bytes: number } | null;
  missing_bytes?: number;
  install_path?: string | null;
  status?: string;
  installing?: boolean;
  download?: { done: boolean; downloaded_bytes: number; total_bytes: number; error?: string | null } | null;
};

export function useCatalogue(url: string, { idleMs, enabled = true }: { idleMs?: number; enabled?: boolean }) {
  return useQuery({
    queryKey: ['catalogue', url],
    queryFn: async ({ signal }) => {
      const response = await fetch(apiUrl(url), { signal, headers: SELF_READ });
      const body = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); }) as Partial<CatalogueModel> & {
        engine_installed?: boolean;
        models?: CatalogueModel[];
        profiles?: CatalogueModel[];
        error?: string;
      };
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      const models = body?.profiles ?? body?.models;
      if (Array.isArray(models)) return { engine_installed: body.engine_installed, models };
      if (typeof body?.id === 'string' && typeof body.ready === 'boolean') {
        return { engine_installed: body.engine_installed, models: [{ ...body, id: body.id, ready: body.ready }] };
      }
      throw new Error(`HTTP ${response.status}: invalid model catalogue`);
    },
    enabled,
    refetchInterval: query => query.state.data?.models.some(model => model.installing) ? 1_000 : idleMs ?? false,
  }, queryClient);
}

const assistantStatusKey = ['assistant-status'] as const;

/** Whether the writing assistant is set up and answers. */
export function useAssistantStatus<T extends object>() {
  return useQuery({ queryKey: assistantStatusKey, queryFn: () => readJson<T>('/v1/assistant/status'), refetchInterval: 5_000 });
}

export function useAssistantRuntime<T extends object>(watch: boolean) {
  return useQuery({ queryKey: ['assistant-runtime'], queryFn: () => readJson<T>('/v1/assistant/runtime'), refetchInterval: watch ? 2_000 : false });
}

export function assistantStatusChanged(): void {
  void queryClient.invalidateQueries({ queryKey: assistantStatusKey });
}

const openRouterSettingsKey = ['openrouter-settings'] as const;

/** Whether an OpenRouter key is saved; the key itself stays in the service. */
export function useOpenRouterSettings<T extends object>() {
  return useQuery({ queryKey: openRouterSettingsKey, queryFn: () => readJson<T>('/v1/openrouter/settings'), refetchInterval: 15_000 });
}

export function openRouterSettingsChanged(): void {
  void queryClient.invalidateQueries({ queryKey: openRouterSettingsKey });
}

/** Load of the processor, memory and cards, as often as the service says it measures. */
export function useSystemResources<T extends { poll_interval_ms?: number }>(enabled = true) {
  return useQuery({
    queryKey: ['system-resources'],
    queryFn: () => readJson<T>('/v1/system/resources'),
    refetchInterval: (query) => query.state.data?.poll_interval_ms ?? 1_000,
    enabled,
  });
}


export interface ActivityEntry {
  song_id: string;
  title: string;
  kind: string;
  state: string;
  detail?: string;
}

/** Covers and lyric timings being made for finished songs. */
export function useActivity() {
  return useQuery({
    queryKey: ['activity'],
    queryFn: () => readJson<{ activity?: ActivityEntry[] }>('/v1/activity'),
    select: body => body.activity ?? [],
    refetchInterval: 2_000,
  });
}

export interface CoverLook {
  /** A photograph that fits the track's style; off, the track's pattern. */
  photo: boolean;
  pattern: string;
  /** Each track draws the pattern from its own words and music style instead of its id. */
  unique: boolean;
  /** The placeholder is written into the track, and into an MP3's tags. */
  keep: boolean;
  patterns: string[];
  /** Why the last photograph could not be fetched, until one is. */
  problem?: string | null;
}

const coverLookKey = ['cover-look'] as const;

/** How a track without a cover of its own looks. */
export function useCoverLook(poll = false) {
  return useQuery({
    queryKey: coverLookKey,
    queryFn: () => readJson<CoverLook>('/v1/covers/look'),
    staleTime: Infinity,
    refetchInterval: poll ? 5_000 : false,
  });
}

export function coverLookChanged(): void {
  void queryClient.invalidateQueries({ queryKey: coverLookKey });
}

/** The look as this window last read it, for code outside a component. */
export function coverLookNow(): CoverLook | undefined {
  return queryClient.getQueryData<CoverLook>(coverLookKey);
}

/** Changes the look; the service writes it into the tracks that wear the old one. */
export async function changeCoverLook(change: Partial<Pick<CoverLook, 'photo' | 'pattern' | 'unique' | 'keep'>>): Promise<CoverLook> {
  const response = await fetch('/v1/covers/look', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || `/v1/covers/look answered ${response.status}`);
  queryClient.setQueryData(coverLookKey, body as CoverLook);
  return body as CoverLook;
}

const libraryKey = ['library'] as const;
const librarySongsKey = [...libraryKey, 'songs'] as const;
const librarySongsFilter = { queryKey: librarySongsKey, exact: true };
const libraryPlaylistsKey = [...libraryKey, 'playlists'] as const;

type LibrarySong = Song & { metadata?: { derived: unknown } };
const needsLibraryLineage = (song: LibrarySong) => Boolean(song.audioUrl && !song.isGenerating && !song.metadata);
const generationNoteWrites = new Map<string, { note: string }>();

export async function saveGenerationSongNote(songId: string, note: string): Promise<Song> {
  const write = { note };
  generationNoteWrites.set(songId, write);
  try {
    return await setNativeSongNote(songId, note);
  } finally {
    if (generationNoteWrites.get(songId) === write) generationNoteWrites.delete(songId);
  }
}

export async function readNativeSongs(signal?: AbortSignal): Promise<NativeLibrarySong[]> {
  const response = await fetch('/v1/library/songs', signal ? { signal, cache: 'no-store' } : undefined);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(body.trim() ? libraryFailure(response.status, body) : `Native library request failed (${response.status})`);
  }
  const body = await response.json();
  const list = Array.isArray(body) ? body : body?.songs;
  if (!Array.isArray(list)) throw new Error('Invalid native library response');
  return list;
}

/**
 * The library's songs, newest first. Everything that writes a song says so,
 * so a read is kept until then rather than repeated for every screen showing it.
 */
export function useLibrarySongs(enabled = true, refreshOnOpen = false) {
  const client = useQueryClient();
  useLayoutEffect(() => {
    if (!enabled || !refreshOnOpen) return;
    // The opening fetch must not join a request that predates Restore.
    void client.cancelQueries({ ...librarySongsFilter, fetchStatus: 'fetching' });
  }, [client, enabled, refreshOnOpen]);
  return useQuery({
    queryKey: librarySongsKey,
    queryFn: async ({ signal }): Promise<LibrarySong[]> => {
      const nativeSongs = await readNativeSongs(signal);
      return nativeSongs.map(song => {
        const mapped = mapNativeLibrarySong(song);
        const pending = generationNoteWrites.get(song.id);
        return {
          ...mapped,
          note: pending ? pending.note : mapped.note,
          // Keep lineage even for a file restored without a library parent.
          metadata: { derived: song.metadata?.derived },
        };
      });
    },
    staleTime: refreshOnOpen ? 0 : Infinity,
    refetchOnMount: refreshOnOpen ? 'always' : true,
    enabled,
  });
}

export function useLibraryPlaylists() {
  return useQuery({ queryKey: libraryPlaylistsKey, queryFn: loadNativePlaylists, staleTime: Infinity });
}

/** Bin entries share the library's invalidation cycle, so a restored track
 * updates collection counts and details without losing its saved membership. */
export function useLibraryTrashedSongs(enabled = true) {
  return useQuery({
    queryKey: [...libraryKey, 'trash'],
    queryFn: listTrash,
    staleTime: Infinity,
    enabled,
  });
}

/** Something was written into the library: every screen showing it reads it again. */
export function libraryChanged(): void {
  // Invalidation alone deduplicates against an in-flight read without a snapshot.
  if (queryClient.getQueryData(librarySongsKey) === undefined) {
    void queryClient.cancelQueries({ ...librarySongsFilter, fetchStatus: 'fetching' });
  }
  void queryClient.invalidateQueries({ queryKey: libraryKey });
}

export function playlistsChanged(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: libraryPlaylistsKey });
}

/**
 * A write this window made and already holds the result of. Before the first
 * read has landed there is nothing to apply it to, so the library is read.
 */
export function updateLibrarySongs(change: (songs: Song[]) => Song[]): void {
  const query = queryClient.getQueryCache().find<LibrarySong[]>(librarySongsFilter);
  if (!query || query.state.data === undefined) {
    libraryChanged();
    return;
  }
  const current = query.state.data;
  const cachedById = new Map(current.map(song => [song.id, song]));
  const updated = change(current).map((song: LibrarySong) => {
    const cached = cachedById.get(song.id);
    if (song.metadata || !cached?.metadata) return song;
    // Mapped mutation responses omit raw lineage even when it hasn't changed.
    if (song.derived?.tool !== cached.derived?.tool || song.derived?.from !== cached.derived?.from ||
      song.derived?.settings?.stem !== cached.derived?.settings?.stem) return song;
    return { ...song, metadata: cached.metadata };
  });
  // A local edit is not a successful server refresh.
  if (query.state.status === 'error') query.setState({ data: updated });
  else queryClient.setQueryData(librarySongsKey, updated);
  if (updated.some(needsLibraryLineage)) {
    void queryClient.invalidateQueries(librarySongsFilter);
  }
}

export function updateLibraryPlaylists(change: (playlists: Playlist[]) => Playlist[]): void {
  if (queryClient.getQueryData(libraryPlaylistsKey) === undefined) {
    playlistsChanged();
    return;
  }
  queryClient.setQueryData<Playlist[]>(libraryPlaylistsKey, playlists => playlists && change(playlists));
}

/** The library as this window last read it, for code outside a component. */
export function librarySongsNow(): LibrarySong[] | undefined {
  return queryClient.getQueryData<LibrarySong[]>(librarySongsKey);
}

const LIBRARY_READ_GAP_MS = 2_000;

if (typeof window !== 'undefined') {
  // an agent's change reaches every screen showing what it changed
  window.addEventListener('yue:settings-changed', () => {
    karaokeStatusChanged();
    assistantStatusChanged();
    openRouterSettingsChanged();
    coverLookChanged();
  });
  window.addEventListener('yue:models-changed', setupStatusChanged);
  // a burst of changes is read at most every LIBRARY_READ_GAP_MS, and always once after its last change
  let libraryRead = 0;
  let lastLibraryRead = 0;
  window.addEventListener('yue:library-changed', () => {
    if (libraryRead) return;
    const wait = Math.max(200, lastLibraryRead + LIBRARY_READ_GAP_MS - Date.now());
    libraryRead = window.setTimeout(() => {
      libraryRead = 0;
      lastLibraryRead = Date.now();
      libraryChanged();
    }, wait);
  });
}

const hubStateKey = ['hub-state'] as const;

/** The hub notices that fit now and the telemetry choice; the service refreshes the feed itself every six hours. */
export function useHubState(lang: string) {
  return useQuery({
    queryKey: [...hubStateKey, lang],
    queryFn: () => readJson<import('./studioHub').HubState>(`/v1/hub/state?lang=${encodeURIComponent(lang)}`),
    refetchInterval: 60_000,
  });
}

export function hubStateChanged(): void {
  void queryClient.invalidateQueries({ queryKey: hubStateKey });
}
