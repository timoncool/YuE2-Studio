import { openStems } from '../services/openStems';
import React, { useState, useEffect } from 'react';
import { useKaraokeStatus } from '../services/studioQueries';
import { Song } from '../types';
import { Share2, Play, Pause, MoreHorizontal, X, Copy, Wand2, MoreVertical, Download, Repeat, Video, Music, Link as LinkIcon, Sparkles, Globe, Lock, Trash2, Edit3, Layers, ChevronDown, ClipboardCopy, Braces, ImagePlus, Loader2, Mic2, FileMusic, Clapperboard } from 'lucide-react';
import { miDashengDurationStrings, musicSourceStrings, savedSwitch } from '../i18n/musicSource';
import { songIdStrings } from '../i18n/songMenu';
import { hotMusicCodesStrings } from '../i18n/hotMusicCodes';
import { miDashengModel } from './MiDashengFields';
import { cloudMusicModel, cloudMusicModelName, mapNativeLibrarySong, nativeMusicEngineName, setNativeSongNote, renameNativeSong } from '../services/nativeLibrary';
import { fieldLabel, songRecipe } from '../services/musicRecipes';
import { pendingNotes } from '../services/generations';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { openAudioEditor } from '../services/audioEditor';
import { SongDropdownMenu } from './SongDropdownMenu';
import { canRateSong, SongHeart } from './SongHeart';
import { SoundAnalysis } from './SoundAnalysis';
import { KaraokeAction } from './KaraokeAction';
import { KaraokeFile } from './KaraokeFile';
import { SongCover } from './AlbumCover';
import { ScoreView } from './ScoreView';
import { localized, useAdapterLibrary, usesFromSettings } from '../services/adapters';
import { useSongActions } from '../context/SongActionsContext';
import { downloadSongAudio } from '../services/songDownload';
import { saveFile } from '../services/saveFile';
import { stemOf } from '../services/songStems';
import { named } from '../services/accessibleName';
import { exactMoment } from '../services/dates';
import { lrcToSrt } from '../services/lrc-parser';
import { isFolded, keepFolded, keptFolded, marksAfter, SONG_PANEL_FOLDED_KEY } from '../services/createFold';
import { failureStrings } from '../i18n/failures';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { ReasonDetails } from './kit/ReasonDetails';

interface RightSidebarProps {
    song: Song | null;
    onClose?: () => void;
    onOpenCoverRegen?: () => void;
    onReuse?: (song: Song) => void;
    onSongUpdate?: (song: Song) => void;
    onNavigateToProfile?: (username: string) => void;
    isLiked?: boolean;
    onToggleLike?: (songId: string) => void;
    onUnlike: (songId: string) => void;
    onRate: (songId: string, rating: number | null) => void;
    onPlay?: (song: Song) => void;
    onSoundCue?: (song: Song, seconds: number) => void;
    isPlaying?: boolean;
    currentSong?: Song | null;
}

