import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PrimaryButton } from './kit/Buttons';
import { Song, Playlist } from '../types';
import { Heart, Plus, Play, Upload, Loader2, MoreHorizontal, ListMusic, Disc3, GripVertical, ArrowLeft, ArrowRight, Mic } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { studioAdditions } from '../i18n/studioAdditions';
import { soundSourceStrings } from '../i18n/soundSource';
import { AUDIO_ACCEPT } from '../services/audioFiles';
import { useSongActions } from '../context/SongActionsContext';
import { deleteNativePlaylist } from '../services/nativeLibrary';
import { updateLibraryPlaylists, useLibraryTrashedSongs } from '../services/studioQueries';
import { named } from '../services/accessibleName';
import { ConfirmDialog } from './ConfirmDialog';
import { collectionSongAvailability, PlaylistCover, PlaylistEditModal, PlaylistMenu, playlistSongs } from './PlaylistEditor';
import { isCard, SongList } from './SongList';
import { foldStems } from '../services/songStems';
import { LegacyLibraryPreview, type LegacySource } from './LegacyLibraryPreview';
import { LibraryTrash } from './LibraryTrash';
import { AlbumFolderImport } from './AlbumFolderImport';
import { TrackZipImport } from './TrackZipImport';
import { SONG_ORDERS, type SongOrder } from '../services/songOrder';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { SoundSource } from './kit/SoundSource';
import { Tabs } from './kit/Tabs';
import { useBrowsePreference, writeBrowsePreference } from '../services/libraryBrowsePreferences';

/** The liked songs are read from the latest like first. */
const LIKED_ORDERS: SongOrder[] = ['likedNewest', ...SONG_ORDERS];

type LibraryTab = 'all' | 'playlists' | 'albums' | 'liked' | 'recordings' | 'import' | 'trash';
const isLibraryTab = (value: unknown): value is LibraryTab =>
  value === 'all' || value === 'playlists' || value === 'albums' || value === 'liked' || value === 'recordings' || value === 'import' || value === 'trash';

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

interface LibraryViewProps {
  legacySources?: LegacySource[];
  onReorderAlbums: (from: string, to: string) => Promise<void>;
  allSongs: Song[];
  likedSongs: Song[];
  playlists: Playlist[];
  onPlaySong: (song: Song, list?: Song[]) => void;
  /** What the player holds, so its row says so. */
  currentSong: Song | null;
  isPlaying: boolean;
  onCreatePlaylist: () => void;
  onCreateAlbum: () => void;
  onSelectPlaylist: (playlist: Playlist) => void;
  /** Plays a playlist's songs from the first given, the playlist named as the queue's source. */
  onPlayPlaylist: (playlist: Playlist, songs: Song[]) => void;
  /** Says why a change did not go through. */
  onError: (message: string) => void;
  /** Says what a change in the bin did, or why it did not go through. */
  onToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onImported?: (count: number) => void;
  likedSongIds: Set<string>;
  onToggleLike: (songId: string) => void;
  onAddToPlaylist: (songs: Song | Song[]) => void;
  onAddToAlbum?: (songs: Song[]) => void;
  onDeleteMany: (songs: Song[]) => void;
  onMidiMany: (songs: Song[]) => void;
  /** The song the details show; a row click chooses it without playing it. */
  selectedSong: Song | null;
  onSelect: (song: Song) => void;
  /** Opens a song's details, or closes them when they are its. */
  onShowDetails: (song: Song) => void;
  onOpenCoverRegen?: (song: Song) => void;
  detailsSongId: string | null;
}

