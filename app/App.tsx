import { RvcQuickJobs } from './components/RvcQuickJobs';
import React, { Activity, useState, useEffect, useEffectEvent, useRef, useCallback, useMemo } from 'react';
import { Sidebar } from './components/Sidebar';
import { CreatePanel, type CreateRequest } from './components/CreatePanel';
import { SongList, isCard, isEndedCard } from './components/SongList';
import { CompareDialog, type CompareRequest } from './components/CompareDialog';
import { RightSidebar } from './components/RightSidebar';
import { Player } from './components/Player';
import type { LegacySource } from './components/LegacyLibraryPreview';
import { LibraryView } from './components/LibraryView';
import { PlaylistCover, playlistSongs } from './components/PlaylistEditor';
import { Tabs } from './components/kit/Tabs';
import { isBrowseString, isCreateBrowserTab, startupBrowserView, useBrowsePreference, usePersistentFilters, writeBrowsePreference, type CreateBrowserTab } from './services/libraryBrowsePreferences';
import { CreatePlaylistModal, AddToPlaylistModal } from './components/PlaylistModals';
import { CoverRegenModal } from './components/CoverRegenModal';
import { ReplayModal } from './components/ReplayModal';
import { ProcessingModal } from './components/ProcessingModal';
import { VideoGeneratorModal } from './components/VideoGeneratorModal';
import { SongActions, SongActionsProvider } from './context/SongActionsContext';
import type { ReuseSeedMode } from './services/generationInputs';
import { useBridgeCommand } from './services/mcpBridge';
import { apiUrl } from './services/apiBase';
import { QueryClientProvider } from '@tanstack/react-query';
import { libraryChanged, librarySongsNow, queryClient, updateLibraryPlaylists, updateLibrarySongs, useLibraryPlaylists, useLibrarySongs, useSetupStatus } from './services/studioQueries';
import { preferredTakeStrings } from './i18n/preferredTake';
import { useGenerations } from './services/generations';
import { useFlashAudio } from './services/useFlashAudio';
import { FlashPlayback, FlashPreviewBar } from './components/FlashPreviewBar';
import { observeTrayPlayerActions, publishTrayPlayback } from './services/runtimeTray';
import { isSettingsTarget, SettingsModal } from './components/SettingsModal';
import { Song, View, Playlist, type MusicEngine, type NativeLibrarySong } from './types';
import { isMusicEngine, isProfileMusicEngine, profileMusicEngines, MUSIC_CATALOGUE_CHANGED } from './services/nativeMusicProfiles';
import { sendCompletedSongsNotification } from './services/songNotifications';
// Resizable panel hook
const PANEL_MAX_SHARE = 0.4;
const CREATE_MAX_SHARE = 0.7;
/** What the song list keeps beside the create form, however wide the form is drawn. */
const LIST_MIN_WIDTH = 280;
const PANEL_DIVIDER_WIDTH = 5;
const PANEL_KEY_STEP = 16;

/** A side panel the user sizes by dragging its edge, with the arrow keys once
 *  the edge has focus, or back to its default with a double click. Wide
 *  screens get wide panels; the middle always keeps the rest of the window. */
function useResizablePanel(key: string, defaultWidth: number, min: number, max: number, direction: 'left' | 'right' = 'left', label = '', share = PANEL_MAX_SHARE) {
  const limitNow = React.useCallback(() => Math.max(min, Math.min(max, Math.round(window.innerWidth * share))), [min, max, share]);
  const [width, setWidth] = React.useState(() => {
    const saved = Number(localStorage.getItem(`panel-${key}`));
    return Number.isFinite(saved) && saved > 0 ? saved : defaultWidth;
  });
  const [limit, setLimit] = React.useState(limitNow);
  React.useEffect(() => {
    const onResize = () => setLimit(limitNow());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [limitNow]);
  // a width saved on a larger window is drawn within this one, and kept for the larger one
  const shown = Math.min(Math.max(width, min), limit);

  const commit = React.useCallback((next: number) => {
    const clamped = Math.min(limitNow(), Math.max(min, Math.round(next)));
    setWidth(clamped);
    localStorage.setItem(`panel-${key}`, String(clamped));
  }, [key, min, limitNow]);

  const onMouseDown = React.useCallback((e: React.MouseEvent) => {
    const startX = e.clientX;
    const startW = shown;
    const bound = limitNow();
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    const at = (ev: MouseEvent) => Math.min(bound, Math.max(min, startW + (direction === 'left' ? 1 : -1) * (ev.clientX - startX)));
    const onMouseMove = (ev: MouseEvent) => setWidth(at(ev));
    const onMouseUp = (ev: MouseEvent) => {
      commit(at(ev));
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [shown, min, direction, limitNow, commit]);

  const onKeyDown = React.useCallback((e: React.KeyboardEvent) => {
    const grow = direction === 'left' ? 'ArrowRight' : 'ArrowLeft';
    const shrink = direction === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const step = e.shiftKey ? PANEL_KEY_STEP * 4 : PANEL_KEY_STEP;
    const next = e.key === grow ? shown + step : e.key === shrink ? shown - step : e.key === 'Home' ? min : e.key === 'End' ? limitNow() : null;
    if (next === null) return;
    e.preventDefault();
    commit(next);
  }, [shown, min, direction, limitNow, commit]);

  const handle = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={shown}
      aria-valuemin={min}
      aria-valuemax={limit}
      tabIndex={0}
      onMouseDown={onMouseDown}
      onDoubleClick={() => {
        // the default is kept as it is; a narrow window only draws it narrower
        setWidth(defaultWidth);
        localStorage.removeItem(`panel-${key}`);
      }}
      onKeyDown={onKeyDown}
      style={{ width: PANEL_DIVIDER_WIDTH }}
      className="hidden md:flex shrink-0 items-center justify-center cursor-col-resize group z-20 relative bg-zinc-200/50 dark:bg-zinc-800 hover:bg-pink-500/30 focus-visible:bg-pink-500/40 focus-visible:outline-hidden transition-colors"
    >
      <div className="w-[3px] h-10 rounded-full bg-zinc-400/30 dark:bg-zinc-600/50 group-hover:bg-pink-500 group-focus-visible:bg-pink-500 transition-colors" />
    </div>
  );

  return { width: shown, handle };
}
import { getAudioUrl } from './services/api';
import { useAuth } from './context/AuthContext';
import { useResponsive } from './context/ResponsiveContext';
import { I18nProvider, useI18n } from './context/I18nContext';
import type { TranslationKey } from './i18n/translations';
import { List, Menu, X } from 'lucide-react';
import { SecondaryButton } from './components/kit/Buttons';
import { PlaylistDetail } from './components/PlaylistDetail';
import { Toast, ToastType, type ToastAction } from './components/Toast';
import { MicIndicator } from './components/kit/MicIndicator';
import { engineUpdateTarget } from './i18n/enginePage';
import { toolResultStrings } from './i18n/toolResult';
import { failureStrings } from './i18n/failures';
import { serviceErrorStrings } from './i18n/ruFixServiceErrors';
import { FilesPanel } from './components/FilesPanel';
import { SearchPage } from './components/SearchPage';
import { NewsPage } from './components/NewsPage';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ExportDialog } from './components/ExportDialog';
import { SetupGate } from './components/SetupGate';
import { UpdateScreen, readUpdatePlan } from './components/UpdateScreen';
import { EngineStarting } from './components/EngineStarting';
import { StudioOffline } from './components/StudioOffline';
import { StudioToolsPanel, TOOL_IDS, type ToolId } from './components/StudioToolsPanel';
import { AdaptersPage } from './components/AdaptersPage';
import { VoicesPage } from './components/VoicesPage';
import { voicesPageStrings } from './i18n/voicesPage';
import { PlayerExtras } from './components/player/PlayerExtras';
import { registerPlayer } from './services/audioGraph';
import { loadLibraryTrack, setLibraryPlaybackRate } from './services/playerTempo';
import { serveVisualizerFeed } from './services/visualizerFeed';
import { winampControl, winampOn } from './services/winamp';
import { djModeOn } from './services/djMode';
import { notePlayed } from './services/playHistory';
import { moveAlbum } from './services/albumOrder';
import { collectionToastKey } from './services/collectionToasts';
import { deleteQuestion } from './services/deleteQuestion';
import { createNativePlaylist, mapNativeLibrarySong, mapNativeSongReaction, moveStoredLikes, NativeReactionConflict, NativeReactionNotFound, reorderNativeAlbums, restoreNativeSongReaction, restoreTrashedSong, setNativeSongLiked, setNativeSongRating, trashNativeSongs, unlikeNativeSong, updateNativePlaylist, type NativeSongReaction } from './services/nativeLibrary';
import { libraryFailure } from './services/toolsSong';
import { foldStems } from './services/songStems';
import { noteStudioMessage } from './services/journal';
import { JournalPanel } from './components/JournalPanel';
import { hubStateChanged, useActivity, useHubState } from './services/studioQueries';
import { hubView, setTelemetry, showsNow, type HubButton } from './services/studioHub';
import { HubBars } from './components/HubBars';
import { filterHubPromotions, useHubPromotions } from './services/hubPreferences';
import { ShellPrompts } from './components/ShellPrompts';
import { HubPopup } from './components/HubPopup';
import { applyUiScale, scaleForKey, setUiScale, storedUiScale, UI_SCALE_EVENT } from './services/uiScale';

/** Where versions before 3.3 kept the likes, in the window's own storage. */
const STORED_LIKES_KEY = 'yue2-studio-liked-song-ids';
const NO_SONGS: Song[] = [];
const NO_PLAYLISTS: Playlist[] = [];
const librarySongQuery = { queryKey: ['library', 'songs'], exact: true } as const;

type SongReaction = Pick<Song, 'liked' | 'likedAt' | 'likedAtRaw' | 'rating' | 'reactionRevision'>;
type SongReactionResult<T = unknown> =
  | { status: 'saved'; value: T }
  | { status: 'failed'; error: unknown; rollback: SongReaction };
type SongReactionQueue = {
  latest: symbol;
  committed: SongReaction;
  readVersion: number;
  pending?: { optimistic: SongReaction; done: Promise<SongReactionResult> };
};

type SongReactionRestore = {
  id: string;
  original: NativeSongReaction;
  expected: NativeSongReaction;
  isLatest: () => boolean;
};

const unlikedReaction: SongReaction = {
  liked: false, likedAt: undefined, likedAtRaw: undefined, rating: undefined, reactionRevision: undefined,
};

function songReaction(song?: Song): SongReaction {
  return {
    liked: song?.liked, likedAt: song?.likedAt, likedAtRaw: song?.likedAtRaw,
    rating: song?.rating, reactionRevision: song?.reactionRevision,
  };
}

function nativeSongReaction(reaction: SongReaction): NativeSongReaction {
  return {
    liked: reaction.liked === true, liked_at: reaction.likedAtRaw ?? null,
    rating: reaction.rating ?? null, revision: reaction.reactionRevision ?? null,
  };
}

function sameSongReaction(left: SongReaction, right: SongReaction): boolean {
  return left.liked === right.liked && left.rating === right.rating && left.likedAtRaw === right.likedAtRaw
    && left.reactionRevision === right.reactionRevision
    && Object.is(left.likedAt?.getTime(), right.likedAt?.getTime());
}

export function useSongReactions(
  t: (key: TranslationKey) => string,
  showToast: (message: string, type?: ToastType, action?: { label: string; onClick: () => void }) => void,
) {
  const songReactionQueues = useRef(new Map<string, SongReactionQueue>());
  const libraryReadVersion = useRef(0);
  const committedDuringRead = useRef(new Map<string, SongReaction>());
  useEffect(() => queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.query.queryKey.length !== 2
        || event.query.queryKey[0] !== 'library' || event.query.queryKey[1] !== 'songs') return;
    let committed: Map<string, SongReaction> | undefined;
    if (event.action.type === 'error' || (event.action.type === 'success' && !event.action.manual)) {
      libraryReadVersion.current++;
      if (committedDuringRead.current.size > 0) {
        committed = committedDuringRead.current;
        committedDuringRead.current = new Map();
        queueMicrotask(() => { void queryClient.invalidateQueries(librarySongQuery); });
      }
    }
    if (event.action.type !== 'success') return;

    const songs = librarySongsNow();
    if (!songs) return;
    let changed = false;
    const next = songs.map(song => {
      const reaction = songReactionQueues.current.get(song.id)?.pending?.optimistic ?? committed?.get(song.id);
      if (!reaction || sameSongReaction(song, reaction)) return song;
      changed = true;
      return { ...song, ...reaction };
    });
    if (changed) updateLibrarySongs(() => next);
  }), []);

  const songReactionNow = (id: string): SongReaction =>
    songReactionQueues.current.get(id)?.pending?.optimistic
      ?? songReaction(librarySongsNow()?.find(song => song.id === id));

  const writeSongReaction = <T extends { song: Song },>(
    id: string,
    optimistic: SongReaction,
    save: () => Promise<T>,
  ) => {
    const intent = Symbol();
    const queue = songReactionQueues.current.get(id) ?? { latest: intent, committed: {}, readVersion: 0 };
    if (!queue.pending) {
      queue.committed = songReactionNow(id);
      queue.readVersion = libraryReadVersion.current;
    }
    queue.latest = intent;
    songReactionQueues.current.set(id, queue);
    const isLatest = () => queue.latest === intent;
    const patch = (reaction: SongReaction) => updateLibrarySongs(songs => songs.map(song => (
      song.id === id ? { ...song, ...reaction } : song
    )));
    const done = Promise.resolve(queue.pending?.done).then(async (): Promise<SongReactionResult<T>> => {
      try {
        const value = await save();
        queue.committed = songReaction(value.song);
        return { status: 'saved', value };
      } catch (error) {
        if (error instanceof NativeReactionConflict) queue.committed = mapNativeSongReaction(error.current);
        return { status: 'failed', error, rollback: queue.committed };
      } finally {
        if (isLatest()) {
          queue.pending = undefined;
          // An overlapping read and write have no ordering guarantee at the server.
          const reading = queryClient.isFetching(librarySongQuery) > 0;
          if (reading) committedDuringRead.current.set(id, queue.committed);
          patch(queue.committed);
          if (!reading && queue.readVersion !== libraryReadVersion.current) {
            void queryClient.invalidateQueries(librarySongQuery);
          }
        }
      }
    });
    queue.pending = { optimistic, done };
    patch(optimistic);
    return { done, isLatest };
  };

  const setSongLiked = async (id: string, liked: boolean, retry = false) => {
    const before = songReactionNow(id);
    if (!retry && Boolean(before.liked) === liked && !songReactionQueues.current.get(id)?.pending) return;
    const optimistic = liked
      ? { ...before, liked: true, likedAt: before.liked ? before.likedAt : new Date() }
      : unlikedReaction;
    const { done, isLatest } = writeSongReaction(id, optimistic, async () => ({
      song: await setNativeSongLiked(id, liked),
    }));
    const result = await done;
    if (result.status === 'failed' && isLatest()) throw result.error;
  };

  const toggleLike = (songId: string) => {
    const liked = !songReactionNow(songId).liked;
    const save = (retry = false) => {
      void setSongLiked(songId, liked, retry)
        .catch((error: unknown) => showRatingFailure(error, () => save(true)));
    };
    save();
  };

  const showRatingFailure = (error: unknown, retry?: () => void) => {
    console.error('Failed to save song rating:', error);
    showToast(t('ratingSaveFailed'), 'error', retry ? { label: t('ratingRetry'), onClick: retry } : undefined);
  };

  const setSongRating = (id: string, rating: number | null, expected?: NativeSongReaction): void => {
    const before = songReactionNow(id);
    const optimistic = rating === null
      ? { ...before, rating: undefined }
      : { ...before, liked: true, likedAt: before.liked ? before.likedAt : new Date(), rating };
    const { done, isLatest } = writeSongReaction(id, optimistic, async () => ({
      song: await setNativeSongRating(id, rating, expected),
    }));
    void done.then(result => {
      if (result.status !== 'failed' || !isLatest()) return;
      if (result.error instanceof NativeReactionConflict) {
        const { current } = result.error;
        if (current.rating !== rating || (rating !== null && !current.liked)) showRatingFailure(result.error);
        return;
      }
      const retryExpected = expected ?? nativeSongReaction(result.rollback);
      showRatingFailure(result.error, () => {
        if (isLatest()) setSongRating(id, rating, retryExpected);
      });
    });
  };

  const restoreSongReactions = async (restores: SongReactionRestore[]): Promise<void> => {
    const outcomes = await Promise.all(restores.filter(restore => restore.isLatest()).map(async restore => {
      const { id, original, expected } = restore;
      const optimistic = mapNativeSongReaction({ ...original, revision: expected.revision });
      const { done, isLatest } = writeSongReaction(id, optimistic, async () => ({
        song: await restoreNativeSongReaction(id, original, expected),
      }));
      const result = await done;
      return { ...restore, isLatest, result };
    }));
    const retryable: SongReactionRestore[] = [];
    let failed = 0;
    for (const outcome of outcomes) {
      const { id, original, result, isLatest } = outcome;
      if (result.status !== 'failed' || !isLatest()) continue;
      const { error } = result;
      if (error instanceof NativeReactionConflict) {
        const { current } = error;
        if (current.liked === original.liked && current.liked_at === original.liked_at
            && current.rating === original.rating) continue;
      } else if (!(error instanceof NativeReactionNotFound)) {
        retryable.push(outcome);
      }
      failed++;
      console.error('Failed to restore song reaction:', id, error);
    }
    if (failed === 0) return;
    showToast(t('ratingUndoFailed').replace('{N}', String(failed)), 'error', retryable.length > 0 ? {
      label: t('ratingRetry'),
      onClick: () => { void restoreSongReactions(retryable); },
    } : undefined);
  };

  const unlikeSongs = (ids: string[]) => {
    const unlikes = [...new Set(ids)].filter(id => songReactionNow(id).liked).map(async id => {
      const { done, isLatest } = writeSongReaction(id, unlikedReaction, () => unlikeNativeSong(id));
      return { id, isLatest, result: await done };
    });
    void Promise.all(unlikes).then(outcomes => {
      const latest = outcomes.filter(outcome => outcome.isLatest());
      const removed = latest.flatMap(({ id, isLatest, result }) => result.status === 'saved' && result.value.previous.liked
        ? [{ id, isLatest, original: result.value.previous, expected: nativeSongReaction(result.value.song) }]
        : []);
      const failed = latest.some(({ result }) => result.status === 'failed');
      if (removed.length === 0) {
        if (failed) showToast(t('ratingUnlikeFailed'), 'error');
        return;
      }
      const count = t('ratingUnliked').replace('{N}', String(removed.length));
      showToast(failed ? `${count}. ${t('ratingUnlikeFailed')}` : count, failed ? 'error' : 'success', {
        label: t('ratingUndo'),
        onClick: () => { void restoreSongReactions(removed); },
      });
    });
  };

  return { setSongLiked, toggleLike, setSongRating, unlikeSongs };
}