/// Times the track's own lyrics with whichever recogniser is configured. The
/// button only appears once karaoke has been switched on in Settings, so an
/// untouched studio shows nothing about it at all.
/** The original and the processed versions of a track; the chosen one plays everywhere. */
const SongVersions: React.FC<{ song: Song; onChanged: (song: Song) => void }> = ({ song, onChanged }) => {
    const { t, language } = useI18n();
    const [busy, setBusy] = useState<string | null>(null);
    const versions = song.audioVersions ?? [];
    if (versions.length === 0) return null;
    const active = song.activeVersion ?? 'original';

    const apply = async (request: Promise<Response>, key: string) => {
        setBusy(key);
        try {
            const response = await request;
            const body = await response.json().catch(() => null);
            if (!response.ok || !body) throw new Error(body?.error || `HTTP ${response.status}`);
            onChanged(mapNativeLibrarySong(body));
            window.dispatchEvent(new CustomEvent('yue:library-changed'));
        } catch (problem) {
            console.error('[ERROR] the version of the song was not changed:', problem);
            window.dispatchEvent(new CustomEvent('yue:toast', { detail: {
                message: failureStrings[language].songVersion,
                type: 'error',
                action: { label: serviceErrorStrings[language].failureReason_technical, detail: problem instanceof Error ? problem.message : String(problem) },
            } }));
        } finally {
            setBusy(null);
        }
    };
    const select = (version: string) =>
        apply(fetch(`/v1/library/songs/${encodeURIComponent(song.id)}/version`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version }),
        }), version);
    const remove = (version: string) =>
        apply(fetch(`/v1/library/songs/${encodeURIComponent(song.id)}/versions/${encodeURIComponent(version)}`, { method: 'DELETE' }), `remove-${version}`);

    const rows = [{ id: 'original', label: t('versionOriginal') }, ...versions.map(v => ({ id: v.id, label: v.label || v.id }))];
    return (
        <div className="rounded-xl bg-zinc-100 p-2 dark:bg-white/5">
            <p className="px-1 pb-1.5 text-[11px] font-bold uppercase tracking-wide text-zinc-500">{t('versionsTitle')}</p>
            {rows.map(row => (
                <div key={row.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${active === row.id ? 'bg-pink-500/10' : ''}`}>
                    <button
                        type="button"
                        onClick={() => active !== row.id && void select(row.id)}
                        disabled={busy !== null}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left text-xs leading-4 text-zinc-800 dark:text-zinc-200"
                    >
                        {busy === row.id ? <Loader2 size={12} className="animate-spin text-pink-500" /> : (
                            <span className={`mt-0.5 h-3 w-3 shrink-0 rounded-full border ${active === row.id ? 'border-pink-500 bg-pink-500' : 'border-zinc-400'}`} />
                        )}
                        <span className="line-clamp-2 wrap-break-word" title={row.label}>{row.label}</span>
                    </button>
                    {row.id !== 'original' && (
                        <button type="button" onClick={() => void remove(row.id)} disabled={busy !== null} className="text-zinc-400 hover:text-rose-500" title={t('versionDelete')}>
                            <Trash2 size={12} />
                        </button>
                    )}
                </div>
            ))}
        </div>
    );
};


function SongIdLine({ id }: { id: string }) {
    const { t, language } = useI18n();
    const words = songIdStrings[language];
    const [result, setResult] = useState<'copied' | 'manual' | null>(null);
    useEffect(() => {
        if (result !== 'copied') return;
        const timer = window.setTimeout(() => setResult(null), 2000);
        return () => window.clearTimeout(timer);
    }, [result]);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(id);
            setResult('copied');
        } catch {
            setResult('manual');
        }
    };
    return (
        <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            <div className="flex items-center gap-1.5">
                <span>ID</span>
                <code className="select-all break-all">{id}</code>
                <button type="button" {...named(words.copy)} onClick={copy} className="shrink-0 p-1 hover:text-pink-500">
                    <Copy size={12} aria-hidden />
                </button>
            </div>
            {result && <span role="status">{result === 'copied' ? t('copied') : words.manual}</span>}
        </div>
    );
}

const PARAM_BUTTON = 'flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg bg-zinc-200 dark:bg-white/5 hover:bg-zinc-300 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-400 text-[11px] font-medium transition-colors';

function validMusicCodes(value: unknown): value is number[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 15000) return false;
    for (const code of value) {
        if (!Number.isInteger(code) || code < 0 || code > 32767) return false;
    }
    return true;
}

function HotMusicCodes({ codes }: { codes: number[] }) {
    const { language, t } = useI18n();
    const tt = t as unknown as (key: string) => string;
    const words = hotMusicCodesStrings[language];
    const [status, setStatus] = useState<'pending' | 'copied' | 'failed' | null>(null);
    const copy = async () => {
        setStatus('pending');
        try {
            await navigator.clipboard.writeText(codes.join(','));
            setStatus('copied');
        } catch {
            setStatus('failed');
        }
    };
    return (
        <div className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
            <button type="button" className={PARAM_BUTTON} disabled={status === 'pending'} onClick={copy}>
                <ClipboardCopy size={12} className="shrink-0" aria-hidden />
                {words.copy} ({codes.length})
            </button>
            {status === 'copied' && <p role="status">{t('copied')}</p>}
            {status === 'failed' && <p role="alert" className="text-red-700 dark:text-red-300">{words.failed}</p>}
            {codes.length > 7500 ? (
                <p className="text-amber-800 dark:text-amber-300">{words.maximum}</p>
            ) : (
                <p>{words.hint(Math.ceil(codes.length / 25), tt('semanticTokens'), tt('cotOff'))}</p>
            )}
        </div>
    );
}

export const RightSidebar: React.FC<RightSidebarProps> = ({ song, onClose, onOpenCoverRegen, onReuse, onSongUpdate, onNavigateToProfile, isLiked, onToggleLike, onUnlike, onRate, onPlay, onSoundCue, isPlaying, currentSong }) => {
    const { user } = useAuth();
    const { t, language } = useI18n();
    const adapterLibrary = useAdapterLibrary();
    const songActions = useSongActions();
    const [showMenu, setShowMenu] = useState(false);
    const [isOwner, setIsOwner] = useState(false);
    const [tagsExpanded, setTagsExpanded] = useState(false);
    const [copiedStyle, setCopiedStyle] = useState(false);
    const [copiedLyrics, setCopiedLyrics] = useState(false);
    const [isEditingTitle, setIsEditingTitle] = useState(false);
    const [titleDraft, setTitleDraft] = useState('');
    const [titleError, setTitleError] = useState<{ text: string; detail?: string } | null>(null);
    const [isSavingTitle, setIsSavingTitle] = useState(false);
    const [noteDraft, setNoteDraft] = useState('');
    const [noteError, setNoteError] = useState<Failure | null>(null);
    const [paramsJsonOpen, setParamsJsonOpen] = useState(false);

    useEffect(() => {
        if (!onClose) return;
        const close = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]')) return;
            onClose();
        };
        document.addEventListener('keydown', close);
        return () => document.removeEventListener('keydown', close);
    }, [onClose]);

    useEffect(() => {
        if (song) {
            setIsOwner(user?.id === song.userId);
        }
    }, [song, user]);

    useEffect(() => {
        if (song) {
            setTitleDraft(song.title || '');
            setIsEditingTitle(false);
            setTitleError(null);
            setIsSavingTitle(false);
            setNoteError(null);
        }
    }, [song?.id]);

    // a finished song's note can arrive after the song itself, from the note written while it was made
    useEffect(() => {
        if (song) setNoteDraft(song.note ?? (song.isGenerating ? pendingNotes.get(song.id) : undefined) ?? '');
    }, [song?.id, song?.note]);

    const saveNote = async () => {
        if (song?.isGenerating) {
            pendingNotes.set(song.id, noteDraft);
            return;
        }
        if (!song || noteDraft.trim() === (song.note ?? '')) return;
        try {
            const updated = await setNativeSongNote(song.id, noteDraft);
            setNoteError(null);
            onSongUpdate?.({ ...song, note: updated.note });
        } catch (error) {
            setNoteError(failureOf('songNote', error));
        }
    };

    const startTitleEdit = () => {
        if (!song || !isOwner) return;
        setTitleDraft(song.title || '');
        setTitleError(null);
        setIsEditingTitle(true);
    };

    const cancelTitleEdit = () => {
        if (!song) return;
        setTitleDraft(song.title || '');
        setTitleError(null);
        setIsEditingTitle(false);
    };

    const saveTitleEdit = async () => {
        if (!song) return;
        const trimmed = titleDraft.trim();
        if (!trimmed) {
            setTitleError({ text: serviceErrorStrings[language].songTitleEmpty });
            return;
        }
        if (trimmed === song.title) {
            setIsEditingTitle(false);
            return;
        }
        setIsSavingTitle(true);
        setTitleError(null);
        try {
            const updated = await renameNativeSong(song.id, trimmed);
            onSongUpdate?.(updated);
            setIsEditingTitle(false);
        } catch (err) {
            setTitleError({ text: failureStrings[language].songRename, detail: err instanceof Error ? err.message : String(err) });
        } finally {
            setIsSavingTitle(false);
        }
    };

    const getSourceLabel = (url?: string) => {
        if (!url) return 'None';
        try {
            const parsed = new URL(url, window.location.origin);
            const name = decodeURIComponent(parsed.pathname.split('/').pop() || url);
            return name.replace(/\.[^/.]+$/, '') || name;
        } catch {
            const parts = url.split('/');
            const name = decodeURIComponent(parts[parts.length - 1] || url);
            return name.replace(/\.[^/.]+$/, '') || name;
        }
    };

    const openSource = (url?: string) => {
        if (!url) return;
        const resolved = url.startsWith('http') ? url : `${window.location.origin}${url}`;
        window.open(resolved, '_blank');
    };

    if (!song) return (
        <div className="w-full h-full bg-zinc-50 dark:bg-suno-panel border-l border-zinc-200 dark:border-white/5 flex items-center justify-center text-zinc-400 dark:text-zinc-500 text-sm transition-colors duration-300">
            <div className="flex flex-col items-center gap-2">
                <Music size={40} className="text-zinc-300 dark:text-zinc-700" />
                <p>{t('selectSongToView')}</p>
            </div>
        </div>
    );

    const saved = songRecipe(song);
    const sourceName = saved?.name ?? (
        song.ditModel === 'openrouter' ? 'OpenRouter' :
        song.ditModel === 'imported-audio' ? t('importedAudio') :
        nativeMusicEngineName(song.ditModel)
    );

    return (
        <div className="w-full h-full bg-zinc-50 dark:bg-suno-panel flex flex-col border-l border-zinc-200 dark:border-white/5 relative transition-colors duration-300">

            {/* Header */}
            <div className="h-14 flex items-center justify-between px-4 border-b border-zinc-200 dark:border-white/5 shrink-0 bg-zinc-50/50 dark:bg-suno-panel/50 backdrop-blur-md z-10">
                <span className="font-semibold text-sm text-zinc-900 dark:text-white">{t('songDetails')}</span>
                <button
                    onClick={onClose}
                    className="p-1.5 hover:bg-zinc-200 dark:hover:bg-white/10 rounded-full text-zinc-500 dark:text-zinc-400 transition-colors"
                >
                    <X size={18} />
                </button>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar">
                <div className="p-5 pb-24 lg:pb-32 space-y-6">

                    {/* Cover Art */}
                    <div
                        className="group relative aspect-square w-full rounded-xl overflow-hidden shadow-2xl bg-zinc-200 dark:bg-zinc-800 ring-1 ring-black/5 dark:ring-white/10 cursor-pointer"
                        onClick={() => onPlay?.(song)}
                    >
                        <SongCover song={song} size="full" className="w-full h-full transition-transform duration-700 group-hover:scale-105" />

                        {/* Overlay Gradient */}
                        <div className="absolute inset-0 bg-linear-to-t from-black/80 via-transparent to-transparent opacity-60"></div>

                        {/* Play Button Overlay */}
                        <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                            <button
                                onClick={(e) => {
                                    e.stopPropagation();
                                    onPlay?.(song);
                                }}
                                className="w-16 h-16 rounded-full bg-white/95 dark:bg-white text-black flex items-center justify-center shadow-2xl hover:scale-110 transition-transform"
                            >
                                {isPlaying && currentSong?.id === song.id ? (
                                    <Pause size={28} fill="currentColor" />
                                ) : (
                                    <Play size={28} fill="currentColor" className="ml-1" />
                                )}
                            </button>
                        </div>

                        <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between">
                            <div className="flex items-center gap-2 text-white">
                                <Play size={16} fill="currentColor" />
                                <span className="text-xs font-bold font-mono">{song.viewCount || 0}</span>
                            </div>
                            <span className="text-[10px] font-bold text-black bg-white/90 px-1.5 py-0.5 rounded-sm backdrop-blur-xs">
                                {song.duration}
                            </span>
                        </div>
                    </div>

                    {/* Title & Artist Block */}
                    <header className="space-y-3">
                        <div className="flex justify-between items-start gap-2">
                            <div className="flex items-center gap-2 flex-1">
                                {!isEditingTitle ? (
                                    <h2
                                        className="text-2xl font-bold text-zinc-900 dark:text-white leading-tight tracking-tight"
                                    >
                                        {song.title}
                                    </h2>
                                ) : (
                                    <div className="w-full">
                                        <input
                                            value={titleDraft}
                                            onChange={(e) => setTitleDraft(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                    e.preventDefault();
                                                    void saveTitleEdit();
                                                }
                                                if (e.key === 'Escape') {
                                                    e.preventDefault();
                                                    cancelTitleEdit();
                                                }
                                            }}
                                            className="w-full text-xl font-bold text-zinc-900 dark:text-white bg-white dark:bg-black/30 border border-zinc-200 dark:border-white/10 rounded-lg px-3 py-2 focus:outline-hidden focus:ring-2 focus:ring-pink-500/40"
                                            maxLength={120}
                                            autoFocus
                                        />
                                        <div className="flex items-center gap-2 mt-2">
                                            <button
                                                onClick={() => void saveTitleEdit()}
                                                disabled={isSavingTitle}
                                                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-pink-600 text-white hover:bg-pink-700 disabled:opacity-60"
                                            >
                                                {isSavingTitle ? t('saving') : t('save')}
                                            </button>
                                            <button
                                                onClick={cancelTitleEdit}
                                                disabled={isSavingTitle}
                                                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-zinc-200 text-zinc-700 hover:bg-zinc-300 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20 disabled:opacity-60"
                                            >
                                                {t('cancel')}
                                            </button>
                                            {titleError && (
                                                <span className="text-xs text-red-500">{titleError.text}{titleError.detail && <ReasonDetails text={titleError.detail} />}</span>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                            <div className="relative">
                                {isOwner && !isEditingTitle && (
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            startTitleEdit();
                                        }}
                                        className="text-zinc-400 hover:text-black dark:hover:text-white p-1 mr-1"
                                        title={t('renameSong')}
                                    >
                                        <Edit3 size={18} />
                                    </button>
                                )}
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        setShowMenu(!showMenu);
                                    }}
                                    className="text-zinc-400 hover:text-black dark:hover:text-white p-1"
                                >
                                    <MoreVertical size={20} />
                                </button>
                                <SongDropdownMenu
                                    song={song}
                                    isOpen={showMenu}
                                    onClose={() => setShowMenu(false)}
                                    liked={isLiked}
                                />
                            </div>
                        </div>

                        <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-full bg-linear-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-xs font-bold text-white shadow-xs ring-2 ring-white dark:ring-black">
                                Y2
                            </div>
                            <div className="flex min-w-0 flex-col">
                                <span className="text-sm font-semibold text-zinc-900 dark:text-white">
                                    {song.creator || sourceName}
                                </span>
                                <p className="text-xs text-zinc-500">{t('created')} {exactMoment(new Date(song.createdAt), language)}</p>
                                {!song.isGenerating && song.id && <SongIdLine key={song.id} id={song.id} />}
                            </div>
                        </div>
                    </header>

                    {/* Main Actions */}
                    <div className="flex items-center justify-between px-3 py-2.5 bg-zinc-200/80 dark:bg-black/40 backdrop-blur-xs rounded-2xl border border-zinc-300/50 dark:border-white/5">
                        {/* Cover regen — only meaningful for owner; backend would 403 anyway */}
                        {isOwner && (
                            <button
                                onClick={onOpenCoverRegen}
                                title={t('coverRegen.openTooltip') || 'Regenerate cover'}
                                className="p-3 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-300/50 dark:hover:bg-white/10 rounded-xl transition-all duration-200"
                            >
                                <ImagePlus size={18} strokeWidth={1.5} />
                            </button>
                        )}
                        {songActions.exportVideo && song.audioUrl && (
                            <button
                                onClick={() => songActions.exportVideo?.(song)}
                                title={t('videoExport')}
                                className="p-3 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-300/50 dark:hover:bg-white/10 rounded-xl transition-all duration-200"
                            >
                                <Clapperboard size={18} strokeWidth={1.5} />
                            </button>
                        )}
                        <button
                            onClick={() => {
                                if (!song?.audioUrl) return;
                                const audioUrl = song.audioUrl.startsWith('http') ? song.audioUrl : `${window.location.origin}${song.audioUrl}`;
                                void openAudioEditor(audioUrl);
                            }}
                            title={t('openInEditor')}
                            className="p-3 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-300/50 dark:hover:bg-white/10 rounded-xl transition-all duration-200"
                        >
                            <Edit3 size={18} strokeWidth={1.5} />
                        </button>
                        <button
                            onClick={() => onReuse && onReuse(song)}
                            title={t('reusePrompt')}
                            className="p-3 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-300/50 dark:hover:bg-white/10 rounded-xl transition-all duration-200"
                        >
                            <Repeat size={18} strokeWidth={1.5} />
                        </button>
                        <button
                            onClick={() => { if (song?.audioUrl) openStems(song); }}
                            disabled={stemOf(song) !== null}
                            {...named(stemOf(song) !== null ? t('stemOfStem') : t('extractStems'))}
                            className="p-3 text-zinc-500 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-300/50 dark:hover:bg-white/10 rounded-xl transition-all duration-200"
                        >
                            <Layers size={18} strokeWidth={1.5} />
                        </button>
                    </div>

                    {/* Icon Actions Row */}
                    <div className="flex items-center justify-between px-2 py-2">
                        <div className="flex items-center gap-6">
                            {canRateSong(song) && (
                                <SongHeart
                                    key={song.id}
                                    liked={Boolean(isLiked)}
                                    rating={song.rating}
                                    onLike={() => onToggleLike?.(song.id)}
                                    onUnlike={() => onUnlike(song.id)}
                                    onRate={rating => onRate(song.id, rating)}
                                    iconSize={22}
                                    className={`${isLiked ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400'} hover:text-black dark:hover:text-white transition-colors`}
                                />
                            )}
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                className="p-2 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
                                title={t('downloadAudio')}
                                onClick={async () => {
                                    try {
                                        await downloadSongAudio(song);
                                    } catch (error) {
                                        console.error('Download failed:', error);
                                    }
                                }}
                            >
                                <Download size={20} />
                            </button>
                        </div>
                    </div>

                    {(song.generationParams?.referenceAudioUrl || song.generationParams?.sourceAudioUrl) && (
                        <div className="space-y-3">
                            <div className="flex items-center gap-2 text-xs font-bold text-zinc-500 dark:text-zinc-400 uppercase tracking-wide">
                                <LinkIcon size={14} />
                                {t('sources') || 'Sources'}
                            </div>
                            <div className="space-y-2">
                                {song.generationParams?.referenceAudioUrl && (
                                    <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-900/40 px-3 py-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Music size={14} className="text-zinc-400" />
                                            <div className="min-w-0">
                                                <div className="text-xs text-zinc-500">{t('reference')}</div>
                                                <div className="text-sm font-medium text-zinc-900 dark:text-white truncate">
                                                    {song.generationParams?.referenceAudioTitle || getSourceLabel(song.generationParams?.referenceAudioUrl)}
                                                </div>
                                            </div>
                                        </div>
                                            <button
                                                className="text-xs px-2 py-1 rounded-full border border-zinc-200 dark:border-white/10 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/10 transition-colors"
                                                onClick={() => {
                                                    if (!song.generationParams?.referenceAudioUrl || !onPlay) return;
                                                    const previewSong = {
                                                        id: `ref_${song.id}`,
                                                        title: song.generationParams?.referenceAudioTitle || getSourceLabel(song.generationParams?.referenceAudioUrl),
                                                        lyrics: '',
                                                        style: 'Reference',
                                                        coverUrl: song.coverUrl,
                                                        duration: '0:00',
                                                        createdAt: new Date(),
                                                        tags: [],
                                                        audioUrl: song.generationParams?.referenceAudioUrl,
                                                        isPublic: false,
                                                        userId: song.userId,
                                                        creator: song.creator,
                                                    };
                                                    onPlay(previewSong);
                                                }}
                                            >
                                                Play
                                            </button>
                                    </div>
                                )}
                                {song.generationParams?.sourceAudioUrl && (
                                    <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-900/40 px-3 py-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Layers size={14} className="text-zinc-400" />
                                            <div className="min-w-0">
                                                <div className="text-xs text-zinc-500">
                                                    {song.generationParams?.taskType === 'repaint' ? 'Repaint' : t('cover')}
                                                    <span className="ml-1 text-zinc-400">
                                                        · {t('audioCoverStrength') || 'влияние'} {Math.round((song.generationParams?.audioCoverStrength ?? 1) * 100)}%
                                                        {song.generationParams?.taskType === 'repaint' && (
                                                            <>
                                                                {song.generationParams?.repaintStrength !== undefined && ` · ${t('strength') || 'сила'} ${Math.round((song.generationParams.repaintStrength ?? 0.5) * 100)}%`}
                                                                {(song.generationParams?.repaintingStart > 0 || (song.generationParams?.repaintingEnd > 0)) && ` · ${song.generationParams?.repaintingStart || 0}s—${song.generationParams?.repaintingEnd > 0 ? `${song.generationParams.repaintingEnd}s` : 'end'}`}
                                                            </>
                                                        )}
                                                    </span>
                                                </div>
                                                <div className="text-sm font-medium text-zinc-900 dark:text-white truncate">
                                                    {song.generationParams?.sourceAudioTitle || getSourceLabel(song.generationParams?.sourceAudioUrl)}
                                                </div>
                                            </div>
                                        </div>
                                            <button
                                                className="text-xs px-2 py-1 rounded-full border border-zinc-200 dark:border-white/10 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/10 transition-colors"
                                                onClick={() => {
                                                    if (!song.generationParams?.sourceAudioUrl || !onPlay) return;
                                                    const previewSong = {
                                                        id: `cover_${song.id}`,
                                                        title: song.generationParams?.sourceAudioTitle || getSourceLabel(song.generationParams?.sourceAudioUrl),
                                                        lyrics: '',
                                                        style: 'Cover',
                                                        coverUrl: song.coverUrl,
                                                        duration: '0:00',
                                                        createdAt: new Date(),
                                                        tags: [],
                                                        audioUrl: song.generationParams?.sourceAudioUrl,
                                                        isPublic: false,
                                                        userId: song.userId,
                                                        creator: song.creator,
                                                    };
                                                    onPlay(previewSong);
                                                }}
                                            >
                                                Play
                                            </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    <div className="h-px bg-zinc-200 dark:bg-white/5 w-full"></div>

                    <PanelBlock
                        id="style"
                        title={t('songStyleBlock')}
                        actions={
                            <button
                                onClick={async (e) => {
                                    e.stopPropagation();
                                    try {
                                        const allTags = Array.isArray(song.tags) && song.tags.length > 0
                                            ? song.tags.join(', ')
                                            : (song.style ?? '');
                                        if (!allTags) return;
                                        await navigator.clipboard.writeText(allTags);
                                        setCopiedStyle(true);
                                        setTimeout(() => setCopiedStyle(false), 2000);
                                    } catch (error) {
                                        console.error('Failed to copy style tags:', error);
                                    }
                                }}
                                className={`relative z-10 flex items-center gap-1 text-[10px] font-medium transition-colors cursor-pointer ${copiedStyle ? 'text-green-500' : 'text-zinc-500 hover:text-black dark:hover:text-white'}`}
                                title={t('copyAllTags')}
                            >
                                <Copy size={12} /> {copiedStyle ? t('copied') : t('copy')}
                            </button>
                        }
                    >
                        <div
                            onClick={() => setTagsExpanded(!tagsExpanded)}
                            className={`flex flex-wrap gap-1.5 cursor-pointer relative ${!tagsExpanded ? 'max-h-[22px] overflow-hidden' : ''}`}
                        >
                            {Array.isArray(song.tags) && song.tags.length > 0 ? (
                                song.tags.map(tag => (
                                    <span key={tag} className="px-2 py-0.5 bg-zinc-100 dark:bg-white/5 hover:bg-zinc-200 dark:hover:bg-white/10 border border-zinc-200 dark:border-white/10 rounded-sm text-[11px] font-medium text-zinc-600 dark:text-zinc-300 transition-colors">
                                        {tag}
                                    </span>
                                ))
                            ) : (
                                (song.style || '').split(',').filter(Boolean).map((tag, idx) => (
                                    <span key={idx} className="px-2 py-0.5 bg-zinc-100 dark:bg-white/5 hover:bg-zinc-200 dark:hover:bg-white/10 border border-zinc-200 dark:border-white/10 rounded-sm text-[11px] font-medium text-zinc-600 dark:text-zinc-300 transition-colors">
                                        {tag.trim()}
                                    </span>
                                ))
                            )}
                            {!tagsExpanded && (
                                <span className="absolute right-0 top-0 px-2 py-0.5 bg-zinc-200 dark:bg-zinc-700 rounded-sm text-[11px] font-medium text-zinc-600 dark:text-zinc-300 pointer-events-none">
                                    +{t('more')}
                                </span>
                            )}
                        </div>
                    </PanelBlock>

                    <PanelBlock id="note" title={t('songNote')}>
                        <textarea
                            value={noteDraft}
                            onChange={event => { setNoteDraft(event.target.value); if (song?.isGenerating) pendingNotes.set(song.id, event.target.value); }}
                            onBlur={() => void saveNote()}
                            placeholder={t('songNotePlaceholder')}
                            rows={2}
                            className="w-full resize-y rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 placeholder:text-zinc-400 focus:outline-none focus:ring-1 focus:ring-pink-500/40 dark:border-white/10 dark:bg-white/5 dark:text-zinc-200"
                        />
                        {noteError && <div className="mt-1"><FailureNote compact failure={noteError} /></div>}
                    </PanelBlock>

                    {/* Generation parameters, as the engine recorded them. */}
                    {(() => {
                        const p = (song.generationParams || {}) as Record<string, any>;
                        if (!song.generationParams) return null;
                        const miDasheng = p.music_source?.kind === 'audio_cpp' && p.music_source.model === miDashengModel;
                        const durationLabels = miDashengDurationStrings[language];
                        const seconds = new Intl.NumberFormat(language, { style: 'unit', unit: 'second', maximumFractionDigits: 2 });
                        const cotLabel: Record<string, string> = { full: t('cotFull'), melody: t('cotMelody'), off: t('cotOff') };
                        const paramRows: [string, string | number | undefined][] = [
                            [saved ? musicSourceStrings[language].modelFamily : musicSourceStrings[language].model, saved?.label ?? cloudMusicModelName(song)],
                            ['ID', cloudMusicModelName(song) !== cloudMusicModel(song) ? cloudMusicModel(song) : undefined],
                            [t('profile'), song.lmModel || undefined],
                            [(t as unknown as (key: string) => string)('ownModelRow'), typeof p.own_model === 'string' ? p.own_model : undefined],
                            [(t as unknown as (key: string) => string)('kvCacheRow'), typeof p.kv_cache === 'string' ? p.kv_cache.toUpperCase() : undefined],
                            [t('cotMode'), p.cot ? cotLabel[p.cot] ?? p.cot : undefined],
                            [saved ? t('duration') : t('maxDuration'), !miDasheng && song.duration && song.duration !== '0:00' ? song.duration : undefined],
                            [t('flowSteps'), saved?.recipe.fields.some(f => f?.key === 'steps' && f.label) && p.parameters?.steps != null ? undefined : p.steps],
                            ['CFG', typeof p.cfg_scale === 'number' && p.cfg_scale >= 0 ? p.cfg_scale : undefined],
                            [t('lmSeedYue'), p.lm_seed],
                            [t('noiseSeed'), p.seed],
                            [t('outputFormat'), typeof p.output_format === 'string' ? p.output_format.toUpperCase() : undefined],
                            [t('mp3Bitrate'), p.output_format === 'mp3' && p.mp3_bitrate ? `${p.mp3_bitrate} kbps` : undefined],
                        ];
                        // Use the field names and values recorded at generation time, not
                        // defaults from a potentially newer catalogue.
                        if (saved && p.parameters && typeof p.parameters === 'object') {
                            for (const field of saved.recipe.fields) {
                                if (!field?.key || !field.label || field.type === 'multiline') continue;
                                const value = p.parameters[field.key];
                                if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
                                    const group = field.group && saved.recipe.groups?.[field.group];
                                    const prefix = field.group ? (group && (group[language] || group.en)) || field.group : '';
                                    const label = [prefix, fieldLabel(field, language)].filter(Boolean).join(' · ');
                                    paramRows.push([label, typeof value === 'boolean' ? savedSwitch[language][Number(value)] : String(value)]);
                                }
                            }
                        }
                        if (miDasheng) {
                            paramRows.push(
                                [durationLabels.requested, typeof p.duration_seconds === 'number'
                                    ? seconds.format(p.duration_seconds) : durationLabels.default],
                                [durationLabels.effective, song.durationSeconds ? seconds.format(song.durationSeconds) : undefined],
                            );
                        }
                        const tr = t as unknown as (key: string) => string;
                        // A stage's sampling is recorded only when it was changed from the checkpoint's.
                        const samplingLabel: Record<string, string> = {
                            temperature: tr('samplingTemperature'), top_p: 'Top P', top_k: 'Top K',
                            repetition_penalty: tr('samplingRepetitionPenalty'), penalty_window: tr('samplingPenaltyWindow'),
                            min_tokens: tr('samplingMinTokens'), max_tokens: tr('samplingMaxTokens'),
                        };
                        ([['abc_sampling', 'stageScoreSampling'], ['semantic_sampling', 'stageSemantic']] as const).forEach(([key, title]) => {
                            const preset = p[key];
                            if (!preset || typeof preset !== 'object') return;
                            const parts = Object.entries(preset as Record<string, unknown>)
                                .filter(([, value]) => value !== undefined && value !== null && value !== '')
                                .map(([name, value]) => `${samplingLabel[name] ?? name} ${value}`);
                            if (parts.length) paramRows.push([tr(title), parts.join(' · ')]);
                        });
                        // The LoRA the song was made with, each with its strength per part of the model.
                        const uses = usesFromSettings(p);
                        uses.forEach((use, index) => {
                            const adapter = adapterLibrary.installed.find(entry => entry.id === use.id);
                            const strengths = Object.entries(use.scales).map(([slot, scale]) => {
                                const role = adapterLibrary.slots.find(entry => entry.id === slot)?.role;
                                return `${role ? tr(`adapterRole_${role}`) : slot} ${scale.toFixed(2)}`;
                            });
                            const name = adapter ? localized(adapter.name, language) : use.id;
                            paramRows.push([uses.length > 1 ? `LoRA ${index + 1}` : 'LoRA', [name, ...strengths].join(' · ')]);
                        });
                        const visibleRows = paramRows.filter(([, v]) => v !== undefined && v !== null && v !== '');
                        const plan: Record<string, unknown> | undefined = song.ditModel === 'hotstep'
                            && p.recipe?.family === 'ace_music' && p.plan && typeof p.plan === 'object'
                            && !Array.isArray(p.plan) ? p.plan : undefined;
                        const rawCodes = plan?.music_codes;
                        const codes = validMusicCodes(rawCodes) ? rawCodes : undefined;
                        const words = hotMusicCodesStrings[language];
                        const end = plan?.music_end;
                        const stopReason = end === 'length' || end === 'context' ? words[end] : undefined;
                        const recoveries = Array.isArray(plan?.warnings) && plan.warnings.every(item => typeof item === 'string')
                            ? plan.warnings.length : 0;
                        if (!visibleRows.length && !codes && !stopReason && !recoveries) return null;
                        const copyText = visibleRows.map(([k, v]) => `${k}: ${v}`).join('\n');

                        return (
                            <PanelBlock
                                id="params"
                                title={t('songParamsBlock')}
                                foldedByDefault
                                actions={
                                    <div className="flex flex-wrap justify-end gap-1.5 min-w-0">
                                        <span className="text-[11px] px-2 py-0.5 rounded-sm bg-zinc-200 dark:bg-white/10 text-zinc-700 dark:text-zinc-300 font-medium" title={saved?.label}>
                                            {sourceName}
                                        </span>
                                        {p.cot && (
                                            <span className="text-[11px] px-2 py-0.5 rounded-sm bg-zinc-200 dark:bg-white/10 text-zinc-600 dark:text-zinc-400">{cotLabel[p.cot] ?? p.cot}</span>
                                        )}
                                        {p.steps && (
                                            <span className="text-[11px] px-2 py-0.5 rounded-sm bg-zinc-200 dark:bg-white/10 text-zinc-600 dark:text-zinc-400">{p.steps}st</span>
                                        )}
                                        {uses.length > 0 && (
                                            <span className="text-[11px] px-2 py-0.5 rounded-sm bg-pink-500/10 text-pink-600 dark:text-pink-300 font-medium">LoRA ×{uses.length}</span>
                                        )}
                                    </div>
                                }
                            >
                                <div className="space-y-1">
                                    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] px-1">
                                        {visibleRows.map(([label, value]) => (
                                            <React.Fragment key={label}>
                                                <span className="text-zinc-500 dark:text-zinc-500 text-right whitespace-nowrap">{label}</span>
                                                <span className="text-zinc-800 dark:text-zinc-200 font-mono wrap-break-word min-w-0">{String(value)}</span>
                                            </React.Fragment>
                                        ))}
                                    </div>
                                    <div className="mt-2 grid grid-cols-2 gap-1.5">
                                        <button
                                            onClick={async () => {
                                                await navigator.clipboard.writeText(copyText);
                                            }}
                                            className={PARAM_BUTTON}
                                        >
                                            <ClipboardCopy size={12} />
                                            {t('copyParams')}
                                        </button>
                                        <button onClick={() => onReuse?.(song)} className={PARAM_BUTTON}>
                                            <Repeat size={12} />
                                            {t('paramsToForm')}
                                        </button>
                                        <button onClick={() => setParamsJsonOpen(open => !open)} className={PARAM_BUTTON}>
                                            <Braces size={12} />
                                            {paramsJsonOpen ? t('paramsHideJson') : t('paramsShowJson')}
                                        </button>
                                        <button
                                            onClick={() => void saveFile(`${song.title || 'song'}.json`, { blob: new Blob([JSON.stringify(song.generationParams, null, 2)], { type: 'application/json' }) })}
                                            className={PARAM_BUTTON}
                                        >
                                            <Download size={12} />
                                            {t('paramsSaveJson')}
                                        </button>
                                    </div>
                                    {codes && <HotMusicCodes key={song.id} codes={codes} />}
                                    {stopReason && <p className="text-[11px] text-amber-800 dark:text-amber-300">{stopReason}</p>}
                                    {recoveries > 0 && (
                                        <p className="text-[11px] text-amber-800 dark:text-amber-300">{words.recoveries}: {recoveries}</p>
                                    )}
                                    {paramsJsonOpen && (
                                        <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-zinc-100 p-2 text-[10px] leading-4 text-zinc-700 dark:bg-black/30 dark:text-zinc-300">{JSON.stringify(song.generationParams, null, 2)}</pre>
                                    )}
                                </div>
                            </PanelBlock>
                        );
                    })()}

                    <SongVersions song={song} onChanged={(next) => onSongUpdate?.(next)} />
                    <SoundAnalysis song={song} onCue={onSoundCue} />

                    {/* Karaoke: make the timings, then the file can be saved. */}
                    <KaraokeAction song={song} onDone={(lrc) => onSongUpdate?.({ ...song, lrcContent: lrc })} onSongChange={(next) => onSongUpdate?.(next)} />
                    <KaraokeFile song={song} onDone={(lrc) => onSongUpdate?.({ ...song, lrcContent: lrc })} />

                    {/* Download the timings as LRC, or as SRT for video editors that take only that */}
                    {song.lrcContent && song.lrcContent.trim().length > 0 && (
                        <div className="flex gap-2">
                            <button
                                onClick={() => void saveFile(`${song.title || 'song'}.lrc`, { blob: new Blob([song.lrcContent!], { type: 'text/plain;charset=utf-8' }) })}
                                className="flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-white/5 hover:bg-zinc-200 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-400 text-xs font-medium transition-colors"
                            >
                                <Download size={14} />
                                {t('downloadLrc')}
                            </button>
                            <button
                                onClick={() => void saveFile(`${song.title || 'song'}.srt`, { blob: new Blob([lrcToSrt(song.lrcContent!)], { type: 'application/x-subrip;charset=utf-8' }) })}
                                title={t('downloadSrtHint')}
                                className="flex-1 flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-zinc-100 dark:bg-white/5 hover:bg-zinc-200 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-400 text-xs font-medium transition-colors"
                            >
                                <Download size={14} />
                                {t('downloadSrt')}
                            </button>
                        </div>
                    )}

                    <PanelBlock
                        id="lyrics"
                        title={t('lyricsSection')}
                        flush
                        actions={
                            <button
                                onClick={async (e) => {
                                    e.stopPropagation();
                                    try {
                                        if (song.lyrics?.trim()) {
                                            await navigator.clipboard.writeText(song.lyrics);
                                            setCopiedLyrics(true);
                                            setTimeout(() => setCopiedLyrics(false), 2000);
                                        }
                                    } catch (error) {
                                        console.error('Failed to copy lyrics:', error);
                                    }
                                }}
                                disabled={!song.lyrics?.trim()}
                                className={`flex items-center gap-1 text-[10px] font-medium transition-colors cursor-pointer disabled:cursor-default disabled:opacity-40 ${copiedLyrics ? 'text-green-500' : 'text-zinc-500 hover:text-black dark:hover:text-white'}`}
                            >
                                <Copy size={12} /> {copiedLyrics ? t('copied') : t('copy')}
                            </button>
                        }
                    >
                        <div className="p-4 max-h-[300px] overflow-y-auto custom-scrollbar">
                            <div className="text-sm text-zinc-700 dark:text-zinc-300 font-mono whitespace-pre-wrap leading-relaxed opacity-90">
                                {song.lyrics?.trim() ? song.lyrics : <div className="text-zinc-500 dark:text-zinc-400 italic text-center py-8">{t('noLyricsSaved')}</div>}
                            </div>
                        </div>
                    </PanelBlock>

                    {/* The score the model planned: engraved, and one click away from the form. */}
                    <SongScore song={song} />

                </div>
            </div>
        </div>
    );
};

/** A block of the song panel; its title folds and opens it, and the choice is kept across restarts. */
const PanelBlock: React.FC<{ id: string; title: string; actions?: React.ReactNode; flush?: boolean; foldedByDefault?: boolean; children: React.ReactNode }> = ({ id, title, actions, flush, foldedByDefault, children }) => {
    const [folded, setFolded] = useState(() => isFolded(keptFolded(SONG_PANEL_FOLDED_KEY), id, foldedByDefault));
    const toggle = () => setFolded(current => {
        keepFolded(marksAfter(keptFolded(SONG_PANEL_FOLDED_KEY), id, !current, foldedByDefault), SONG_PANEL_FOLDED_KEY);
        return !current;
    });
    return (
        <div className="bg-white dark:bg-black/20 rounded-xl border border-zinc-200 dark:border-white/5 overflow-hidden">
            <div className={`px-4 py-3 flex items-center justify-between gap-2 bg-zinc-50 dark:bg-white/5 ${folded ? '' : 'border-b border-zinc-100 dark:border-white/5'}`}>
                <button type="button" onClick={toggle} aria-expanded={!folded} className="flex shrink-0 items-center gap-1.5 text-[10px] font-bold text-zinc-500 uppercase tracking-wider hover:text-black dark:hover:text-white">
                    {title}
                    <ChevronDown size={12} className={folded ? 'transition-transform' : 'rotate-180 transition-transform'} />
                </button>
                {actions && <div className="flex min-w-0 items-center gap-2">{actions}</div>}
            </div>
            {!folded && (flush ? children : <div className="p-3">{children}</div>)}
        </div>
    );
};

/** The ABC score a track was performed from, engraved, with the way back into the form. */
const SongScore: React.FC<{ song: Song }> = ({ song }) => {
    const { t } = useI18n();
    const [open, setOpen] = useState(true);
    const abc = typeof (song.generationParams as Record<string, unknown> | undefined)?.abc === 'string'
        ? String((song.generationParams as Record<string, unknown>).abc).trim()
        : '';
    const cot = (song.generationParams as Record<string, unknown> | undefined)?.cot;
    if (!abc) return null;
    return (
        <div className="bg-white dark:bg-black/20 rounded-xl border border-zinc-200 dark:border-white/5 overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-100 dark:border-white/5 flex items-center justify-between gap-2 bg-zinc-50 dark:bg-white/5">
                <button type="button" onClick={() => setOpen(value => !value)} className="flex items-center gap-1.5 text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
                    <FileMusic size={12} /> {t('scoreTab')}
                    <ChevronDown size={12} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
                </button>
                <div className="flex items-center gap-3">
                    <button
                        type="button"
                        onClick={() => void saveFile(`${song.title || 'score'}.abc`, { blob: new Blob([`${abc}\n`], { type: 'text/vnd.abc' }) })}
                        className="flex items-center gap-1 text-[10px] font-medium text-zinc-500 hover:text-black dark:hover:text-white"
                    >
                        <Download size={12} /> .abc
                    </button>
                    <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent('yue:use-score', {
                            detail: { abc, cot: cot === 'melody' || cot === 'full' ? cot : 'full', lyrics: song.lyrics, title: song.title },
                        }))}
                        className="flex items-center gap-1 text-[10px] font-semibold text-pink-600 hover:text-pink-500 dark:text-pink-300"
                    >
                        <Repeat size={12} /> {t('useScore')}
                    </button>
                </div>
            </div>
            {open && (
                <div className="max-h-[420px] overflow-auto bg-white p-2 custom-scrollbar">
                    <ScoreView
                        abc={abc}
                        title={song.title}
                        lyrics={song.lyrics}
                        onEdit={() => window.dispatchEvent(new CustomEvent('yue:use-score', {
                            detail: { abc, cot: cot === 'melody' || cot === 'full' ? cot : 'full', lyrics: song.lyrics, title: song.title, edit: true },
                        }))}
                    />
                </div>
            )}
        </div>
    );
};