export const LibraryView: React.FC<LibraryViewProps> = ({ 
    legacySources,
    onReorderAlbums,
    allSongs,
    likedSongs, 
    playlists, 
    onPlaySong, 
    currentSong,
    isPlaying,
    onCreatePlaylist,
    onCreateAlbum,
    onSelectPlaylist,
    onPlayPlaylist,
    onError,
    onToast,
    onImported,
    likedSongIds,
    onToggleLike,
    onAddToPlaylist,
    onAddToAlbum,
    onDeleteMany,
    onMidiMany,
    selectedSong,
    onSelect,
    onShowDetails,
    onOpenCoverRegen,
    detailsSongId,
}) => {
    const { t, songCount, language } = useI18n();
    const strings = soundSourceStrings[language];
    const songActions = useSongActions();
    const [activeTab] = useBrowsePreference<LibraryTab>('library.tab', 'all', isLibraryTab);
    const tabNow = useRef(activeTab);
    tabNow.current = activeTab;
    const setActiveTab = useCallback((tab: LibraryTab) => {
        writeBrowsePreference('library.tab', tab);
    }, []);
    const libraryRef = useRef<HTMLDivElement>(null);
    const [reveal, setReveal] = useState<{ songId: string; listReset?: boolean } | null>(null);
    const [listRevision, setListRevision] = useState(0);
    const [playlistMenu, setPlaylistMenu] = useState<{ playlist: Playlist; at: { x: number; y: number } } | null>(null);
    const [editing, setEditing] = useState<Playlist | null>(null);
    const [deleting, setDeleting] = useState<Playlist | null>(null);
    const albums = playlists.filter(playlist => playlist.kind === 'album');
    const ordinaryPlaylists = playlists.filter(playlist => playlist.kind !== 'album');
    const visibleCollections = activeTab === 'albums' ? albums : ordinaryPlaylists;
    const bin = useLibraryTrashedSongs(activeTab === 'playlists' || activeTab === 'albums');
    const [draggingAlbum, setDraggingAlbum] = useState<string | null>(null);
    const [overAlbum, setOverAlbum] = useState<string | null>(null);
    const [savingAlbumOrder, setSavingAlbumOrder] = useState(false);
    const reorderAlbum = async (source: string, target: string) => {
        if (source === target) return;
        setSavingAlbumOrder(true);
        try {
            await onReorderAlbums(source, target);
        } finally {
            setSavingAlbumOrder(false);
        }
    };
    const playable = (playlist: Playlist) => playlistSongs(playlist, allSongs).filter(song => song.audioUrl && !song.isGenerating);
    const removePlaylist = async (playlist: Playlist) => {
        setDeleting(null);
        try {
            await deleteNativePlaylist(playlist.id);
            updateLibraryPlaylists(lists => lists.filter(entry => entry.id !== playlist.id));
        } catch (error) {
            onError(error instanceof Error ? error.message : String(error));
        }
    };
    const [importing, setImporting] = useState(false);
    const [importError, setImportError] = useState<Failure | null>(null);
    const importInput = useRef<HTMLInputElement | null>(null);

    /// Imports an existing MP3, WAV, FLAC or OGG into the local library. The service
    /// stores the media and the row atomically, rolling both back on failure.
    const importAudio = async (files: FileList | null) => {
        if (!files || files.length === 0) return;
        setImporting(true);
        setImportError(null);
        try {
            let done = 0;
            for (const file of Array.from(files)) {
                const form = new FormData();
                form.append('audio', file, file.name);
                const response = await fetch('/v1/library/import', { method: 'POST', body: form });
                if (!response.ok) {
                    const body = await response.json().catch(() => null);
                    throw new Error(body?.error || `${file.name}: import failed (${response.status})`);
                }
                done += 1;
            }
            onImported?.(done);
        } catch (reason) {
            setImportError(failureOf('audioImport', reason));
        } finally {
            setImporting(false);
        }
    };

    // the list of a tab: the same rows, search, filters and selection as the create page's
    const songList = (songs: Song[], orderKey: string, orders: SongOrder[], defaultOrder: SongOrder, emptyMessage?: string) => (
        <SongList
            key={`${orderKey}:${listRevision}`}
            embedded
            songs={songs}
            librarySongs={allSongs}
            collections={playlists}
            currentSong={currentSong}
            selectedSong={selectedSong}
            likedSongIds={likedSongIds}
            isPlaying={isPlaying}
            onPlay={onPlaySong}
            onSelect={onSelect}
            onToggleLike={onToggleLike}
            onAddToPlaylist={song => onAddToPlaylist(song)}
            onAddManyToPlaylist={chosen => onAddToPlaylist(chosen)}
            onAddManyToAlbum={onAddToAlbum}
            onShowDetails={onShowDetails}
            onOpenCoverRegen={onOpenCoverRegen}
            detailsSongId={detailsSongId}
            onDeleteMany={onDeleteMany}
            onMidiMany={onMidiMany}
            orderKey={orderKey}
            orders={orders}
            defaultOrder={defaultOrder}
            emptyMessage={emptyMessage}
        />
    );
    // a stem is part of its song: the tab counts what the list under it counts
    const songsInLibrary = useMemo(() => foldStems(allSongs.filter(song => !isCard(song)), allSongs).songs.length, [allSongs]);
    const recordedSongs = useMemo(() => allSongs.filter(song => song.fromPerson), [allSongs]);

    useEffect(() => {
        const requestReveal = (event: Event) => {
            const songId = (event as CustomEvent<{ songId: string }>).detail?.songId;
            if (songId) setReveal({ songId });
        };
        window.addEventListener('yue:library-reveal', requestReveal);
        return () => window.removeEventListener('yue:library-reveal', requestReveal);
    }, []);

    useEffect(() => {
        const library = libraryRef.current;
        if (!reveal || !library) return;
        const { songId } = reveal;
        const tabSongs = activeTab === 'all' ? allSongs : activeTab === 'liked' ? likedSongs : activeTab === 'recordings' ? recordedSongs : [];
        const { songs, stemsOf } = foldStems(tabSongs, allSongs);
        const parent = [...stemsOf].find(([, stems]) => stems.some(song => song.id === songId))?.[0];
        if (!parent && !songs.some(song => song.id === songId)) {
            if (activeTab !== 'all') setActiveTab('all');
            return;
        }

        const row = (id: string) => [...library.querySelectorAll<HTMLElement>('[data-mcp-context^="song "]')]
            .find(element => element.dataset.mcpContext?.startsWith(`song ${id}:`));
        const scrollToSong = () => {
            const target = row(songId);
            if (!target) return false;
            target.scrollIntoView?.({ block: 'nearest' });
            setReveal(null);
            return true;
        };
        if (scrollToSong()) return;

        const toggle = parent && row(parent)?.nextElementSibling?.querySelector<HTMLButtonElement>(':scope > button[aria-expanded="false"]');
        if (toggle) {
            const observer = new MutationObserver(() => {
                if (scrollToSong()) observer.disconnect();
            });
            observer.observe(library, { childList: true, subtree: true });
            toggle.click();
            return () => observer.disconnect();
        }

        if (!reveal.listReset) {
            // Explicitly clear the saved filters so a revealed song cannot remain hidden.
            const scope = activeTab === 'all' ? 'library' : activeTab;
            writeBrowsePreference(`filters.${scope}`, []);
            writeBrowsePreference(`search.${scope}`, '');
            setListRevision(revision => revision + 1);
            setReveal({ songId, listReset: true });
        }
    }, [reveal, activeTab, allSongs, likedSongs, recordedSongs, setActiveTab]);


    return (
        <>
        <div ref={libraryRef} className="min-w-0 flex-1 overflow-y-auto bg-white p-4 pb-32 transition-colors duration-300 dark:bg-black sm:p-6 lg:p-10">
             <div className="mb-8 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                <h1 className="min-w-0 truncate text-2xl font-bold text-zinc-900 dark:text-white sm:text-3xl">{t('yourLibrary')}</h1>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={onCreatePlaylist} className="flex items-center gap-2 rounded-full bg-zinc-900 px-4 py-2 font-medium text-white shadow-lg shadow-zinc-900/10 transition-colors hover:bg-zinc-800 dark:bg-zinc-800 dark:shadow-none dark:hover:bg-zinc-700">
                    <Plus size={18} /><span>{t('newPlaylist')}</span>
                  </button>
                  {activeTab === 'albums' && <button type="button" onClick={() => setActiveTab('import')} className="rounded-full border border-zinc-300 px-4 py-2 font-medium hover:border-pink-400 dark:border-white/15">{studioAdditions[language].importAlbums}</button>}
                  <button type="button" onClick={onCreateAlbum} className="flex items-center gap-2 rounded-full bg-zinc-900 px-4 py-2 font-medium text-white shadow-lg shadow-zinc-900/10 transition-colors hover:bg-zinc-800 dark:bg-zinc-800 dark:shadow-none dark:hover:bg-zinc-700">
                    <Plus size={18} /><span>{t('newAlbum')}</span>
                  </button>
                </div>
             </div>

             {/* Tabs, and the order of the list they show */}
             <Tabs<LibraryTab> value={activeTab} onChange={setActiveTab} label={t('yourLibrary')} options={[
                 { value: 'all', label: t('allSongs'), count: songsInLibrary },
                 { value: 'liked', label: t('likedTab'), count: likedSongs.length },
                 { value: 'recordings', label: strings.recordingsTab, count: recordedSongs.length },
                 { value: 'playlists', label: t('playlists'), count: ordinaryPlaylists.length },
                 { value: 'albums', label: t('albums'), count: albums.length },
                 { value: 'import', label: t('importAudioTab') },
                 { value: 'trash', label: t('trashTab') },
             ]} />
             {activeTab === 'trash' && <LibraryTrash onToast={onToast} />}

             {/* Content */}
             {activeTab === 'all' && (allSongs.length === 0
                 ? <div className="text-sm text-zinc-500 dark:text-zinc-400">{t('noSongsYet')}</div>
                 : songList(allSongs, 'library', SONG_ORDERS, 'newest'))}
             {activeTab === 'recordings' && (recordedSongs.length === 0 ? (
                 <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 px-6 py-16 text-center dark:border-white/5 dark:bg-white/2">
                     <div className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-100 dark:bg-white/5"><Mic size={30} className="text-zinc-400" /></div>
                     <p className="max-w-sm text-sm text-zinc-500">{strings.recordingsEmpty}</p>
                 </div>
             ) : songList(recordedSongs, 'recordings', SONG_ORDERS, 'newest'))}
             {activeTab === 'liked' && likedSongs.length === 0 && (
                 <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 px-6 py-16 text-center dark:border-white/5 dark:bg-white/2">
                     <div className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-100 dark:bg-white/5"><Heart size={30} className="text-zinc-400" /></div>
                     <p className="font-bold text-zinc-900 dark:text-white">{t('likedEmptyTitle')}</p>
                     <p className="max-w-sm text-sm text-zinc-500">{t('likedEmptyHint')}</p>
                     <button type="button" onClick={() => setActiveTab('all')} className="mt-2 rounded-full bg-zinc-900 px-4 py-2 text-sm font-bold text-white dark:bg-white dark:text-black">{t('allSongs')}</button>
                 </div>
             )}
             {activeTab === 'liked' && likedSongs.length > 0 && (
                 <div>
                    <div className="group mb-8 flex cursor-pointer flex-col items-start gap-4 rounded-xl border border-zinc-200 bg-linear-to-b from-indigo-500/10 to-zinc-50 p-4 transition-colors hover:bg-zinc-100 dark:border-white/5 dark:from-indigo-800/50 dark:to-zinc-900/50 dark:hover:bg-white/5 sm:flex-row sm:items-end sm:gap-6 sm:p-6" onClick={() => likedSongs.length > 0 && onPlaySong(likedSongs[0], likedSongs)}>
                         <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-sm bg-linear-to-br from-indigo-500 to-purple-400 shadow-2xl sm:h-40 sm:w-40">
                            <Heart fill="white" size={64} className="text-white" />
                         </div>
                         <div className="mb-2">
                             <h2 className="text-sm font-bold uppercase text-zinc-500 dark:text-white mb-2">{t('playlist')}</h2>
                             <h1 className="mb-4 text-3xl font-extrabold text-zinc-900 dark:text-white sm:text-5xl">{t('likedSongs')}</h1>
                             <div className="text-sm text-zinc-500 dark:text-zinc-300 font-medium">
                                 {songCount(likedSongs.length)}
                             </div>
                         </div>
                         <div className="ml-auto mb-2 opacity-0 group-hover:opacity-100 transition-opacity">
                             <div className="w-14 h-14 rounded-full bg-green-500 flex items-center justify-center shadow-lg hover:scale-105 transition-transform">
                                <Play fill="black" className="text-black ml-1" size={28} />
                             </div>
                         </div>
                    </div>

                    {songList(likedSongs, 'liked', LIKED_ORDERS, 'likedNewest')}
                 </div>
             )}
             {activeTab === 'playlists' && ordinaryPlaylists.length === 0 && (
                 <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 px-6 py-16 text-center dark:border-white/5 dark:bg-white/2">
                     <div className="flex h-16 w-16 items-center justify-center rounded-full bg-zinc-100 dark:bg-white/5"><ListMusic size={30} className="text-zinc-400" /></div>
                     <p className="font-bold text-zinc-900 dark:text-white">{t('playlistsEmptyTitle')}</p>
                     <p className="max-w-sm text-sm text-zinc-500">{t('playlistsEmptyHint')}</p>
                     <button type="button" onClick={onCreatePlaylist} className="mt-2 flex items-center gap-2 rounded-full bg-zinc-900 px-4 py-2 text-sm font-bold text-white dark:bg-white dark:text-black"><Plus size={16} />{t('createPlaylist')}</button>
                 </div>
             )}
             {activeTab === 'albums' && albums.length === 0 && (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 px-6 py-16 text-center dark:border-white/5 dark:bg-white/2">
                      <Disc3 size={32} className="text-zinc-400" />
                      <p className="font-bold text-zinc-900 dark:text-white">{t('albumsEmptyTitle')}</p>
                      <p className="max-w-sm text-center text-sm text-zinc-500">{t('albumsEmptyHint')}</p>
                      <button type="button" onClick={onCreateAlbum} className="mt-2 rounded-full bg-zinc-900 px-4 py-2 text-sm font-bold text-white dark:bg-white dark:text-black">{t('createAlbum')}</button>
                  </div>
              )}
              {(activeTab === 'playlists' || activeTab === 'albums') && visibleCollections.length > 0 && (
                 <div className="grid grid-cols-1 gap-4 min-[440px]:grid-cols-2 sm:gap-6 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                     {visibleCollections.map((playlist) => {
                         const availability = collectionSongAvailability(playlist, allSongs, bin.data?.songs ?? []);
                         const songs = availability.active;
                         const ready = playable(playlist);
                         const albumIndex = activeTab === 'albums' ? albums.findIndex(item => item.id === playlist.id) : -1;
                         return (
                         <div
                             key={playlist.id}
                             data-mcp-context={`playlist ${playlist.id}: ${playlist.name}`}
                             className={`group relative rounded-lg border border-zinc-200 bg-white p-4 transition-all hover:border-zinc-300 hover:shadow-lg dark:border-white/5 dark:bg-zinc-900/40 dark:hover:border-white/10 dark:hover:bg-zinc-900 ${activeTab === 'albums' ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} ${draggingAlbum === playlist.id ? 'opacity-40' : ''} ${overAlbum === playlist.id && draggingAlbum !== playlist.id ? 'ring-2 ring-pink-500' : ''}`}
                             draggable={activeTab === 'albums' && !savingAlbumOrder}
                             onDragStart={event => {
                                 if (activeTab !== 'albums') return;
                                 event.dataTransfer.effectAllowed = 'move';
                                 event.dataTransfer.setData('text/plain', playlist.id);
                                 setDraggingAlbum(playlist.id);
                             }}
                             onDragOver={event => {
                                 if (activeTab !== 'albums' || !draggingAlbum || savingAlbumOrder) return;
                                 event.preventDefault();
                                 event.dataTransfer.dropEffect = 'move';
                                 if (playlist.id !== draggingAlbum) setOverAlbum(playlist.id);
                             }}
                             onDrop={event => {
                                 if (activeTab !== 'albums' || !draggingAlbum) return;
                                 event.preventDefault();
                                 void reorderAlbum(draggingAlbum, playlist.id);
                                 setOverAlbum(null);
                                 setDraggingAlbum(null);
                             }}
                             onDragEnd={() => { setDraggingAlbum(null); setOverAlbum(null); }}
                             onClick={() => onSelectPlaylist(playlist)}
                             onContextMenu={(event) => {
                                 event.preventDefault();
                                 setPlaylistMenu({ playlist, at: { x: event.clientX, y: event.clientY } });
                             }}
                         >
                             {activeTab === 'albums' && (
                                 <div className="absolute left-5 top-5 z-10 flex items-center gap-1 rounded-md bg-black/75 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" title={t('dragAlbumToReorder')}>
                                     <GripVertical size={16} aria-hidden="true" />
                                     <button type="button" disabled={savingAlbumOrder || albumIndex <= 0}
                                         aria-label={`${t('moveAlbumEarlier')}: ${playlist.name}`}
                                         title={t('moveAlbumEarlier')}
                                         className="rounded p-1 hover:bg-white/20 disabled:opacity-30"
                                         onClick={event => { event.stopPropagation(); if (albumIndex > 0) void reorderAlbum(playlist.id, albums[albumIndex - 1].id); }}>
                                         <ArrowLeft size={15} />
                                     </button>
                                     <button type="button" disabled={savingAlbumOrder || albumIndex >= albums.length - 1}
                                         aria-label={`${t('moveAlbumLater')}: ${playlist.name}`}
                                         title={t('moveAlbumLater')}
                                         className="rounded p-1 hover:bg-white/20 disabled:opacity-30"
                                         onClick={event => { event.stopPropagation(); if (albumIndex < albums.length - 1) void reorderAlbum(playlist.id, albums[albumIndex + 1].id); }}>
                                         <ArrowRight size={15} />
                                     </button>
                                 </div>
                             )}
                             <div className="relative mb-4 aspect-square overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-800">
                                 <PlaylistCover playlist={playlist} songs={songs} className="h-full w-full" />
                                 {ready.length > 0 && (
                                     <button
                                         type="button"
                                         onClick={(event) => { event.stopPropagation(); onPlayPlaylist(playlist, ready); }}
                                         {...named(`${t('play')}: ${playlist.name}`)}
                                         className="absolute bottom-2 right-2 flex h-12 w-12 translate-y-2 items-center justify-center rounded-full bg-green-500 text-black opacity-0 shadow-xl transition-all hover:scale-105 group-hover:translate-y-0 group-hover:opacity-100 focus-visible:translate-y-0 focus-visible:opacity-100"
                                     >
                                         <Play size={22} fill="currentColor" className="ml-0.5" />
                                     </button>
                                 )}
                             </div>
                             <div className="flex items-start justify-between gap-2">
                                 <div className="min-w-0">
                                     <h3 className="truncate font-bold text-zinc-900 dark:text-white">{playlist.name}</h3>
                                     <p className="line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400">{playlist.description || songCount(songs.length)}</p>
                                     {bin.isSuccess && availability.inBin.length > 0 && (
                                         <Notice variant="plain" role={null} text={t('collectionInBin').replace('{count}', String(availability.inBin.length))} />
                                     )}
                                     {bin.isSuccess && availability.missingIds.length > 0 && (
                                         <Notice variant="plain" role={null} text={t('collectionMissing').replace('{count}', String(availability.missingIds.length))} />
                                     )}
                                 </div>
                                 <button
                                     type="button"
                                     onClick={(event) => {
                                         event.stopPropagation();
                                         const box = event.currentTarget.getBoundingClientRect();
                                         setPlaylistMenu({ playlist, at: { x: box.right - 224, y: box.bottom + 4 } });
                                     }}
                                     aria-haspopup="menu"
                                     {...named(t('moreActions'))}
                                     className="shrink-0 rounded-full p-1 text-zinc-400 opacity-0 transition-opacity hover:text-zinc-900 group-hover:opacity-100 focus-visible:opacity-100 dark:hover:text-white"
                                 >
                                     <MoreHorizontal size={18} />
                                 </button>
                             </div>
                         </div>
                         );
                     })}
                 </div>
             )}
             {playlistMenu && (
                 <PlaylistMenu
                     kind={playlistMenu.playlist.kind}
                     at={playlistMenu.at}
                     empty={playable(playlistMenu.playlist).length === 0}
                     onClose={() => setPlaylistMenu(null)}
                     actions={{
                         play: () => { const ready = playable(playlistMenu.playlist); if (ready.length) onPlayPlaylist(playlistMenu.playlist, ready); },
                         shuffle: () => { const ready = shuffled(playable(playlistMenu.playlist)); if (ready.length) onPlayPlaylist(playlistMenu.playlist, ready); },
                         queue: (next) => songActions.queue?.(playable(playlistMenu.playlist), next),
                         edit: () => setEditing(playlistMenu.playlist),
                         remove: () => setDeleting(playlistMenu.playlist),
                     }}
                 />
             )}
             <PlaylistEditModal playlist={editing} onClose={() => setEditing(null)} onError={onError} />
             <ConfirmDialog
                 isOpen={Boolean(deleting)}
                 title={t(deleting?.kind === 'album' ? 'deleteAlbum' : 'deletePlaylist')}
                 message={t(deleting?.kind === 'album' ? 'deleteAlbumConfirm' : 'deletePlaylistConfirm')}
                 confirmLabel={t(deleting?.kind === 'album' ? 'deleteAlbum' : 'deletePlaylist')}
                 onConfirm={() => deleting && void removePlaylist(deleting)}
                 onCancel={() => setDeleting(null)}
             />
             {activeTab === 'import' && <div className="mb-6"><AlbumFolderImport /></div>}
             {activeTab === 'import' && <div className="mb-6"><TrackZipImport onImported={onImported} /></div>}
             {activeTab === 'import' && <LegacyLibraryPreview sources={legacySources} />}
             {activeTab === 'import' && (
                 <div
                     onDragOver={(event) => event.preventDefault()}
                     onDrop={(event) => { event.preventDefault(); void importAudio(event.dataTransfer.files); }}
                     className="rounded-2xl border-2 border-dashed border-zinc-300 p-10 text-center dark:border-white/15"
                 >
                     <Upload size={26} className="mx-auto text-zinc-400" />
                     <p className="mt-3 text-sm font-medium text-zinc-700 dark:text-zinc-200">{t('importAudioTitle')}</p>
                     <p className="mt-1 text-xs text-zinc-500">{t('importAudioHint')}</p>
                     <PrimaryButton
                         type="button"
                         onClick={() => importInput.current?.click()}
                         disabled={importing}
                         className="mt-4"
                     >
                         {importing ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
                         {t('chooseFiles')}
                     </PrimaryButton>
                     <input
                         ref={importInput}
                         type="file"
                         accept={AUDIO_ACCEPT}
                         multiple
                         className="hidden"
                         onChange={(event) => { void importAudio(event.target.files); event.target.value = ''; }}
                     />
                     {importError && <div className="mt-3"><FailureNote compact failure={importError} onClose={() => setImportError(null)} /></div>}
                 </div>
             )}
             {activeTab === 'import' && (
                 <div className="mt-4 rounded-2xl border-2 border-zinc-300 p-4 dark:border-white/15">
                     <SoundSource
                         place="library-record"
                         label={strings.recordFromMic}
                         sources={['mic']}
                         need={{ min: 1, good: 10, max: 600 }}
                         value={null}
                         titleFor={() => `${strings.recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
                         onChange={pick => { if (pick && tabNow.current === 'import') setActiveTab('recordings'); }}
                     />
                 </div>
             )}
        </div>
        </>
    );
};