function storedLikes(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORED_LIKES_KEY) || '[]');
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
  } catch (error) {
    console.error('[ERROR] reading the likes kept in the window:', error);
    return [];
  }
}

function NativeUnavailableView({ title, detail }: { title: string; detail: string }): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center overflow-y-auto bg-white px-6 py-10 dark:bg-suno">
      <section className="w-full max-w-xl rounded-2xl border border-amber-500/30 bg-amber-500/5 p-6 text-center shadow-xs">
        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-amber-600 dark:text-amber-400">Ultimate Music Studio</p>
        <h1 className="mt-2 text-xl font-bold text-zinc-950 dark:text-white">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-600 dark:text-zinc-300">{detail}</p>
      </section>
    </div>
  );
}


export function useScoreCompositionQueue(busy: boolean, enabled: boolean) {
  const queued = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (enabled && busy) return;
    const start = queued.current;
    queued.current = null;
    if (enabled) start?.();
  }, [busy, enabled]);
  return queued;
}

function AppContent() {
  // i18n
  const { t, language, songCount } = useI18n();

  // Responsive
  const { isMobile, isDesktop, hasSidePanel } = useResponsive();

  // Auth
  const { user } = useAuth();
  const [createArea, setCreateArea] = useState<HTMLDivElement | null>(null);
  const [areaWidth, setAreaWidth] = useState<number | null>(null);
  React.useLayoutEffect(() => {
    if (!createArea) return;
    const measure = () => setAreaWidth(createArea.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(createArea);
    return () => observer.disconnect();
  }, [createArea]);
  const createMax = areaWidth === null ? 1600 : Math.max(0, Math.min(1600, areaWidth - LIST_MIN_WIDTH - PANEL_DIVIDER_WIDTH));
  const leftPanel = useResizablePanel('create', 420, Math.min(320, createMax), createMax, 'left', t('createMusic'), CREATE_MAX_SHARE);
  const rightPanel = useResizablePanel('details', 400, 320, 1200, 'right', t('songDetails'));
  const [nativeSetupReady, setNativeSetupReady] = useState(false);
  const [musicEngine, setMusicEngine] = useState<MusicEngine>(() => {
    try {
      const engine = localStorage.getItem('studio.musicEngine');
      return isMusicEngine(engine) ? engine : 'local';
    } catch { return 'local'; }
  });
  const [pairBadge, setPairBadge] = useState<import('./services/musicPair').PairBadge>();
  const [enteredOtherEditor, setEnteredOtherEditor] = useState(musicEngine !== 'local');
  const chooseMusicEngine = (engine: MusicEngine) => {
    if (engine !== 'local') setEnteredOtherEditor(true);
    setMusicEngine(engine);
    try { localStorage.setItem('studio.musicEngine', engine); } catch { /* Keep the session choice. */ }
  };
  // a release that changed what the studio downloads shows its update screen once, before the studio
  const [updateShown, setUpdateShown] = useState(false);
  useEffect(() => {
    // the window can come up before the service listens: the plan is asked for again until it answers
    let stopped = false;
    let timer: number | undefined;
    const ask = () => {
      readUpdatePlan().then(
        (update) => { if (!stopped && update.plan.show) setUpdateShown(true); },
        (problem: unknown) => {
          console.error('the update plan was not read', problem);
          if (!stopped) timer = window.setTimeout(ask, 2000);
        },
      );
    };
    ask();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, []);
  // A track sent here from a menu's "separate into stems".
  const [rvcSongId, setRvcSongId] = useState<string | null>(null);
  const [displayedRvcJobId, setDisplayedRvcJobId] = useState<string | null>(null);
  const [stemsSongId, setStemsSongId] = useState<string | null>(null);
  const [toolsTool, setToolsTool] = useState<ToolId | null>(null);
  const [toolsVisit, setToolsVisit] = useState(0);
  const [recogniseReturn, setRecogniseReturn] = useState<{ songId: string; used: boolean } | null>(null);
  // Which of the three situations the studio is in. It starts unknown, and
  // unknown must not look like "nothing is installed": showing the download
  // page for a second on every launch is how a ready studio was made to look
  // like a bill.
  const [nativeModels, setNativeModels] = useState<'unknown' | 'missing' | 'installed' | 'offline'>('unknown');
  const setupQuery = useSetupStatus<{ catalogue_sequence?: number; ready?: boolean; engine_ready?: boolean; engine_paused?: boolean; trash_days?: number; kv_cache_notice?: { need_gib: number | null; free_gib: number | null } | null }>();
  // A signed refresh can finish after the picker mounted, or overnight while
  // the studio stays open. Reuse the setup heartbeat, never restart a job.
  const catalogueSequence = setupQuery.data?.catalogue_sequence;
  useEffect(() => {
    if (!Number.isSafeInteger(catalogueSequence)) return;
    window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED));
    void queryClient.invalidateQueries({ queryKey: ['catalogue'] });
    void queryClient.invalidateQueries({ queryKey: ['component-catalogue-sequence'] });
  }, [catalogueSequence]);
  useEffect(() => {
    // A service that does not answer is not an engine that is still coming
    // up: the application has been closed, and saying "starting" at a dead
    // process is the one thing the window must not do.
    if (setupQuery.isError) {
      setNativeModels('offline');
      setNativeSetupReady(false);
      return;
    }
    const status = setupQuery.data;
    if (!status) return;
    setNativeModels(status.ready === true ? 'installed' : 'missing');
    if (status.ready && status.engine_ready) setNativeSetupReady(true);
  }, [setupQuery.data, setupQuery.isError]);
  useEffect(() => {
    const open = (event: Event) => {
      if (event.type === 'yue:open-rvc') {
        const songId = (event as CustomEvent<string>).detail;
        setRvcSongId(songId ?? null);
        setCurrentView('voices');
        return;
      }
      const ask = (event as CustomEvent<string | { songId: string; tool: ToolId }>).detail;
      const songId = typeof ask === 'string' ? ask : ask.songId;
      setRecogniseReturn(null);
      setStemsSongId(songId);
      const tool = typeof ask === 'string' ? 'stems' : ask.tool;
      setToolsTool(tool);
      window.history.pushState({ toolsSongId: songId }, '', `/tools/${tool}`);
      setCurrentView('tools');
    };
    const openSettings = (event: Event) => {
      const target = (event as CustomEvent<unknown>).detail;
      if (isSettingsTarget(target)) setSettingsSection(target);
      setShowSettingsModal(true);
    };
    // A page asked for by another page, the LoRA card sending the user to its library.
    const navigate = (event: Event) => {
      const view = (event as CustomEvent<View>).detail;
      if (view) setCurrentView(view);
    };
    const process = (event: Event) => {
      const song = (event as CustomEvent<Song>).detail;
      if (song) setSongToProcess(song);
    };
    window.addEventListener('yue:open-stems', open);
    window.addEventListener('yue:open-rvc', open);
    window.addEventListener('yue:open-settings', openSettings);
    window.addEventListener('yue:navigate', navigate);
    window.addEventListener('yue:process-song', process);
    return () => {
      window.removeEventListener('yue:open-stems', open);
      window.removeEventListener('yue:open-rvc', open);
      window.removeEventListener('yue:open-settings', openSettings);
      window.removeEventListener('yue:navigate', navigate);
      window.removeEventListener('yue:process-song', process);
    };
  }, []);

  // Theme State
  // Dark is the studio's own look, not a preference inherited from the desktop:
  // the interface was drawn for it, and a light Windows was turning a music
  // studio into a spreadsheet on first launch. A user who picks light keeps it.
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const stored = localStorage.getItem('theme');
    return stored === 'light' ? 'light' : 'dark';
  });

  // Navigation State - default to create view
  const [legacySources, setLegacySources] = useState<LegacySource[]>([]);
  const [migrationOffer, setMigrationOffer] = useState(false);
  useEffect(() => {
    if (!setupQuery.isSuccess) return;
    const controller = new AbortController();
    void fetch(apiUrl('/v1/library/migration/sources'), { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const { sources } = await response.json();
      if (controller.signal.aborted || !Array.isArray(sources)) return;
      setLegacySources(sources);
      if (sources.length && !localStorage.getItem('studio.legacyLibraryOfferSeen')) setMigrationOffer(true);
    }).catch(() => { /* A portable library can still be chosen manually. */ });
    return () => controller.abort();
  }, [setupQuery.isSuccess]);
  const closeMigrationOffer = () => {
    setMigrationOffer(false);
    try { localStorage.setItem('studio.legacyLibraryOfferSeen', '1'); } catch { /* Private window. */ }
  };
  const [currentView, setCurrentView] = useState<View>(() => window.location.pathname === '/library' ? 'library' : window.location.pathname === '/' ? startupBrowserView() : 'create');
  const persistentFilters = usePersistentFilters();
  useEffect(() => {
    if (currentView === 'create' || currentView === 'library') writeBrowsePreference('startup', currentView);
  }, [currentView, persistentFilters]);
  const [createBrowserTab, setCreateBrowserTab] = useBrowsePreference<CreateBrowserTab>('create.tab', 'songs', isCreateBrowserTab);
  const [createBrowserCollectionId, setCreateBrowserCollectionId] = useBrowsePreference('create.collection', '', isBrowseString);
  const [searchQuery, setSearchQuery] = useState('');
  useEffect(() => {
    if (!recogniseReturn) return;
    if (currentView === 'tools' && !recogniseReturn.used) {
      setRecogniseReturn({ ...recogniseReturn, used: true });
    } else if (currentView !== 'tools' && recogniseReturn.used) {
      setRecogniseReturn(null);
    }
  }, [currentView, recogniseReturn]);

  // Content State: the library is the service's, read through the query cache
  // The playlist new songs go into, kept between sessions: the project the
  // user works on. The list beside the form shows it, as a workspace would.
  const [createPlaylistId, setCreatePlaylistId] = useState(() => {
    try { return window.localStorage.getItem('studio.createPlaylist') ?? ''; } catch { return ''; }
  });
  const chooseCreatePlaylist = (id: string) => {
    setCreatePlaylistId(id);
    try { window.localStorage.setItem('studio.createPlaylist', id); } catch { /* kept until a reload */ }
  };
  const libraryRead = useLibrarySongs();
  const librarySongs = libraryRead.data ?? NO_SONGS;
  const playlists = useLibraryPlaylists().data ?? NO_PLAYLISTS;
  // the like is kept with the song, so every window and the agent see one mark
  const likedSongIds = useMemo(() => new Set(librarySongs.filter(song => song.liked).map(song => song.id)), [librarySongs]);
  const likedSongs = useMemo(() => librarySongs.filter(song => song.liked), [librarySongs]);
  // Likes an earlier version kept in this window move into the library once,
  // after the first read shows the service answers.
  const likesMoved = useRef(false);
  useEffect(() => {
    if (likesMoved.current || !libraryRead.isSuccess) return;
    likesMoved.current = true;
    const stored = storedLikes();
    if (stored.length === 0) return;
    void moveStoredLikes(stored).then(left => {
      try {
        if (left.length === 0) localStorage.removeItem(STORED_LIKES_KEY);
        else localStorage.setItem(STORED_LIKES_KEY, JSON.stringify(left));
      } catch (error) {
        console.error('[ERROR] updating the likes kept in the window:', error);
      }
      if (left.length > 0) console.error(`[ERROR] ${left.length} likes stay in the window until the service takes them`);
      libraryChanged();
    });
  }, [libraryRead.isSuccess]);
  const [playQueue, setPlayQueue] = useState<Song[]>([]);
  const [queueIndex, setQueueIndex] = useState(-1);

  // Selection State
  const [currentSong, setCurrentSong] = useState<Song | null>(null);
  const [selectedSong, setSelectedSong] = useState<Song | null>(null);
  const [libraryReveal, setLibraryReveal] = useState<{ songId: string } | null>(null);
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);

  // Player State
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(() => {
    const stored = localStorage.getItem('volume');
    return stored ? parseFloat(stored) : 0.8;
  });
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [isShuffle, setIsShuffle] = useState(() => {
    try { return localStorage.getItem('player.shuffle') === '1'; } catch { return false; }
  });
  // stop: play this track to its end and stay there, as Winamp's and
  // foobar's "stop after current"; next and previous still move by hand
  const [repeatMode, setRepeatMode] = useState<'none' | 'all' | 'one' | 'stop'>(() => {
    try {
      const stored = localStorage.getItem('player.repeat');
      return stored === 'none' || stored === 'one' || stored === 'stop' ? stored : 'all';
    } catch { return 'all'; }
  });
  useEffect(() => {
    try {
      localStorage.setItem('player.repeat', repeatMode);
      localStorage.setItem('player.shuffle', isShuffle ? '1' : '0');
    } catch { /* kept until a reload */ }
  }, [repeatMode, isShuffle]);
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;

  // UI State
  const [showRightSidebar, setShowRightSidebar] = useState(false);
  const [showLeftSidebar, setShowLeftSidebar] = useState(() => window.innerWidth >= 768);

  useEffect(() => {
    if (isMobile) setShowLeftSidebar(false);
  }, [isMobile]);

  // Mobile UI Toggle
  const [mobileShowList, setMobileShowList] = useState(false);

  // Modals
  const [isCreatePlaylistModalOpen, setIsCreatePlaylistModalOpen] = useState(false);
  const [isAddToPlaylistModalOpen, setIsAddToPlaylistModalOpen] = useState(false);
  const [creatingCollectionKind, setCreatingCollectionKind] = useState<'playlist' | 'album'>('playlist');
  const [addCollectionKind, setAddCollectionKind] = useState<'playlist' | 'album'>('playlist');
  const albumOrderBusy = useRef(false);
  const [songsToAddToPlaylist, setSongsToAddToPlaylist] = useState<Song[]>([]);

  // Video Modal

  // Cover regen modal — manual Pollinations / upload entry from SongList row
  // and RightSidebar. Updates songs.cover_url via /api/songs/:id/regen-cover.
  const [songForCoverRegen, setSongForCoverRegen] = useState<Song | null>(null);
  const [songForReplay, setSongForReplay] = useState<Song | null>(null);
  const [replayRequestRef, setReplayRequestRef] = useState('');
  const [songToProcess, setSongToProcess] = useState<Song | null>(null);
  const [comparison, setComparison] = useState<{ request: CompareRequest; sequence: number } | null>(null);
  const [songForVideo, setSongForVideo] = useState<Song | null>(null);

  // Settings Modal
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsSection, setSettingsSection] = useState('account');

  // Profile View

  // Song View

  // Playlist View
  const [viewingPlaylistId, setViewingPlaylistId] = useState<string | null>(null);
  // the studio playlist the queue was started from: Winamp's SAVE LIST offers it first
  const [queuePlaylistId, setQueuePlaylistId] = useState<string | null>(null);

  // Reuse State
  const [reuseData, setReuseData] = useState<{ song: Song, timestamp: number, seedMode?: ReuseSeedMode } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const flash = useFlashAudio({
    player: audioRef, playing: isPlaying, volume, blocked: () => winampOn() || djModeOn(),
  });
  const pausePlayer = useCallback(() => {
    flash.preview.stop();
    audioRef.current?.pause();
    setIsPlaying(false);
  }, [flash.preview]);
  useEffect(() => {
    const openCompare = (event: Event) => {
      const request = (event as CustomEvent<CompareRequest>).detail;
      if (!request?.a || request.a.id === request.b?.id) return;
      pausePlayer();
      setComparison(previous => ({ request, sequence: (previous?.sequence ?? 0) + 1 }));
    };
    window.addEventListener('yue:compare', openCompare);
    return () => window.removeEventListener('yue:compare', openCompare);
  }, [pausePlayer]);
  const selectedSongRef = useRef<Song | null>(null);
  const loadedTrackRef = useRef<(Pick<Song, 'id' | 'activeVersion'> & {
    controller: AbortController;
    recovery: 'available' | 'checking' | 'spent' | 'missing';
    wantsPlay: boolean;
    retryVersion?: string;
  }) | null>(null);
  const changePlaybackRate = useCallback((rate: number) => {
    if (audioRef.current) setLibraryPlaybackRate(audioRef.current, rate);
    setPlaybackRate(rate);
  }, []);
  const pendingSeekRef = useRef<number | { id: string; version: string; seconds: number } | null>(null);
  const playNextRef = useRef<() => void>(() => {});

  // Mobile Details Modal State
  const [showMobileDetails, setShowMobileDetails] = useState(false);

  // Toast State
  const [toast, setToast] = useState<{ message: string; type: ToastType; isVisible: boolean; action?: ToastAction }>({
    message: '',
    type: 'success',
    isVisible: false,
  });

  // Confirm Dialog State
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);


  // a message shown for a moment stays readable in the journal
  const showToast = useCallback((message: string, type: ToastType = 'success', action?: ToastAction) => {
    setToast({ message, type, isVisible: true, action });
    noteStudioMessage(message, type);
  }, []);

  // what did not work in the window's words, the service's own words behind "Technical details"
  const failureToast = useCallback((headline: string, error: unknown) => {
    console.error(`[ERROR] ${headline}:`, error);
    showToast(headline, 'error', {
      label: serviceErrorStrings[language].failureReason_technical,
      detail: error instanceof Error ? error.message : String(error),
    });
  }, [language, showToast]);


  const [journalOpen, setJournalOpen] = useState(false);

  const closeToast = () => {
    setToast(prev => ({ ...prev, isVisible: false }));
  };

  // Auto took the KV cache to Q8 at the engine's start: said once in a run of the studio, then marked as told
  const kvCacheNotice = setupQuery.data?.kv_cache_notice ?? null;
  const kvCacheTold = useRef(false);
  useEffect(() => {
    if (!kvCacheNotice || kvCacheTold.current) return;
    kvCacheTold.current = true;
    const gb = (gib: number | null) => (gib == null ? '?' : gib.toFixed(1));
    showToast((t as unknown as (key: string) => string)('kvCacheSwitched').replace('{need}', gb(kvCacheNotice.need_gib)).replace('{free}', gb(kvCacheNotice.free_gib)), 'info');
    void fetch('/setup/kv-cache-notice/seen', { method: 'POST' })
      .catch((problem: unknown) => console.error('[ERROR] the studio did not learn the KV cache notice was shown:', problem));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kvCacheNotice]);

  // The songs being made: their cards, the jobs they follow, and the row each
  // hands to the song it becomes.
  const generations = useGenerations({
    enabled: nativeModels !== 'offline' && (nativeSetupReady || enteredOtherEditor),
    notify: (message, type) => showToast(message, type),
    onFinished: (cardId, made) => {
      // a card that was open in the details stays open as the song it became
      setSelectedSong(current => (current?.id === cardId ? made[0] : current));
      if (window.innerWidth < 768) setMobileShowList(true);
    },
    onCompleted: (_jobId, made) => {
      // One Windows OS notification per completed job; never for progress, failure or cancellation.
      void sendCompletedSongsNotification(made, {
        single: t('shellSongReadyOne'),
        multiple: t('shellSongsReadyMany'),
        untitled: t('untitled'),
      });
    },
  });
  // Anonymous statistics are on by default: the start screen's checkbox decides on a first run, and an install that
  // updated past that screen keeps the default until it is unchecked in Settings.
  const hub = useHubState(language);
  const [showPromotions] = useHubPromotions();
  // The News page is unaffected; only unsolicited bars/popups are suppressed.
  const hubItems = nativeSetupReady && hub.data ? filterHubPromotions(hub.data.items, showPromotions) : [];
  const activity = useActivity();
  // a popup waits until nothing is being made: no song or re-render, no cover or timings in progress
  const making = generations.isGenerating || generations.activeJobCount > 0 || (activity.data ?? []).some(entry => entry.state === 'running');
  const hubSection = hubView(currentView, showSettingsModal);
  const [hubClosed, setHubClosed] = useState<Set<string>>(() => new Set());
  const [hubPopupOnScreen, setHubPopupOnScreen] = useState<string | null>(null);
  const hubStart = useRef(Date.now());
  const [hubElapsed, setHubElapsed] = useState(0);
  const hubNextDelay = hubItems.reduce<number | null>((next, item) => (item.rules.delay_s > hubElapsed && (next === null || item.rules.delay_s < next) ? item.rules.delay_s : next), null);
  // the delays count from the window being ready, not from a first run's downloads
  useEffect(() => {
    if (!nativeSetupReady) return;
    hubStart.current = Date.now();
    setHubElapsed(0);
  }, [nativeSetupReady]);
  useEffect(() => {
    if (hubNextDelay === null) return;
    const timer = window.setTimeout(() => setHubElapsed(Math.floor((Date.now() - hubStart.current) / 1000)), Math.max(0, hubStart.current + hubNextDelay * 1000 - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [hubNextDelay]);
  const closeHubNotice = (id: string) => {
    setHubClosed(previous => new Set(previous).add(id));
    hubStateChanged();
  };
  // a popup waits until nothing is being made to appear, and once on screen it stays until it is closed
  const heldPopup = hubPopupOnScreen ? hubItems.find(item => item.id === hubPopupOnScreen && !hubClosed.has(item.id) && showsNow(item, hubElapsed, hubSection)) : undefined;
  const hubPopup = heldPopup ?? (making ? undefined : hubItems.find(item => item.kind === 'popup' && !hubClosed.has(item.id) && showsNow(item, hubElapsed, hubSection)));
  // what was on screen is known once the render that showed it is committed
  useEffect(() => { setHubPopupOnScreen(hubPopup?.id ?? null); }, [hubPopup?.id]);
  const openHubTarget = (target: NonNullable<HubButton['target']>) => {
    if (target === 'news') {
      setCurrentView('news');
      window.history.pushState({}, '', '/news');
      return;
    }
    if (target === 'models' || target === 'update') setSettingsSection(target === 'models' ? 'models' : 'about');
    setShowSettingsModal(true);
  };
  useEffect(() => {
    const telemetry = hub.data?.telemetry;
    if (!nativeSetupReady || !telemetry || telemetry.acknowledged || telemetry.disabledByEnv) return;
    setTelemetry(telemetry.enabled, true).catch((error: Error) => console.warn('[hub] the statistics default was not saved:', error.message)).finally(hubStateChanged);
  }, [nativeSetupReady, hub.data?.telemetry.acknowledged]);

  // The button's second press: every job of the service, not only this
  // window's, so it says how many and asks.
  const stopEverything = async () => {
    const response = await fetch('/v1/music/jobs').catch(() => null);
    const running = response?.ok ? ((await response.json().catch(() => [])) as unknown[]).length : 0;
    setConfirmDialog({
      title: t('stopEverythingTitle'),
      message: t('stopEverythingConfirm').replace('{count}', String(running)),
      onConfirm: () => {
        setConfirmDialog(null);
        void generations.cancelAll(true);
      },
    });
  };
  // The list beside the form shows the playlist the songs go into, and the
  // songs being made for it; with none chosen it is the whole library.
  const createScope = playlists.find(entry => entry.id === createPlaylistId) ?? null;
  const createSongs = useMemo(() => {
    if (!createScope) return generations.songs;
    const inside = new Set(createScope.songIds ?? []);
    return generations.songs.filter(song => (song.isGenerating || song.stage === 'cancelled' || song.stage === 'failed'
      ? song.playlistId === createScope.id
      : inside.has(song.id)));
  }, [generations.songs, createScope]);
  const browseCollections = playlists.filter(p => createBrowserTab === 'albums' ? p.kind === 'album' : p.kind !== 'album');
  const browseCollection = createBrowserTab === 'songs' ? undefined : browseCollections.find(p => p.id === createBrowserCollectionId);
  const browseSongs = browseCollection ? playlistSongs(browseCollection, librarySongs) : createSongs;
  const chooseBrowserTab = (tab: CreateBrowserTab) => {
    setCreateBrowserTab(tab);
    setCreateBrowserCollectionId('');
  };

  // The library asked for while the service was still starting came back
  // empty; once the service answers again it is read afresh.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (nativeModels === 'offline') {
      wasOffline.current = true;
      return;
    }
    if (wasOffline.current && nativeModels !== 'unknown') {
      wasOffline.current = false;
      libraryChanged();
    }
  }, [nativeModels]);

  const handleNativeReplay = useCallback((song: Song) => {
    if (!song.nativeReplayAvailable) return;
    setReplayRequestRef(`replay_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`);
    setSongForReplay(song);
  }, []);
  const closeReplay = useCallback(() => setSongForReplay(null), []);

  // Keep selectedSongRef in sync for use in callbacks without stale closures
  useEffect(() => { selectedSongRef.current = selectedSong; }, [selectedSong]);

  // the chosen songs go to the MIDI transcriber one after another; the tools page shows how far it is
  const transcribeManyToMidi = async (chosen: Song[]) => {
    try {
      const response = await fetch('/v1/midi/transcribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ song_ids: chosen.map(song => song.id) }) });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || `HTTP ${response.status}`);
      }
      showToast(t('midiBatchStarted').replace('{count}', String(chosen.length)));
    } catch (error) {
      failureToast(failureStrings[language].midiNotes, error);
    }
  };

  // the library's details button opens and closes the side panel, or the details over the page where it has no room
  const toggleLibraryDetails = (song: Song) => {
    const open = hasSidePanel ? showRightSidebar : showMobileDetails;
    if (open && selectedSong?.id === song.id) {
      if (hasSidePanel) setShowRightSidebar(false);
      else setShowMobileDetails(false);
      return;
    }
    setSelectedSong(song);
    if (hasSidePanel) setShowRightSidebar(true);
    else setShowMobileDetails(true);
  };

  const handleShowDetails = (song: Song) => {
    setSelectedSong(song);
    // the side panel exists from Tailwind's xl up; below it the details open over the page
    if (hasSidePanel) setShowRightSidebar(true);
    else setShowMobileDetails(true);
  };

  const handleOpenLibraryTake = (song: Song) => {
    setUpdateShown(false);
    navigateToLibrary();
    handleShowDetails(song);
  };

  // Reuse Handler
  const handleReuse = (song: Song, seedMode: ReuseSeedMode = 'same') => {
    // A different engine cannot reproduce the saved score, adapter or seed.
    if (song.ditModel === 'openrouter') chooseMusicEngine('openrouter');
    else if (song.ditModel === 'yue2-cpp') chooseMusicEngine('local');
    else if (isProfileMusicEngine(song.ditModel)) chooseMusicEngine(song.ditModel);
    setReuseData(previous => ({ song, seedMode, timestamp: Math.max(Date.now(), (previous?.timestamp ?? 0) + 1) }));
    setCurrentView('create');
    setMobileShowList(false);
  };

  // Song Update Handler
  const handleSongUpdate = useCallback((updatedSong: Song) => {
    const cached = librarySongsNow()?.find(song => song.id === updatedSong.id);
    const edited = cached ? { ...updatedSong, ...songReaction(cached) } : updatedSong;
    updateLibrarySongs(songs => songs.map(song => song.id === edited.id ? edited : song));
    setCurrentSong(song => song?.id === edited.id ? edited : song);
    setSelectedSong(song => song?.id === edited.id ? edited : song);
    const version = edited.activeVersion ?? 'original';
    setPlayQueue(queue => queue.some(song => song.id === edited.id && (song.activeVersion ?? 'original') !== version)
      ? queue.map(song => song.id === edited.id ? edited : song)
      : queue);
  }, []);

  // The interface scale kept from the last session, and Ctrl with plus, minus, nought or the wheel to change it.
  // The Winamp mode zooms the page for its skin and leaves the shortcuts alone while it is open.
  useEffect(() => {
    let scale = storedUiScale();
    applyUiScale(scale).catch((error) => console.error('[ERROR] the interface scale could not be applied:', error));
    const winampOpen = () => document.getElementById('webamp') !== null;
    const change = (next: number | null) => {
      if (next === null || next === scale) return;
      scale = next;
      setUiScale(next).catch((error) => console.error('[ERROR] the interface scale could not be applied:', error));
    };
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || winampOpen()) return;
      const next = scaleForKey(event.key, scale);
      if (next === null) return;
      event.preventDefault();
      change(next);
    };
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || winampOpen() || event.deltaY === 0) return;
      event.preventDefault();
      change(scaleForKey(event.deltaY < 0 ? '+' : '-', scale));
    };
    const onScale = (event: Event) => { scale = (event as CustomEvent<number>).detail; };
    // caught on the way down, so a panel that handles the wheel or a key itself does not keep the scale from changing
    window.addEventListener('keydown', onKey, { capture: true });
    window.addEventListener('wheel', onWheel, { passive: false, capture: true });
    window.addEventListener(UI_SCALE_EVENT, onScale);
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true });
      window.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener(UI_SCALE_EVENT, onScale);
    };
  }, []);

  // Theme Effect
  useEffect(() => {
    localStorage.setItem('theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark');
  };

  // URL Routing Effect
  useEffect(() => {
    let initial = true;
    const handleUrlChange = () => {
      const path = window.location.pathname;
      const params = new URLSearchParams(window.location.search);
      const restore = initial && path === '/';
      initial = false;

      if (path === '/create' || path === '/') {
        const restored = restore ? startupBrowserView() : 'create';
        setCurrentView(restored);
        if (restore && restored === 'library') {
          const url = new URL(window.location.href);
          url.pathname = '/library';
          window.history.replaceState(window.history.state, '', url);
        }
        setMobileShowList(false);
      } else if (path === '/library') {
        setCurrentView('library');
      } else if (path.startsWith('/playlist/')) {
        const playlistId = path.substring(10);
        if (playlistId) {
          setViewingPlaylistId(playlistId);
          setCurrentView('playlist');
        }
      } else if (path === '/search') {
        setCurrentView('search');
      } else if (path === '/news') {
        setCurrentView('news');
      } else if (path === '/tools' || path.startsWith('/tools/')) {
        const [, , routeTool] = path.split('/');
        const tool = TOOL_IDS.find(id => id === routeTool);
        const state = window.history.state as { toolsSongId?: string; recogniseSongId?: string } | null;
        const recogniseSongId = state?.recogniseSongId;
        setRecogniseReturn(tool === 'recognise' && typeof recogniseSongId === 'string'
          ? { songId: recogniseSongId, used: true }
          : null);
        setStemsSongId(typeof state?.toolsSongId === 'string' ? state.toolsSongId : null);
        setToolsTool(tool ?? null);
        if (path === '/tools') setToolsVisit(visit => visit + 1);
        setCurrentView('tools');
      } else if (path === '/adapters' || path === '/voices') {
        setCurrentView(path.slice(1) as View);
      }
    };

    handleUrlChange();

    window.addEventListener('popstate', handleUrlChange);
    return () => window.removeEventListener('popstate', handleUrlChange);
  }, []);


  // Player Logic
  // with no queue chosen the library plays, its songs without their stems
  const libraryQueue = useMemo(() => foldStems(librarySongs, librarySongs).songs, [librarySongs]);
  const getActiveQueue = () => (playQueue.length > 0 ? playQueue : libraryQueue);

  const handlePlaybackError = useCallback(async (
    audio: HTMLAudioElement, error: unknown, mayBeMissing: boolean, play: (audio: HTMLAudioElement) => Promise<void>,
  ) => {
    const loaded = loadedTrackRef.current;
    if (loaded?.recovery === 'checking') return;
    const unavailable = t('songNotAvailable');
    const activeVersion = loaded?.activeVersion ?? 'original';
    let missing = loaded?.recovery === 'missing' || (mayBeMissing && activeVersion !== 'original');
    if (mayBeMissing && loaded?.recovery === 'available') {
      const source = new URL(audio.src, audio.ownerDocument.baseURI);
      const songPath = encodeURIComponent(loaded.id);
      const path = `/v1/library/media/${songPath}`;
      const expected = new URL(apiUrl(path), audio.ownerDocument.baseURI);
      if (source.origin === expected.origin && expected.origin !== 'null' && source.pathname === path
          && source.searchParams.getAll('audioVersion').length === 1 && source.searchParams.get('audioVersion') === activeVersion) {
        loaded.recovery = 'checking';
        const { signal } = loaded.controller;
        // MediaError does not expose the HTTP status. HEAD checks it without downloading the audio again.
        try {
          const probe = new AbortController();
          const abortProbe = () => {
            clearTimeout(timer);
            probe.abort();
          };
          const timer = setTimeout(abortProbe, 5000);
          signal.addEventListener('abort', abortProbe, { once: true });
          let media: Response;
          try {
            media = await fetch(source.href, { method: 'HEAD', cache: 'no-store', signal: probe.signal });
          } finally {
            clearTimeout(timer);
            signal.removeEventListener('abort', abortProbe);
            if (probe.signal.aborted) missing = false;
          }
          if (signal.aborted) return;
          if (probe.signal.aborted) throw new Error('Media check timed out');
          if (activeVersion === 'original') {
            missing = media.status === 404;
            if (media.ok) {
              loaded.recovery = 'spent';
              const pending = pendingSeekRef.current;
              const seconds = typeof pending === 'number' ? pending
                : pending?.id === loaded.id && pending.version === activeVersion ? pending.seconds : audio.currentTime;
              const recoverySeek = { id: loaded.id, version: activeVersion, seconds };
              pendingSeekRef.current = recoverySeek;
              signal.addEventListener('abort', () => {
                if (pendingSeekRef.current === recoverySeek) pendingSeekRef.current = null;
              }, { once: true });
              const rate = audio.playbackRate;
              source.searchParams.set('v', `${source.searchParams.get('v') ?? ''}-${Date.now()}`);
              audio.src = source.href;
              audio.load();
              setLibraryPlaybackRate(audio, rate);
              if (loaded.wantsPlay) void play(audio);
              return;
            }
          } else if (media.status === 404) {
            const response = await fetch(apiUrl(`/v1/library/songs/${songPath}`), { cache: 'no-store', signal });
            if (!response.ok) throw new Error(libraryFailure(response.status, await response.text()));
            const record: NativeLibrarySong = await response.json();
            if (signal.aborted) return;
            const refreshed = mapNativeLibrarySong(record);
            const version = refreshed.activeVersion ?? 'original';
            if (refreshed.id === loaded.id && refreshed.audioUrl && version !== loaded.activeVersion
                && !(record.metadata && Object.hasOwn(record.metadata, 'deleted_at'))) {
              loaded.retryVersion = version;
              handleSongUpdate(refreshed);
              return;
            }
          }
        } catch (reason) {
          if (signal.aborted) return;
          loaded.recovery = 'spent';
          setIsPlaying(false);
          failureToast(missing ? unavailable : t('unableToPlay'), reason);
          return;
        }
        loaded.recovery = activeVersion === 'original' && missing ? 'missing' : 'spent';
      }
    }
    console.error('Playback failed:', error);
    showToast(missing ? unavailable : t('unableToPlay'), 'error');
    setIsPlaying(false);
  }, [failureToast, handleSongUpdate, showToast, t]);
  const onMediaFailure = useEffectEvent((audio: HTMLAudioElement) => {
    const error = audio.error;
    if (error && error.code !== MediaError.MEDIA_ERR_ABORTED) {
      void handlePlaybackError(audio, error, error.code === MediaError.MEDIA_ERR_NETWORK || error.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED, playAudio);
    }
  });
  const playAudio = useCallback(async function playAudio(audio: HTMLAudioElement): Promise<void> {
    const loaded = loadedTrackRef.current;
    const source = audio.src;
    try {
      await audio.play();
    } catch (err) {
      if (source !== audio.src || loaded !== loadedTrackRef.current || loaded?.controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      await handlePlaybackError(audio, err, err instanceof Error && err.name === 'NotSupportedError', playAudio);
    }
  }, [handlePlaybackError]);
  const playAudioFromEffect = useEffectEvent(playAudio);

  const playNext = useCallback(() => {
    if (!currentSong) return;
    const queue = getActiveQueue();
    if (queue.length === 0) return;

    const currentIndex = queueIndex >= 0 && queue[queueIndex]?.id === currentSong.id
      ? queueIndex
      : queue.findIndex(s => s.id === currentSong.id);
    if (currentIndex === -1) return;

    const audio = audioRef.current;
    if (repeatMode === 'one') {
      if (audio) {
        audio.currentTime = 0;
        void playAudio(audio);
      }
      return;
    }

    // Find next playable song (has audioUrl and not generating)
    const queueLen = queue.length;
    for (let i = 1; i <= queueLen; i++) {
      let nextIndex;
      if (isShuffle) {
        nextIndex = Math.floor(Math.random() * queueLen);
        if (queueLen > 1 && nextIndex === currentIndex) continue;
      } else {
        nextIndex = currentIndex + i;
        // In 'none' repeat mode, stop at end of queue
        if (repeatMode === 'none' && nextIndex >= queueLen) {
          setIsPlaying(false);
          return;
        }
        nextIndex = nextIndex % queueLen;
      }

      const candidate = queue[nextIndex];
      if (candidate.audioUrl && !candidate.isGenerating) {
        setQueueIndex(nextIndex);
        if (candidate === currentSong && isPlaying && audio) {
          audio.currentTime = 0;
          void playAudio(audio);
          return;
        }
        setCurrentSong(candidate);
        setIsPlaying(true);
        return;
      }
    }

    // No playable songs found
    setIsPlaying(false);
  }, [currentSong, queueIndex, isPlaying, isShuffle, repeatMode, playQueue, librarySongs, playAudio]);

  const playPrevious = useCallback(() => {
    if (!currentSong) return;
    const queue = getActiveQueue();
    if (queue.length === 0) return;

    const currentIndex = queueIndex >= 0 && queue[queueIndex]?.id === currentSong.id
      ? queueIndex
      : queue.findIndex(s => s.id === currentSong.id);
    if (currentIndex === -1) return;

    if (currentTime > 3) {
      if (audioRef.current) audioRef.current.currentTime = 0;
      return;
    }

    // Find previous playable song (has audioUrl and not generating)
    const queueLen = queue.length;
    for (let i = 1; i <= queueLen; i++) {
      let prevIndex;
      if (isShuffle) {
        prevIndex = Math.floor(Math.random() * queueLen);
        if (queueLen > 1 && prevIndex === currentIndex) continue;
      } else {
        prevIndex = currentIndex - i;
        // In 'none' repeat mode, stop at beginning of queue
        if (repeatMode === 'none' && prevIndex < 0) {
          if (audioRef.current) audioRef.current.currentTime = 0;
          return;
        }
        prevIndex = (prevIndex + queueLen) % queueLen;
      }

      const candidate = queue[prevIndex];
      if (candidate.audioUrl && !candidate.isGenerating) {
        setQueueIndex(prevIndex);
        setCurrentSong(candidate);
        setIsPlaying(true);
        return;
      }
    }

    // No playable songs found
    setIsPlaying(false);
  }, [currentSong, queueIndex, currentTime, isShuffle, repeatMode, playQueue, librarySongs]);

  useEffect(() => {
    playNextRef.current = playNext;
  }, [playNext]);

  // the "recently played" order reads when each song last played
  useEffect(() => {
    if (currentSong && isPlaying) notePlayed(currentSong.id);
  }, [currentSong?.id, isPlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  // Audio Setup
  useEffect(() => {
    audioRef.current = new Audio();
    audioRef.current.crossOrigin = "anonymous";
    const audio = audioRef.current;
    audio.volume = volume;
    // the equalizer and the visualisers hear the player through a Web Audio graph made when first needed
    registerPlayer(audio);

    const onTimeUpdate = () => setCurrentTime(audio.currentTime);
    const applyPendingSeek = () => {
      if (pendingSeekRef.current === null) return;
      if (audio.seekable.length === 0) return;
      const pending = pendingSeekRef.current;
      const media = loadedTrackRef.current;
      if (typeof pending !== 'number' && (media?.id !== pending.id || (media.activeVersion ?? 'original') !== pending.version)) {
        pendingSeekRef.current = null;
        return;
      }
      const target = typeof pending === 'number' ? pending : pending.seconds;
      const safeTarget = Number.isFinite(audio.duration)
        ? Math.min(Math.max(target, 0), audio.duration)
        : Math.max(target, 0);
      audio.currentTime = safeTarget;
      setCurrentTime(safeTarget);
      pendingSeekRef.current = null;
    };

    const onLoadedMetadata = () => {
      setDuration(audio.duration);
      applyPendingSeek();
    };

    const onCanPlay = () => {
      applyPendingSeek();
    };

    const onProgress = () => {
      applyPendingSeek();
    };

    const onEnded = () => {
      if (repeatModeRef.current === 'stop') {
        setIsPlaying(false);
        return;
      }
      playNextRef.current();
    };

    const onError = () => onMediaFailure(audio);

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('progress', onProgress);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      loadedTrackRef.current?.controller.abort();
      loadedTrackRef.current = null;
      audio.pause();
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('progress', onProgress);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, []);

  // Handle Playback State
  useEffect(() => {
    const audio = audioRef.current;
    const loadedTrack = loadedTrackRef.current;
    if (!audio) return;
    if (!currentSong?.audioUrl) {
      if (loadedTrack) {
        loadedTrack.controller.abort();
        loadedTrackRef.current = null;
        audio.pause();
      }
      return;
    }

    const loaded = loadLibraryTrack(audio, loadedTrack?.id ?? null, {
      id: currentSong.id, audioUrl: currentSong.audioUrl, activeVersion: currentSong.activeVersion,
    }, loadedTrack?.activeVersion);
    if (loaded) {
      loadedTrack?.controller.abort();
      const isRetry = loadedTrack?.id === currentSong.id && loadedTrack.retryVersion === (currentSong.activeVersion ?? 'original');
      loadedTrackRef.current = {
        id: currentSong.id, activeVersion: currentSong.activeVersion, controller: new AbortController(),
        recovery: isRetry ? 'spent' : 'available',
        wantsPlay: isPlaying,
      };
      setPlaybackRate(1);
    } else if (loadedTrack) {
      loadedTrack.wantsPlay = isPlaying;
      if (loadedTrack.recovery === 'checking' && isPlaying) return;
    }
    if (isPlaying) void playAudioFromEffect(audio);
    else if (!loaded) audio.pause();
  }, [currentSong, isPlaying]);

  // Handle Volume
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
    localStorage.setItem('volume', String(volume));
  }, [volume]);

  // a visualiser in its own window hears the player through this window
  useEffect(() => serveVisualizerFeed(), []);

  // Spacebar play/pause
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.code !== 'Space' || winampOn() || djModeOn()) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement)?.isContentEditable) return;
      if (flash.active) {
        if (e.target instanceof Element && e.target.closest('button, [role="button"], [contenteditable="true"]')) return;
        e.preventDefault();
        if (!e.repeat) flash.toggle();
        return;
      }
      e.preventDefault();
      if (currentSong) {
        if (currentSong.audioUrl) {
          setIsPlaying(prev => !prev);
        }
      } else {
        // No song selected — play first available
        const available = librarySongs.filter(s => s.audioUrl);
        if (available.length > 0) {
          playSong(available[0], available);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentSong, librarySongs, flash.active, flash.toggle]);


  const togglePlay = () => {
    const song = currentSong || selectedSong;
    if (!song) return;
    if (!song.audioUrl) {
      showToast(t('songNotAvailable'), 'error');
      return;
    }
    // If no currentSong yet, start playing the selected song
    if (!currentSong && song) {
      playSong(song);
      return;
    }
    setIsPlaying(!isPlaying);
  };

  const playFirst = () => {
    const available = librarySongs.filter(s => s.audioUrl);
    if (available.length > 0) {
      playSong(available[0], available);
    }
  };

  // The background mini-player never creates another audio stream. Commands
  // from the Windows tray are forwarded into exactly the same queue/control
  // functions used by the main player. Keep their latest closures without
  // resubscribing to a new Tauri event listener on every state change.
  const trayHandlers = useRef({ next: playNext, previous: playPrevious, toggle: togglePlay });
  trayHandlers.current = { next: playNext, previous: playPrevious, toggle: togglePlay };
  useEffect(() => observeTrayPlayerActions(action => {
    const winamp = winampOn() ? winampControl() : null;
    if (winamp) {
      const command = action === 'toggle'
        ? { action: winamp.state().playing ? 'pause' : 'play' }
        : { action };
      void winamp.set(command).catch(error => console.error('[tray player]', error));
      return;
    }
    if (action === 'next') trayHandlers.current.next();
    else if (action === 'previous') trayHandlers.current.previous();
    else trayHandlers.current.toggle();
  }), []);

  // The main audio element stays mounted when Tauri hides the window.
  // Send metadata only when the song/playing state changes, not on each time tick.
  useEffect(() => {
    if (winampOn()) return; // Winamp owns playback while its own player is open.
    void publishTrayPlayback({
      title: currentSong?.title ?? null,
      playing: isPlaying,
      playable: Boolean(currentSong?.audioUrl) && !currentSong?.isGenerating,
    });
  }, [currentSong?.id, currentSong?.title, currentSong?.audioUrl, currentSong?.isGenerating, isPlaying]);

  const playSong = (song: Song, list?: Song[]) => {
    const nextQueue = list && list.length > 0
      ? list
      : (playQueue.length > 0 && playQueue.some(s => s.id === song.id))
          ? playQueue
          : (libraryQueue.some(s => s.id === song.id) ? libraryQueue : [song]);
    const nextIndex = nextQueue.findIndex(s => s.id === song.id);
    setPlayQueue(nextQueue);
    setQueueIndex(nextIndex);
    if (list) setQueuePlaylistId(null);

    if (currentSong?.id !== song.id) {
      const updatedSong = { ...song, viewCount: (song.viewCount || 0) + 1 };
      setCurrentSong(updatedSong);
      setSelectedSong(updatedSong);
      setIsPlaying(true);
      updateLibrarySongs(songs => songs.map(s => s.id === song.id ? { ...s, viewCount: updatedSong.viewCount } : s));
    } else {
      togglePlay();
    }
    if (currentSong?.id === song.id) {
      setSelectedSong(song);
    }
  };

  const playFromPlaylist = (playlistId: string) => (song: Song, list?: Song[]) => {
    playSong(song, list);
    setQueuePlaylistId(playlistId);
  };

  // "play next" goes right after the song playing, "add to queue" to the end of what plays
  const queueSongs = (chosen: Song[], next: boolean): { count: number; started: boolean } => {
    const playable = chosen.filter(song => song.audioUrl && !song.isGenerating && song.id !== currentSong?.id);
    if (!playable.length) throw new Error(t('nothingToQueue'));
    if (!currentSong) {
      playSong(playable[0], playable);
      return { count: playable.length, started: true };
    }
    const active = getActiveQueue();
    const base = active.some(s => s.id === currentSong.id) ? active : [currentSong, ...active];
    const ids = new Set(playable.map(s => s.id));
    const rest = base.filter(s => !ids.has(s.id));
    const at = next ? rest.findIndex(s => s.id === currentSong.id) + 1 : rest.length;
    const nextQueue = [...rest.slice(0, at), ...playable, ...rest.slice(at)];
    setPlayQueue(nextQueue);
    setQueueIndex(nextQueue.findIndex(s => s.id === currentSong.id));
    return { count: playable.length, started: false };
  };
  const queueFromWindow = (chosen: Song[], next: boolean) => {
    try {
      const { count, started } = queueSongs(chosen, next);
      showToast((started ? t('queueStarted') : next ? t('queuedNext') : t('queuedLast')).replace('{count}', String(count)));
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const libraryLookup = useRef(0);
  const openLibrarySong = async (songId: string): Promise<
    { status: 'opened' | 'missing' | 'superseded' } | { status: 'binned'; title: string }
  > => {
    const lookup = ++libraryLookup.current;
    try {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}`);
      if (lookup !== libraryLookup.current) return { status: 'superseded' };
      if (response.status === 404) return { status: 'missing' };
      if (!response.ok) throw new Error(libraryFailure(response.status, await response.text()));
      const record: NativeLibrarySong = await response.json();
      if (lookup !== libraryLookup.current) return { status: 'superseded' };
      if (record.metadata && Object.hasOwn(record.metadata, 'deleted_at')) {
        return { status: 'binned', title: record.title };
      }
      const song = mapNativeLibrarySong(record);
      if (!librarySongsNow()?.some(entry => entry.id === song.id)) {
        try {
          await queryClient.invalidateQueries(librarySongQuery, { throwOnError: true });
          if (lookup !== libraryLookup.current) return { status: 'superseded' };
          if (!librarySongsNow()?.some(entry => entry.id === song.id)) return { status: 'missing' };
        } catch (reason) {
          if (lookup !== libraryLookup.current) return { status: 'superseded' };
          failureToast(failureStrings[language].songs, reason);
        }
      }
      handleOpenLibraryTake(song);
      if (librarySongsNow()?.some(entry => entry.id === song.id)) setLibraryReveal({ songId });
      return { status: 'opened' };
    } catch (reason) {
      if (lookup !== libraryLookup.current) return { status: 'superseded' };
      throw reason;
    }
  };

  const showLibrarySong = useEffectEvent(async (songId: string) => {
    const strings = toolResultStrings[language];
    try {
      const result = await openLibrarySong(songId);
      if (result.status === 'missing') showToast(strings.songGone, 'info');
      if (result.status === 'binned') {
        showToast(t('songDeleted'), 'error', {
          label: t('trashRestore'),
          onClick: () => {
            void restoreTrashedSong(songId).then(() => {
              libraryChanged();
              showToast(t('trashRestored').replace('{title}', result.title));
            }).catch((reason: unknown) => failureToast(failureStrings[language].songRestore, reason));
          },
        });
      }
    } catch (reason) {
      failureToast(strings.songOpenFailed, reason);
    }
  });
  useEffect(() => {
    const show = (event: Event) => {
      const songId = (event as CustomEvent<{ songId: string }>).detail?.songId;
      if (typeof songId === 'string') void showLibrarySong(songId);
    };
    window.addEventListener('yue:show-song', show);
    return () => window.removeEventListener('yue:show-song', show);
  }, []);
  useEffect(() => {
    // The library installs its reveal listener when the view mounts.
    if (libraryReveal) window.dispatchEvent(new CustomEvent('yue:library-reveal', { detail: libraryReveal }));
  }, [libraryReveal]);

  // An agent connected over MCP works this window like a user
  const VIEWS: View[] = ['create', 'library', 'tools', 'adapters', 'voices', 'playlist', 'search', 'news'];
  const songById = (id: unknown) => {
    const song = librarySongs.find(entry => entry.id === id);
    if (!song) throw new Error(`No song ${String(id)} in the library; library_songs_list gives the ids.`);
    return song;
  };
  useBridgeCommand('navigate', async ({ view, song_id }) => {
    if (song_id !== undefined) {
      if (view !== 'library') throw new Error('song_id is for the library view');
      if (typeof song_id !== 'string') throw new Error('song_id must be a string');
      const result = await openLibrarySong(song_id);
      if (result.status === 'missing') throw new Error(`song not found: ${song_id}`);
      if (result.status === 'binned') throw new Error(`"${result.title}" is in the library's bin; restore it in Library - Bin to work with it`);
      if (result.status === 'superseded') return { text: `Opening song ${song_id} was superseded by another lookup.` };
      return { text: `On library, song ${song_id} open.` };
    }
    if (!VIEWS.includes(view as View)) throw new Error(`Pages: ${VIEWS.join(', ')}.`);
    setCurrentView(view as View);
    return { text: `On ${String(view)}.` };
  });
  useBridgeCommand('notify', ({ text, tone }) => {
    const kind: ToastType = tone === 'error' || tone === 'success' ? tone : 'info';
    showToast(String(text ?? ''), kind);
    return { text: 'Shown.' };
  });
  useBridgeCommand('open_settings', ({ section }) => {
    if (section != null) {
      if (!isSettingsTarget(section)) throw new Error(`Unknown settings section: ${String(section)}`);
      setSettingsSection(section);
    }
    setShowSettingsModal(true);
    return { text: 'Settings are open.' };
  });
  useBridgeCommand('player_state', () => winampControl() ? { winamp: true, ...winampControl()!.state() } : ({
    song: currentSong ? { id: currentSong.id, title: currentSong.title } : null,
    playing: isPlaying,
    position_seconds: Math.round(currentTime * 10) / 10,
    duration_seconds: Math.round(duration * 10) / 10,
    volume,
    shuffle: isShuffle,
    repeat: repeatMode,
    queue: playQueue.length,
  }));
  // while the Winamp mode is on, Winamp is the player the agent drives
  const inWinamp = async (change: Record<string, unknown>) => ({ text: `Winamp: ${await winampControl()!.set(change)}` });
  useBridgeCommand('player_play', ({ song_id, song_ids, stem }) => {
    // the player is the person's: what they are listening to is never switched or paused by an agent
    const winamp = winampControl()?.state();
    const listeningTo = winamp
      ? (winamp.playing ? ((winamp.song as { title?: string } | null)?.title ?? '') : null)
      : (currentSong && isPlaying ? currentSong.title : null);
    if (listeningTo !== null) {
      return { text: `The person is listening${listeningTo ? ` to ${listeningTo}` : ''}; the player was left as it is. Do not start songs while they listen.` };
    }
    if (Array.isArray(song_ids) && song_ids.length) {
      // a list of songs becomes the queue, played from its first
      const list = song_ids.map((id) => songById(id)).filter((song) => song.audioUrl);
      if (!list.length) throw new Error('None of those songs has audio to play.');
      if (winampControl()) return inWinamp({ song_ids: list.map((song) => song.id) });
      playSong(list[0], list);
      return { text: `Playing ${list.length} song(s) from ${list[0].title}.` };
    }
    if (winampControl() && !stem) return inWinamp(song_id ? { song_id } : { action: 'play' });
    if (song_id && stem) {
      // one separated stem of the song, played on its own
      const song = songById(song_id);
      const take: Song = { ...song, id: `${song.id}#${String(stem)}`, title: `${song.title} · ${String(stem)}`, audioUrl: apiUrl(`/v1/library/songs/${encodeURIComponent(song.id)}/stems/${encodeURIComponent(String(stem))}`) };
      playSong(take, [take]);
      return { text: `Playing the ${String(stem)} stem of ${song.title}.` };
    }
    if (song_id) {
      const song = songById(song_id);
      if (currentSong?.id !== song.id) playSong(song);
      else setIsPlaying(true);
      return { text: `Playing ${song.title}.` };
    }
    if (!currentSong) throw new Error('Nothing is loaded; pass song_id.');
    setIsPlaying(true);
    return { text: `Playing ${currentSong.title}.` };
  });
  useBridgeCommand('player_pause', () => {
    if (winampControl()) return inWinamp({ action: 'pause' });
    setIsPlaying(false);
    return { text: 'Paused.' };
  });
  useBridgeCommand('player_seek', ({ seconds }) => {
    if (winampControl()) return inWinamp({ seek_seconds: Number(seconds) || 0 });
    handleSeek(Number(seconds) || 0);
    return { text: `At ${Number(seconds) || 0} s.` };
  });
  useBridgeCommand('player_next', () => {
    if (winampControl()) return inWinamp({ action: 'next' });
    playNext();
    return { text: 'Next song.' };
  });
  useBridgeCommand('player_queue_add', ({ song_ids, next }) => {
    if (!Array.isArray(song_ids) || !song_ids.length) throw new Error('song_ids takes the songs to queue.');
    const list = song_ids.map((id) => songById(id));
    if (winampControl()) return inWinamp({ append_song_ids: list.map((song) => song.id) });
    const { count, started } = queueSongs(list, Boolean(next));
    return { text: started ? `Nothing was playing: ${count} song(s) became the queue and the first plays.` : `${count} song(s) ${next ? 'play next' : 'are at the end of the queue'}.` };
  });
  useBridgeCommand('player_previous', () => {
    if (winampControl()) return inWinamp({ action: 'previous' });
    playPrevious();
    return { text: 'Previous song.' };
  });
  useBridgeCommand('player_set', ({ volume: level, shuffle, repeat }) => {
    if (winampControl()) {
      return inWinamp({
        ...(level !== undefined ? { volume: Number(level) } : {}),
        ...(shuffle !== undefined ? { shuffle: Boolean(shuffle) } : {}),
        ...(repeat === 'none' || repeat === 'all' ? { repeat: repeat === 'all' } : {}),
      });
    }
    if (level !== undefined) setVolume(Math.max(0, Math.min(1, Number(level))));
    if (shuffle !== undefined) setIsShuffle(Boolean(shuffle));
    if (repeat === 'none' || repeat === 'all' || repeat === 'one' || repeat === 'stop') setRepeatMode(repeat);
    return { text: 'Set.' };
  });
  useBridgeCommand('video_open', async ({ song_id }) => {
    if (!librarySongs.some(entry => entry.id === song_id)) {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(String(song_id))}`);
      const binned = response.ok ? await response.json() as { title?: string; metadata?: { deleted_at?: unknown } } : null;
      if (binned?.metadata?.deleted_at) throw new Error(`"${binned.title ?? ''}" is in the library's bin; restore it in Library - Bin to work with it`);
    }
    const song = songById(song_id);
    setSongForVideo(song);
    return { text: `The video editor is open for ${song.title}.` };
  });
  useBridgeCommand('video_close', () => {
    setSongForVideo(null);
    return { text: 'The video editor is closed.' };
  });

  const handleSeek = (time: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isNaN(audio.duration) || audio.readyState < 1 || audio.seekable.length === 0) {
      pendingSeekRef.current = time;
      return;
    }
    audio.currentTime = time;
    setCurrentTime(time);
  };

  const { setSongLiked, toggleLike, setSongRating, unlikeSongs } = useSongReactions(t, showToast);

  const handleDeleteSong = (song: Song) => {
    handleDeleteSongs([song]);
  };

  const moveSongsToTrash = async (songsToDelete: Song[], fromComparison = false) => {
    const { removed, restore, failed } = await trashNativeSongs(songsToDelete);

    if (removed.size > 0) {
      updateLibrarySongs(songs => songs.filter(song => !removed.has(song.id)));

      if (selectedSong?.id && removed.has(selectedSong.id)) {
        setSelectedSong(null);
      }

      if (currentSong?.id && removed.has(currentSong.id)) {
        setCurrentSong(null);
        pausePlayer();
        if (audioRef.current) {
          audioRef.current.src = '';
          loadedTrackRef.current?.controller.abort();
          loadedTrackRef.current = null;
        }
      }

      setPlayQueue(prev => prev.filter(song => !removed.has(song.id)));
    }

    // what went to the bin comes back from the message, with its stems
    const undo = restore.length > 0 ? {
      label: t('undo'),
      onClick: () => {
        void Promise.all(restore.map(id => restoreTrashedSong(id)))
          .then(() => { libraryChanged(); showToast(t('songsRestored')); })
          .catch((error: unknown) => failureToast(failureStrings[language].songRestore, error));
      },
    } : undefined;
    if (failed.length > 0) {
      if (fromComparison) throw new Error(t('compareSaveError'));
      showToast(t('songsDeletedPartial').replace('{succeeded}', String(songsToDelete.length - failed.length)).replace('{total}', String(songsToDelete.length)), 'error', undo);
    } else {
      showToast(t(songsToDelete.length === 1 ? 'songDeleted' : 'songsDeletedSuccess'), 'success', undo);
    }
  };

  const handleDeleteSongs = (songsToDelete: Song[]) => {
    if (songsToDelete.length === 0) return;

    const ended = songsToDelete.filter(isEndedCard);
    const finished = songsToDelete.filter(song => !isCard(song));
    const clearEnded = async () => {
      const ids = [...new Set(ended.map(song => song.jobId || song.id))];
      await Promise.all(ids.map(id => generations.reset(id)));
      setSelectedSong(current => current && ended.some(song => song.id === current.id) ? null : current);
    };
    // Ended jobs are not library songs and must never be sent to the trash API.
    if (!finished.length) { void clearEnded(); return; }
    const days = setupQuery.data?.trash_days;
    if (days === undefined) {
      showToast(t('serviceUnavailable'), 'error');
      return;
    }
    const isSingle = songsToDelete.length === 1;
    const title = isSingle ? t('confirmDeleteTitle') : t('confirmDeleteManyTitle');
    const message = deleteQuestion(t, finished, days) + (ended.length ? `\n${t('removeGeneration')}: ${ended.length}` : '');

    setConfirmDialog({
      title,
      message,
      onConfirm: async () => {
        setConfirmDialog(null);
        await clearEnded();
        await moveSongsToTrash(finished);
      },
    });
  };

  const createPlaylist = async (name: string, description: string, kind: 'playlist' | 'album') => {
    try {
      const playlist = await createNativePlaylist(name, description, songsToAddToPlaylist.map(song => song.id), kind);
      if (kind === 'album') libraryChanged();
      else updateLibraryPlaylists(prev => [playlist, ...prev]);
      setSongsToAddToPlaylist([]);
      showToast(t(collectionToastKey(kind, 'created')));
    } catch (error) {
      console.error('Create collection error:', error);
      showToast(t(collectionToastKey(kind, 'createFailed')), 'error');
    }
  };

  // A playlist made from the create form, for the songs still to come.
  const createEmptyPlaylist = async (name: string, description: string): Promise<Playlist | null> => {
    try {
      const playlist = await createNativePlaylist(name, description, []);
      updateLibraryPlaylists(prev => [playlist, ...prev]);
      showToast(t('playlistCreated'));
      return playlist;
    } catch (error) {
      console.error('Create playlist error:', error);
      showToast(t('failedToCreatePlaylist'), 'error');
      return null;
    }
  };

  const openAddToCollectionModal = (chosen: Song | Song[], kind: 'playlist' | 'album') => {
    setSongsToAddToPlaylist(Array.isArray(chosen) ? chosen : [chosen]);
    setAddCollectionKind(kind);
    setIsAddToPlaylistModalOpen(true);
  };
  const openAddToPlaylistModal = (chosen: Song | Song[]) => openAddToCollectionModal(chosen, 'playlist');
  const openAddToAlbumModal = (chosen: Song | Song[]) => openAddToCollectionModal(chosen, 'album');

  const reorderAlbums = async (from: string, to: string) => {
    if (albumOrderBusy.current) return;
    const sorted = moveAlbum(playlists, from, to);
    if (sorted === playlists) return;
    albumOrderBusy.current = true;
    updateLibraryPlaylists(current => moveAlbum(current, from, to));
    try {
      const persisted = await reorderNativeAlbums(sorted.filter(item => item.kind === 'album').map(item => item.id));
      // Only apply order to the current rows; track list edits can arrive during the write.
      updateLibraryPlaylists(current => {
        const rank = new Map(persisted.filter(item => item.kind === 'album').map((item, index) => [item.id, index]));
        const ordered = current.filter(item => item.kind === 'album')
          .sort((left, right) => (rank.get(left.id) ?? rank.size) - (rank.get(right.id) ?? rank.size));
        let index = 0;
        return current.map(item => item.kind === 'album' ? ordered[index++] : item);
      });
    } catch (error) {
      failureToast(failureStrings[language].albumReorder, error);
      libraryChanged();
    } finally {
      albumOrderBusy.current = false;
    }
  };

  const addSongToPlaylist = async (playlistId: string) => {
    if (songsToAddToPlaylist.length === 0) return;
    try {
      const playlist = playlists.find(item => item.id === playlistId);
      if (!playlist) throw new Error('Playlist was not found in the local library');
      const had = new Set(playlist.songIds || []);
      const fresh = Array.from(new Set(songsToAddToPlaylist.map(song => song.id))).filter(id => !had.has(id));
      if (fresh.length) {
        const updated = await updateNativePlaylist(playlist.id, playlist, [...(playlist.songIds || []), ...fresh]);
        updateLibraryPlaylists(prev => prev.map(item => item.id === updated.id ? updated : item));
      }
      const already = songsToAddToPlaylist.length - fresh.length;
      const kind = playlist.kind ?? 'playlist';
      const added = fresh.length === 0
        ? t(collectionToastKey(kind, songsToAddToPlaylist.length === 1 ? 'alreadyOne' : 'alreadyMany')).replace('{name}', playlist.name)
        : t(collectionToastKey(kind, 'added')).replace('{count}', String(fresh.length)).replace('{name}', playlist.name);
      showToast(already && fresh.length ? `${added} ${t('songsAlreadyThere').replace('{count}', String(already))}` : added, fresh.length ? 'success' : 'info', {
        label: t('openPlaylist'),
        onClick: () => handleNavigateToPlaylist(playlist.id),
      });
      setSongsToAddToPlaylist([]);
    } catch (error) {
      console.error('Add song error:', error);
      showToast(t('failedToAddSong'), 'error');
    }
  };

  const handleNavigateToPlaylist = (playlistId: string) => {
    setViewingPlaylistId(playlistId);
    setCurrentView('playlist');
    window.history.pushState({}, '', `/playlist/${playlistId}`);
  };





  const navigateToLibrary = () => {
    setViewingPlaylistId(null);
    setCurrentView('library');
    if (window.location.pathname !== '/library') window.history.pushState({}, '', '/library');
  };

  const openCoverRegen = (song: Song) => {
    // Cover work is non-destructive, so playback deliberately keeps running.
    setSongForCoverRegen(song);
  };

  // Apply the new cover URL to local state without a full /api/songs reload
  // (the backend already wrote songs.cover_url; we just need the UI to
  // reflect it). Cache-bust by appending a timestamp so <img> re-fetches.
  const applyCoverUpdate = useCallback((songId: string, coverUrl: string) => {
    const bust = `${coverUrl}${coverUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    updateLibrarySongs(songs => songs.map(s => s.id === songId ? { ...s, coverUrl: bust } : s));
    setSelectedSong(prev => prev?.id === songId ? { ...prev, coverUrl: bust } : prev);
  }, []);

  // Background work reports its outcome here once, and the toast goes away.
  useEffect(() => {
    const onToast = (event: Event) => {
      const { message, type, action } = (event as CustomEvent<{ message: string; type?: ToastType; action?: ToastAction }>).detail;
      showToast(message, type ?? 'info', action);
    };
    window.addEventListener('yue:toast', onToast);
    return () => window.removeEventListener('yue:toast', onToast);
  }, []);

  // A track sent to be covered, or a score to sing, opens the form it lands in
  // and waits there as a request until the form takes it.
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null);
  const onScoreEditorOpened = useCallback((id: number) => {
    setCreateRequest(current => current?.kind === 'score' && current.edit && current.id === id ? null : current);
  }, []);
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (event.type === 'yue:cross-model-cover' && detail?.song) {
        setCreateRequest({ id: Date.now(), kind: 'cross-model-cover', song: detail.song });
      } else if (event.type === 'yue:transcribe-song' && detail?.song) {
        setCreateRequest({ id: Date.now(), kind: 'transcribe', song: detail.song, melodyOnly: Boolean(detail.melodyOnly), instrumental: detail.instrumental === true });
      } else if (event.type === 'yue:use-score' && detail?.abc) {
        setCreateRequest({ id: Date.now(), kind: 'score', abc: detail.abc, cot: detail.cot, lyrics: detail.lyrics, title: detail.title, edit: Boolean(detail.edit) });
      } else if (event.type === 'yue:cover-midi' && detail?.song) {
        setCreateRequest({ id: Date.now(), kind: 'midi', song: detail.song });
      } else if (event.type === 'yue:resing' && detail?.song) {
        setCreateRequest({ id: Date.now(), kind: 'resing', song: detail.song });
      } else if (event.type === 'yue:use-lyrics') {
        if (typeof detail?.text !== 'string') return;
        if (typeof detail.songId === 'string') {
          setRecogniseReturn({ songId: detail.songId, used: false });
          const path = window.location.pathname;
          if (path === '/tools' || path.startsWith('/tools/')) {
            window.history.replaceState({ ...window.history.state, recogniseSongId: detail.songId }, '', '/tools/recognise');
          }
        }
        setCreateRequest({ id: Date.now(), kind: 'lyrics', text: detail.text });
      }
      setCurrentView('create');
      if (window.innerWidth < 768) setMobileShowList(false);
    };
    window.addEventListener('yue:cross-model-cover', open);
    window.addEventListener('yue:transcribe-song', open);
    window.addEventListener('yue:use-score', open);
    window.addEventListener('yue:cover-midi', open);
    window.addEventListener('yue:resing', open);
    window.addEventListener('yue:use-lyrics', open);
    return () => {
      window.removeEventListener('yue:use-lyrics', open);
      window.removeEventListener('yue:resing', open);
      window.removeEventListener('yue:cross-model-cover', open);
      window.removeEventListener('yue:transcribe-song', open);
      window.removeEventListener('yue:use-score', open);
      window.removeEventListener('yue:cover-midi', open);
    };
  }, []);

  // Render Layout Logic
  // The create page stays mounted once the engine is up, hidden while another
  // page shows: leaving it for the library used to throw away the style, the
  // lyrics, the score and every setting typed into it.
  const createKept = nativeModels !== 'offline' && (nativeSetupReady || enteredOtherEditor);
  const queuedScoreComposition = useScoreCompositionQueue(generations.queueBusy, createKept);
  const showingCreate = !['tools', 'adapters', 'voices', 'library', 'playlist', 'search', 'news'].includes(currentView);
  const pageTitle = {
    create: t('createMusic'),
    library: t('library'),
    tools: t('toolsHeading'),
    adapters: t('adaptersNav'),
    voices: voicesPageStrings[language].nav,
    playlist: playlists.find(playlist => playlist.id === viewingPlaylistId)?.name ?? t('playlist'),
    search: t('search'),
    news: t('news'),
  }[currentView];

  // the details show the library's copy of the song, so a cover or a rename
  // made after it was opened appears there too
  const selectedShown = selectedSong ? librarySongs.find(song => song.id === selectedSong.id) ?? selectedSong : null;
  const playSoundCue = (song: Song, seconds: number) => {
    const version = song.activeVersion ?? 'original';
    if (!song.audioUrl || selectedShown?.id !== song.id || (selectedShown.activeVersion ?? 'original') !== version) return;
    const loaded = loadedTrackRef.current;
    const audio = audioRef.current;
    const ready = currentSong?.id === song.id && loaded?.id === song.id && (loaded.activeVersion ?? 'original') === version
      && audio && !Number.isNaN(audio.duration) && audio.readyState >= 1 && audio.seekable.length > 0;
    if (ready) {
      pendingSeekRef.current = null;
      handleSeek(seconds);
    } else {
      // Never apply a cue to the next recording if the user switches while it loads.
      pendingSeekRef.current = { id: song.id, version, seconds };
    }
    if (currentSong?.id !== song.id) playSong(song);
    else {
      if ((currentSong.activeVersion ?? 'original') !== version) setCurrentSong(song);
      setIsPlaying(true);
    }
  };

  // the song details beside the list, on a window wide enough for them
  const sidePanel = showRightSidebar && selectedShown && (
    <>
    {rightPanel.handle}
    <div
      className="hidden xl:block min-h-0 min-w-0 shrink-0 h-full bg-zinc-50 dark:bg-suno-panel relative z-10 transition-colors duration-300"
      style={{ width: rightPanel.width }}
    >
      <RightSidebar
        song={selectedShown}
        onSoundCue={winampOn() || djModeOn() ? undefined : playSoundCue}
        onClose={() => setShowRightSidebar(false)}
        onOpenCoverRegen={() => selectedSong && openCoverRegen(selectedSong)}
        onReuse={handleReuse}
        onSongUpdate={handleSongUpdate}
        isLiked={selectedSong ? likedSongIds.has(selectedSong.id) : false}
        onToggleLike={toggleLike}
        onUnlike={id => unlikeSongs([id])}
        onRate={setSongRating}
        onPlay={playSong}
        isPlaying={isPlaying}
        currentSong={currentSong}
      />
    </div>
    </>
  );

  const renderContent = (view: typeof currentView = currentView) => {
    switch (view) {
      case 'tools':
        return <StudioToolsPanel key={toolsVisit} initialSongId={recogniseReturn?.songId ?? stemsSongId} initialTool={recogniseReturn ? 'recognise' : toolsTool}
          onRecogniseSongChange={songId => {
            const path = window.location.pathname;
            if (path !== '/tools' && path !== '/tools/recognise') return;
            window.history.replaceState({ ...window.history.state, recogniseSongId: songId }, '', '/tools/recognise');
            setRecogniseReturn({ songId, used: true });
          }}
          onGenerateEffect={generations.generate} generationBusy={generations.queueBusy} />;

      case 'adapters':
        return <AdaptersPage />;

      case 'voices':
        return <VoicesPage key={rvcSongId ?? ''} initialSongId={rvcSongId ?? undefined} onSaved={libraryChanged} onDisplayedJobChange={setDisplayedRvcJobId}
          onPlaySong={songId => { const song = librarySongs.find(entry => entry.id === songId); if (song) playSong(song); }} />;

      case 'library': {
        return (
          <div className="relative flex h-full min-h-0 min-w-0 w-full overflow-hidden">
          <LibraryView
            legacySources={legacySources}
            allSongs={librarySongs}
            likedSongs={likedSongs}
            playlists={playlists}
            onPlaySong={playSong}
            currentSong={currentSong}
            isPlaying={isPlaying}
            onCreatePlaylist={() => {
              setSongsToAddToPlaylist([]);
              setCreatingCollectionKind('playlist');
              setIsCreatePlaylistModalOpen(true);
            }}
            onCreateAlbum={() => {
              setSongsToAddToPlaylist([]);
              setCreatingCollectionKind('album');
              setIsCreatePlaylistModalOpen(true);
            }}
            onReorderAlbums={reorderAlbums}
            onSelectPlaylist={(p) => handleNavigateToPlaylist(p.id)}
            onPlayPlaylist={(p, songs) => playFromPlaylist(p.id)(songs[0], songs)}
            onError={message => showToast(message, 'error')}
            onToast={(message, type) => showToast(message, type)}
            onImported={count => { libraryChanged(); showToast(t('importedToLibrary').replace('{count}', String(count))); }}
            likedSongIds={likedSongIds}
            onToggleLike={toggleLike}
            onAddToPlaylist={openAddToPlaylistModal}
            onAddToAlbum={openAddToAlbumModal}
            onDeleteMany={handleDeleteSongs}
            onMidiMany={transcribeManyToMidi}
            selectedSong={selectedSong}
            onSelect={handleShowDetails}
            onShowDetails={toggleLibraryDetails}
            onOpenCoverRegen={openCoverRegen}
            detailsSongId={(hasSidePanel ? showRightSidebar : showMobileDetails) ? selectedSong?.id ?? null : null}
          />
          {sidePanel}
          </div>
        );
      }

      case 'playlist':
        if (!viewingPlaylistId) return null;
        return (
          <div className="relative flex h-full min-h-0 min-w-0 w-full overflow-hidden">
            <div className="min-w-0 flex-1 overflow-hidden">
              <PlaylistDetail
                playlistId={viewingPlaylistId}
                onBack={navigateToLibrary}
                onPlaySong={playFromPlaylist(viewingPlaylistId)}
                onTogglePlayback={togglePlay}
                onCreateHere={() => {
                  chooseCreatePlaylist(viewingPlaylistId);
                  setCurrentView('create');
                  setMobileShowList(false);
                }}
                onReuseHere={(song, seedMode) => {
                  chooseCreatePlaylist(viewingPlaylistId);
                  handleReuse(song, seedMode);
                }}
                currentSong={currentSong}
                isPlaying={isPlaying}
                notify={showToast}
                onSelect={handleShowDetails}
                selectedSong={selectedSong}
                onToggleLike={toggleLike}
                onOpenCoverRegen={openCoverRegen}
                onSongUpdate={handleSongUpdate}
                onOpenLibraryTake={handleOpenLibraryTake}
                onError={message => showToast(message, 'error')}
              />
            </div>
            {sidePanel}
          </div>
        );

      case 'search':
        return (
          <SearchPage
            query={searchQuery}
            onQueryChange={setSearchQuery}
            songs={librarySongs}
            playlists={playlists}
            onPlaySong={playSong}
            currentSong={currentSong}
            isPlaying={isPlaying}
            onNavigateToPlaylist={handleNavigateToPlaylist}
          />
        );

      case 'news':
        return <NewsPage onOpen={openHubTarget} />;

      case 'create':
      default:
        // Two different situations, two different screens: nothing installed
        // is a decision to make, and an engine coming up is a wait to sit
        // through. They used to be the same page, which made a running studio
        // look like it owed 26 GB.
        if (nativeModels === 'offline') return <StudioOffline />;
        if (!nativeSetupReady && !enteredOtherEditor && setupQuery.data?.engine_paused !== true) {
          // Until the studio has answered, and while the engine is coming up,
          // this is a wait - not a decision. The download page appears only
          // when components are genuinely missing.
          return (
            <div className="flex h-full min-h-0 min-w-0 flex-col">
              {nativeModels !== 'unknown' && (
                <div className="flex flex-wrap justify-center gap-x-1 px-4 py-2">
                  <button type="button" onClick={() => chooseMusicEngine('openrouter')}
                    className="rounded-lg px-3 py-2 text-sm font-medium text-pink-600 hover:underline dark:text-pink-400">
                    {t('lmProvider.useOpenRouter')}
                  </button>
                  {Object.entries(profileMusicEngines).map(([engine, label]) => (
                    <button key={engine} type="button" onClick={() => { if (isMusicEngine(engine)) chooseMusicEngine(engine); }}
                      className="rounded-lg px-3 py-2 text-sm font-medium text-pink-600 hover:underline dark:text-pink-400">
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <div className="min-h-0 flex-1">
                {nativeModels === 'missing'
                  ? <SetupGate onReady={() => setNativeSetupReady(true)} />
                  : <EngineStarting onReady={() => setNativeSetupReady(true)} />}
              </div>
            </div>
          );
        }
        return (
          <div className="relative flex min-h-0 min-w-0 flex-1">
            <div ref={setCreateArea} className="flex min-h-0 min-w-0 flex-1">
            {/* Create Panel */}
            <div
              className={`
                ${mobileShowList ? 'hidden md:flex' : 'flex w-full'}
                min-h-0 min-w-0 shrink-0 flex-col bg-zinc-50 dark:bg-suno-panel relative z-10 transition-colors duration-300
              `}
              style={window.innerWidth >= 768 ? { width: leftPanel.width, maxWidth: `calc(100% - ${LIST_MIN_WIDTH + PANEL_DIVIDER_WIDTH}px)` } : undefined}
            >
              <CreatePanel
                musicEngine={musicEngine}
                onMusicEngineChange={chooseMusicEngine}
                onPairBadge={setPairBadge}
                onOpenEngines={(engine) => {
                  setSettingsSection('engines:' + engine);
                  setShowSettingsModal(true);
                }}
                onGenerate={generations.generate}
                onGenerateFlashStream={request => void generations.generate(request, flash.preview)}
                onCancelJob={generations.cancel}
                onCancelAll={() => void generations.cancelAll()}
                isGenerating={generations.isGenerating}
                generationPaused={generations.generationPaused}
                activeJobCount={generations.activeJobCount}
                queueBusy={generations.queueBusy}
                queuedScoreComposition={queuedScoreComposition}
                initialData={reuseData}
                request={createRequest}
                onScoreEditorOpened={onScoreEditorOpened}
                playlists={playlists}
                onCreatePlaylist={createEmptyPlaylist}
                playlistId={createPlaylistId}
                onChoosePlaylist={chooseCreatePlaylist}
              />
            </div>
            {leftPanel.handle}

            {/* Song List */}
            <div className={`
              ${!mobileShowList ? 'hidden md:flex' : 'flex'}
              min-h-0 min-w-0 flex-1 flex-col h-full overflow-hidden bg-white dark:bg-suno transition-colors duration-300
            `}>
              <div className="shrink-0 px-4 pt-3 sm:px-6">
                <Tabs<CreateBrowserTab> value={createBrowserTab} onChange={chooseBrowserTab} label={t('library')} options={[
                  { value: 'songs', label: createScope?.name ?? t('allSongs'), count: generations.activeJobCount || undefined },
                  { value: 'albums', label: t('albums'), count: playlists.filter(p => p.kind === 'album').length },
                  { value: 'playlists', label: t('playlists'), count: playlists.filter(p => p.kind !== 'album').length },
                ]} />
                {browseCollection && <button type="button" onClick={() => setCreateBrowserCollectionId('')} className="mb-2 text-sm font-semibold text-pink-600 hover:underline dark:text-pink-300">← {createBrowserTab === 'albums' ? t('albums') : t('playlists')}</button>}
              </div>
              {createBrowserTab !== 'songs' && !browseCollection ? (
                <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-24 sm:p-6">
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4">
                    {browseCollections.map(collection => {
                      const songs = playlistSongs(collection, librarySongs);
                      return <button type="button" key={collection.id} onClick={() => setCreateBrowserCollectionId(collection.id)}
                        className="min-w-0 rounded-lg border border-zinc-200 bg-white p-3 text-left transition-colors hover:border-pink-400 dark:border-white/5 dark:bg-zinc-900/40 dark:hover:border-pink-500">
                        <div className="mb-3 aspect-square overflow-hidden rounded-md"><PlaylistCover playlist={collection} songs={songs} className="h-full w-full" /></div>
                        <span className="block truncate font-semibold text-zinc-900 dark:text-white">{collection.name}</span>
                        <span className="block truncate text-xs text-zinc-500">{collection.description || songCount(songs.length)}</span>
                      </button>;
                    })}
                  </div>
                  {browseCollections.length === 0 && <p className="mt-3 text-sm text-zinc-500">{libraryRead.isPending ? '…' : t('noSongsYet')}</p>}
                </div>
              ) : <SongList
                key={browseCollection ? `create-collection:${browseCollection.id}` : 'create'}
                orderKey={browseCollection ? `create-collection:${browseCollection.id}` : 'create'}
                songs={browseSongs}
                scopeName={browseCollection?.name ?? createScope?.name}
                loading={libraryRead.isPending}
                librarySongs={librarySongs}
                collections={playlists}
                currentSong={currentSong}
                selectedSong={selectedSong}
                likedSongIds={likedSongIds}
                isPlaying={isPlaying}
                onPlay={browseCollection ? playFromPlaylist(browseCollection.id) : playSong}
                onSelect={(s) => {
                  setSelectedSong(s);
                  setShowRightSidebar(true);
                }}
                onToggleLike={toggleLike}
                onAddToPlaylist={openAddToPlaylistModal}
                onAddManyToPlaylist={openAddToPlaylistModal}
                onAddManyToAlbum={openAddToAlbumModal}
                onMidiMany={transcribeManyToMidi}
                onOpenCoverRegen={openCoverRegen}
                onShowDetails={handleShowDetails}
                onDeleteMany={handleDeleteSongs}
                onSongUpdate={handleSongUpdate}
                onCancelJob={generations.cancel}
                onResetJob={generations.reset}
                onPaidAction={generations.paidAction}
                onScoreAgain={(id, how) => void generations.scoreAgain(id, how)}
                onToggleGenerationPause={generations.canPauseGeneration || generations.generationPaused
                  ? () => void generations.setPaused(!generations.generationPaused) : undefined}
                generationPaused={generations.generationPaused}
                generationPauseBusy={generations.generationPauseBusy}
                onCancelAll={() => void generations.cancelAll()}
                onResetAll={stopEverything}
                activeJobCount={generations.activeJobCount}
              />}
            </div>

            </div>
            {sidePanel}

          </div>
        );
    }
  };

  // Every song menu and song button takes its actions from here. The value
  // keeps one identity, so the playing clock does not re-render every row.
  const songActionsLatest = useRef<Required<SongActions>>(null as never);
  songActionsLatest.current = {
    reusePrompt: handleReuse,
    replay: handleNativeReplay,
    exportVideo: setSongForVideo,
    addToPlaylist: openAddToPlaylistModal,
    addToAlbum: openAddToAlbumModal,
    remove: handleDeleteSong,
    update: handleSongUpdate,
    rateSong: setSongRating,
    unlikeSongs,
    queue: queueFromWindow,
  };
  const songActions = useMemo<SongActions>(() => ({
    reusePrompt: (song, seedMode) => songActionsLatest.current.reusePrompt(song, seedMode),
    replay: song => songActionsLatest.current.replay(song),
    exportVideo: song => songActionsLatest.current.exportVideo(song),
    addToPlaylist: song => songActionsLatest.current.addToPlaylist(song),
    addToAlbum: song => songActionsLatest.current.addToAlbum(song),
    remove: song => songActionsLatest.current.remove(song),
    update: song => songActionsLatest.current.update(song),
    rateSong: (id, rating) => songActionsLatest.current.rateSong(id, rating),
    unlikeSongs: ids => songActionsLatest.current.unlikeSongs(ids),
    queue: (songs, next) => songActionsLatest.current.queue(songs, next),
  }), []);

  const playerSong = currentSong || selectedSong;

  return (
    <SongActionsProvider value={songActions}>
    <FlashPlayback.Provider value={flash.active ? {
      jobId: flash.active.jobId, paused: flash.active.paused, toggle: flash.toggle, stop: () => flash.preview.stop(),
    } : null}>
    <div className="absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden bg-white dark:bg-suno text-zinc-900 dark:text-white font-sans antialiased selection:bg-pink-500/30 transition-colors duration-300">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-zinc-200 bg-white pr-3 dark:border-white/5 dark:bg-suno-sidebar md:hidden">
        <button type="button" onClick={() => setShowLeftSidebar(true)} aria-label={t('expandSidebar')} title={t('expandSidebar')}
          className="inline-flex size-11 shrink-0 items-center justify-center text-zinc-600 hover:text-black dark:text-zinc-300 dark:hover:text-white">
          <Menu size={20} />
        </button>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-900 dark:text-white">{updateShown ? t('updateTitle') : pageTitle}</span>
        {showingCreate && !updateShown && <button type="button" onClick={() => setMobileShowList(!mobileShowList)}
          className="relative inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-zinc-300 px-3 text-xs font-semibold text-zinc-800 before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] dark:border-white/15 dark:text-zinc-100">
          {mobileShowList ? t('createSong') : t('viewList')}
          <List size={15} aria-hidden />
        </button>}
      </div>
      {migrationOffer && currentView === 'create' && <aside className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] px-4 py-2 text-[13px] leading-[18px] text-[var(--color-text)]">
        <span className="min-w-0 flex-1">{t('legacyLibraryFound')} <span className="font-semibold">{Array.from(new Set(legacySources.map(source => source.studio))).join(', ')}</span></span>
        <SecondaryButton onClick={() => {
          try { sessionStorage.setItem('studio.library.tab', 'import'); } catch { /* Private window. */ }
          closeMigrationOffer();
          setCurrentView('library');
          window.history.pushState({}, '', '/library');
        }}>{t('importAudioTab')}</SecondaryButton>
        <button type="button" onClick={closeMigrationOffer} aria-label={t('dismiss')} title={t('dismiss')}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={16} aria-hidden /></button>
      </aside>}
      <HubBars items={hubItems} elapsed={hubElapsed} view={hubSection} closed={hubClosed} onClosed={closeHubNotice} />
      {hubPopup && <HubPopup item={hubPopup} onClose={() => closeHubNotice(hubPopup.id)} onOpen={openHubTarget} />}
      <ShellPrompts />
      <RvcQuickJobs songs={librarySongs} displayedJobId={displayedRvcJobId}
        suspendedService={nativeModels === 'unknown' || nativeModels === 'offline'} />
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <Sidebar
          musicEngine={musicEngine}
          pairBadge={pairBadge}
          currentView={currentView}
          updateShown={updateShown}
          onNavigate={(v) => {
            setUpdateShown(false);
            if (v === 'library') navigateToLibrary();
            else setCurrentView(v);
            if (v === 'create') {
              setMobileShowList(false);
              window.history.pushState({}, '', '/');
            } else if (v === 'search') {
              window.history.pushState({}, '', '/search');
            } else if (v === 'news') {
              window.history.pushState({}, '', '/news');
            } else if (v === 'tools') {
              setToolsTool(null);
              setStemsSongId(null);
              setRecogniseReturn(returning => returning?.used ? null : returning);
              setToolsVisit(visit => visit + 1);
              window.history.pushState({}, '', '/tools');
            } else if (v === 'adapters' || v === 'voices') {
              window.history.pushState({}, '', `/${v}`);
            }
            if (isMobile) setShowLeftSidebar(false);
          }}
          theme={theme}
          onToggleTheme={toggleTheme}
          user={user}
          onOpenSettings={() => setShowSettingsModal(true)}
          onOpenEngines={() => {
            setSettingsSection('engines');
            setShowSettingsModal(true);
            if (isMobile) setShowLeftSidebar(false);
          }}
          onOpenUpdates={() => {
            setUpdateShown(true);
            if (isMobile) setShowLeftSidebar(false);
          }}
          isOpen={showLeftSidebar}
          onToggle={() => setShowLeftSidebar(!showLeftSidebar)}
          journalOpen={journalOpen}
          onToggleJournal={() => setJournalOpen(open => !open)}
        />

        {updateShown && (
          <main aria-label={t('updateTitle')} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            <UpdateScreen onLeave={() => setUpdateShown(false)} />
          </main>
        )}
        <Activity mode={updateShown ? 'hidden' : 'visible'}>
          <main aria-label={pageTitle} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {createKept && <Activity mode={showingCreate ? 'visible' : 'hidden'}>{renderContent('create')}</Activity>}
            {!(createKept && showingCreate) && renderContent()}
          </main>
        </Activity>
      </div>

      {flash.active ? <FlashPreviewBar /> : playerSong && <Player
        currentSong={playerSong}
        isPlaying={isPlaying}
        onTogglePlay={togglePlay}
        currentTime={currentTime}
        duration={duration}
        onSeek={handleSeek}
        onNext={playNext}
        onPrevious={playPrevious}
        volume={volume}
        onVolumeChange={setVolume}
        playbackRate={playbackRate}
        onPlaybackRateChange={changePlaybackRate}
        audioRef={audioRef}
        isShuffle={isShuffle}
        onToggleShuffle={() => setIsShuffle(!isShuffle)}
        repeatMode={repeatMode}
        onToggleRepeat={() => setRepeatMode(prev => prev === 'none' ? 'all' : prev === 'all' ? 'one' : prev === 'one' ? 'stop' : 'none')}
        isLiked={likedSongIds.has(playerSong.id)}
        rating={librarySongs.find(song => song.id === playerSong.id)?.rating}
        onToggleLike={() => toggleLike(playerSong.id)}
        onUnlike={() => unlikeSongs([playerSong.id])}
        onRate={rating => setSongRating(playerSong.id, rating)}
        onPlayFirst={playFirst}
      />}

      <PlayerExtras
        transport={{ volume, rate: playbackRate, onVolume: setVolume, onRate: changePlaybackRate, title: currentSong?.title ?? selectedSong?.title ?? '', playing: isPlaying, shuffle: isShuffle, repeat: repeatMode, onPlay: togglePlay, onPrevious: playPrevious, onNext: playNext, onShuffle: () => setIsShuffle(prev => !prev), onRepeat: () => setRepeatMode(prev => prev === 'none' ? 'all' : prev === 'all' ? 'one' : prev === 'one' ? 'stop' : 'none') }}
        queue={playQueue}
        currentSong={currentSong}
        currentTime={currentTime}
        isPlaying={isPlaying}
        volume={volume}
        shuffle={isShuffle}
        repeat={repeatMode === 'all'}
        library={librarySongs}
        playlists={playlists}
        sourcePlaylistId={queuePlaylistId}
        onPause={pausePlayer}
        onLeaveWinamp={(exit) => {
          setVolume(exit.volume);
          setIsShuffle(exit.shuffle);
          // Winamp repeats the list or nothing: a changed switch is the studio's repeat-the-list, the rest stays
          if (exit.repeat !== (repeatMode === 'all')) setRepeatMode(exit.repeat ? 'all' : 'none');
          const song = exit.songId ? librarySongs.find((entry) => entry.id === exit.songId) : null;
          if (song && song.id !== currentSong?.id) {
            // the position waits for the new song to load
            pendingSeekRef.current = exit.seconds;
            playSong(song, playQueue.some((entry) => entry.id === song.id) ? playQueue : undefined);
          } else if (song) {
            handleSeek(exit.seconds);
          }
          // Winamp played a file from disk: the studio's own song stays paused
          setIsPlaying(Boolean(song) && exit.playing);
        }}
        onSavePlaylist={async (songIds, into) => {
          if ('playlistId' in into) {
            const playlist = playlists.find((entry) => entry.id === into.playlistId);
            if (!playlist) throw new Error(t('playlistNotFound'));
            const updated = await updateNativePlaylist(playlist.id, playlist, songIds);
            updateLibraryPlaylists((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
          } else {
            const playlist = await createNativePlaylist(into.name, '', songIds);
            updateLibraryPlaylists((prev) => [playlist, ...prev]);
          }
        }}
      />

      <CreatePlaylistModal
        isOpen={isCreatePlaylistModalOpen}
        onClose={() => setIsCreatePlaylistModalOpen(false)}
        kind={creatingCollectionKind}
        onCreate={(name, description) => createPlaylist(name, description, creatingCollectionKind)}
      />
      <AddToPlaylistModal
        isOpen={isAddToPlaylistModalOpen}
        onClose={() => setIsAddToPlaylistModalOpen(false)}
        playlists={playlists}
        kind={addCollectionKind}
        onSelect={addSongToPlaylist}
        onCreateNew={() => {
          setIsAddToPlaylistModalOpen(false);
          setCreatingCollectionKind('playlist');
          setIsCreatePlaylistModalOpen(true);
        }}
        onCreateNewAlbum={() => {
          setIsAddToPlaylistModalOpen(false);
          setCreatingCollectionKind('album');
          setIsCreatePlaylistModalOpen(true);
        }}
        onReorderAlbums={reorderAlbums}
      />
      <FilesPanel />
      <MicIndicator />
      <Toast
        message={toast.message}
        type={toast.type}
        isVisible={toast.isVisible}
        onClose={closeToast}
        action={toast.action}
        duration={toast.type === 'error' ? 8000 : toast.type === 'info' ? 6000 : 3000}
      />
      {/* Cover regen modal — only mounted while a song is selected for regen.
          Unmounting on close revokes blob URLs (see CoverRegenModal cleanup
          effect) so generated previews don't leak across modal opens. */}
      <VideoGeneratorModal
        isOpen={Boolean(songForVideo)}
        song={songForVideo}
        onClose={() => setSongForVideo(null)}
      />
      {comparison && (
        <CompareDialog key={comparison.sequence} request={comparison.request} songs={librarySongs} playlists={playlists}
          onLike={id => setSongLiked(id, true)} onUnlike={id => unlikeSongs([id])} onRate={setSongRating} onTrash={song => moveSongsToTrash([song], true)}
          onOpenLibrary={song => { handleOpenLibraryTake(song); setLibraryReveal({ songId: song.id }); }}
          onClose={() => setComparison(current => current === comparison ? null : current)} />
      )}
      {songToProcess && (
        <ProcessingModal
          song={songToProcess}
          onClose={() => setSongToProcess(null)}
          onKept={take => {
            libraryChanged();
            showToast(t('processKept'), 'success', {
              label: preferredTakeStrings[language].openInLibrary,
              onClick: () => handleOpenLibraryTake(take),
            });
          }}
        />
      )}
      {songForReplay && (
        <ReplayModal
          song={songForReplay}
          clientRef={replayRequestRef}
          onClose={closeReplay}
          onQueued={(jobId) => {
            // A re-render is a generation like any other: it gets its own card
            // with the engine's stages, and lands in the library the same way.
            generations.track(jobId, { title: songForReplay.title, lyrics: songForReplay.lyrics, style: songForReplay.style });
            showToast(t('replayQueued'));
          }}
        />
      )}
      {songForCoverRegen && (
        <CoverRegenModal
          song={songForCoverRegen}
          onClose={() => setSongForCoverRegen(null)}
          onCoverSaved={applyCoverUpdate}
        />
      )}
      <ExportDialog />
      <SettingsModal
        isOpen={showSettingsModal}
        target={settingsSection}
        onNavigate={setSettingsSection}
        onClose={() => setShowSettingsModal(false)}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {/* Mobile Details Modal */}
      {!updateShown && showMobileDetails && selectedShown && (
        <div className={`fixed inset-0 z-60 flex justify-end ${currentView === 'create' || currentView === 'library' || currentView === 'playlist' ? 'xl:hidden' : ''}`}>
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-xs animate-in fade-in"
            onClick={() => setShowMobileDetails(false)}
          />
          <div className="relative w-full max-w-md h-full bg-zinc-50 dark:bg-suno-panel shadow-2xl animate-in slide-in-from-right duration-300 border-l border-white/10">
            <RightSidebar
              song={selectedShown}
              onSoundCue={winampOn() || djModeOn() ? undefined : playSoundCue}
              onClose={() => setShowMobileDetails(false)}
              onOpenCoverRegen={() => selectedSong && openCoverRegen(selectedSong)}
              onReuse={handleReuse}
              onSongUpdate={handleSongUpdate}
              isLiked={selectedSong ? likedSongIds.has(selectedSong.id) : false}
              onToggleLike={toggleLike}
              onUnlike={id => unlikeSongs([id])}
              onRate={setSongRating}
              onPlay={playSong}
              isPlaying={isPlaying}
              currentSong={currentSong}
            />
          </div>
        </div>
      )}

      <JournalPanel open={journalOpen} onClose={() => setJournalOpen(false)} />

      <ConfirmDialog
        isOpen={confirmDialog !== null}
        title={confirmDialog?.title ?? ''}
        message={confirmDialog?.message ?? ''}
        onConfirm={() => confirmDialog?.onConfirm()}
        onCancel={() => setConfirmDialog(null)}
      />
    </div>
    </FlashPlayback.Provider>
    </SongActionsProvider>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider communityLocales>
        <AppContent />
      </I18nProvider>
    </QueryClientProvider>
  );
}
