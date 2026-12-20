import React, { useCallback, useMemo, useRef, useState, useEffect, useLayoutEffect } from 'react';
import { useKaraokeStatus } from '../services/studioQueries';
import { MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE, PLAYBACK_RATE_PRESETS, semitonesFromPlaybackRate } from '../services/playbackTempo';
import { TRACK_ARTIST } from '../services/studio';
import { Song } from '../types';
import { Play, Pause, SkipBack, SkipForward, Repeat, Shuffle, Download, MoreVertical, Volume2, VolumeX, Maximize2, Repeat1, CircleStop, ChevronDown, ChevronUp, Mic2 } from 'lucide-react';
import { useResponsive } from '../context/ResponsiveContext';
import { useI18n } from '../context/I18nContext';
import { SongDropdownMenu } from './SongDropdownMenu';
import { canRateSong, SongHeart } from './SongHeart';
import { SongCover } from './AlbumCover';
import { PlayerExtraButtons } from './player/PlayerExtraButtons';
import { downloadSongAudio } from '../services/songDownload';
import { captionSummary } from '../services/examples';
import { getCurrentLrcIndex, parseLrc } from '../services/lrc-parser';
import { named } from '../services/accessibleName';
import { pageZoom, UI_SCALE_EVENT } from '../services/uiScale';
import { libraryTrackSource } from '../services/playerTempo';

interface PlayerProps {
    currentSong: Song | null;
    isPlaying: boolean;
    onTogglePlay: () => void;
    currentTime: number;
    duration: number;
    onSeek: (time: number) => void;
    onNext: () => void;
    onPrevious: () => void;
    volume: number;
    onVolumeChange: (val: number) => void;
    playbackRate: number;
    onPlaybackRateChange: (rate: number) => void;
    audioRef: React.RefObject<HTMLAudioElement>;
    isShuffle: boolean;
    onToggleShuffle: () => void;
    repeatMode: 'none' | 'all' | 'one' | 'stop';
    onToggleRepeat: () => void;
    isLiked: boolean;
    rating?: number;
    onToggleLike: () => void;
    onUnlike: () => void;
    onRate: (rating: number | null) => void;
    onPlayFirst?: () => void;
}

/** Unlike the browser's time-stretch playback, this control couples rate and pitch.
 * The library transport applies the same rate with pitch preservation disabled.
 */
const SpeedPitchControl: React.FC<{
    rate: number;
    onRateChange: (rate: number) => void;
    t: (key: import('../i18n/translations').TranslationKey) => string;
}> = ({ rate, onRateChange, t }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return undefined;
        const outside = (event: MouseEvent) => {
            if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
        };
        const key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                if (ref.current?.contains(document.activeElement)) trigger.current?.focus();
            }
        };
        document.addEventListener('mousedown', outside);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('mousedown', outside);
            document.removeEventListener('keydown', key);
        };
    }, [open]);
    const rounded = Math.round(rate * 100) / 100;
    const semitones = semitonesFromPlaybackRate(rate);
    return (
        <div className="relative hidden lg:block" ref={ref}>
            <button ref={trigger} type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="dialog"
                aria-label={t('speedPitchTitle')}
                className="min-w-[44px] rounded-md px-2 py-1 font-mono text-[11px] font-bold hover:bg-zinc-200 dark:hover:bg-white/10"
            >{rounded}x</button>
            {open && (
                <div role="dialog" aria-label={t('speedPitchTitle')}
                    className="absolute bottom-full right-0 z-50 mb-2 w-[280px] rounded-xl border border-zinc-200 bg-white p-3 text-zinc-900 shadow-2xl dark:border-white/10 dark:bg-zinc-800 dark:text-white">
                    <div className="mb-1 flex items-center justify-between gap-2 text-xs font-semibold">
                        <span>{t('speedPitchTitle')}</span>
                        <button type="button" onClick={() => onRateChange(1)} className="rounded-md px-2 py-1 text-pink-600 hover:bg-zinc-100 dark:text-pink-400 dark:hover:bg-white/10">{t('speedPitchReset')}</button>
                    </div>
                    <div className="mb-2 flex items-center justify-between font-mono text-sm">
                        <strong>{Math.round(rate * 100)}%</strong>
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">{semitones >= 0 ? '+' : ''}{semitones.toFixed(1)} st</span>
                    </div>
                    <input type="range" min={MIN_PLAYBACK_RATE} max={MAX_PLAYBACK_RATE} step="0.01" value={rate}
                        aria-label={t('speedPitchTitle')} onChange={event => onRateChange(Number(event.target.value))}
                        className="mb-3 w-full cursor-pointer accent-pink-500" />
                    <div className="grid grid-cols-4 gap-1.5">
                        {PLAYBACK_RATE_PRESETS.map(preset => (
                            <button type="button" key={preset} onClick={() => onRateChange(preset)}
                                aria-pressed={Math.abs(rate - preset) < 0.005}
                                className={`rounded-md px-1 py-2 text-center font-mono text-[11px] transition-colors ${Math.abs(rate - preset) < 0.005
                                    ? 'bg-pink-600 text-white'
                                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/20'}`}>
                                {preset}x
                            </button>
                        ))}
                    </div>
                    <p className="mt-2 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{t('speedPitchHint')}</p>
                </div>
            )}
        </div>
    );
};

export const Player: React.FC<PlayerProps> = ({
    currentSong,
    isPlaying,
    onTogglePlay,
    currentTime,
    duration,
    onSeek,
    onNext,
    onPrevious,
    volume,
    onVolumeChange,
    playbackRate,
    onPlaybackRateChange,
    audioRef,
    isShuffle,
    onToggleShuffle,
    repeatMode,
    onToggleRepeat,
    isLiked,
    rating,
    onToggleLike,
    onUnlike,
    onRate,
    onPlayFirst,
}) => {
    const { isMobile } = useResponsive();
    const { t } = useI18n();
    const progressBarRef = useRef<HTMLDivElement>(null);
    const fullscreenProgressRef = useRef<HTMLDivElement>(null);
    const fullscreenContentRef = useRef<HTMLDivElement>(null);
    const lyricsTriggerRef = useRef<HTMLButtonElement>(null);
    const lyricsListRef = useRef<HTMLUListElement>(null);
    const [isHoveringVolume, setIsHoveringVolume] = useState(false);
    const volumeHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [showDropdown, setShowDropdown] = useState(false);
    const [isFullscreen, setIsFullscreen] = useState(false);
    const [lyricsOpen, setLyricsOpen] = useState(false);
    const [lyricsSeekable, setLyricsSeekable] = useState(false);

    const karaokeOn = useKaraokeStatus().data?.enabled === true;
    const lrcContent = currentSong?.lrcContent;
    const karaokeLines = useMemo(
        () => (karaokeOn && lrcContent ? parseLrc(lrcContent) : []),
        [karaokeOn, lrcContent],
    );
    const currentLineIndex = getCurrentLrcIndex(karaokeLines, currentTime);
    const hasLyrics = karaokeLines.length > 0;
    const songId = currentSong?.id;
    const songUrl = currentSong?.audioUrl;
    const songVersion = currentSong?.activeVersion ?? 'original';

    const canSeekLyrics = useCallback(() => {
        const audio = audioRef.current;
        const source = audio?.src;
        if (!audio || !source || !songId || !songUrl) return false;
        if (audio.currentSrc !== source || audio.readyState < 1
            || Number.isNaN(audio.duration) || audio.seekable.length === 0) return false;

        const expected = libraryTrackSource({ id: songId, audioUrl: songUrl, activeVersion: songVersion }, audio.ownerDocument.baseURI);
        if (source === expected.href) return true;
        if (expected.pathname !== `/v1/library/media/${encodeURIComponent(songId)}`) return false;

        const loaded = new URL(source);
        loaded.searchParams.delete('v');
        expected.searchParams.delete('v');
        return loaded.href === expected.href;
    }, [audioRef, songId, songUrl, songVersion]);

    useLayoutEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;

        const updateSeekable = () => {
            const seekable = canSeekLyrics();
            if (lyricsOpen && hasLyrics) setLyricsSeekable(seekable);
        };
        const events = ['loadstart', 'emptied', 'loadedmetadata', 'durationchange', 'progress', 'canplay', 'error'];
        updateSeekable();
        events.forEach(event => audio.addEventListener(event, updateSeekable));
        return () => events.forEach(event => audio.removeEventListener(event, updateSeekable));
    }, [audioRef, canSeekLyrics, hasLyrics, lyricsOpen]);

    useLayoutEffect(() => {
        const content = fullscreenContentRef.current;
        const trigger = lyricsTriggerRef.current;
        const list = lyricsListRef.current;
        if (!content || !trigger || !list) return;

        const fitLyrics = () => {
            const spaceAbove = (trigger.getBoundingClientRect().top - content.getBoundingClientRect().top) / pageZoom();
            list.style.maxHeight = `clamp(0px, calc(${spaceAbove}px - 0.5rem), 35vh)`;
        };
        fitLyrics();
        window.addEventListener('resize', fitLyrics);
        window.addEventListener(UI_SCALE_EVENT, fitLyrics);
        return () => {
            window.removeEventListener('resize', fitLyrics);
            window.removeEventListener(UI_SCALE_EVENT, fitLyrics);
        };
    }, [hasLyrics, isFullscreen, isMobile, lyricsOpen]);

    // Close fullscreen on Escape key
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && isFullscreen) {
                setIsFullscreen(false);
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isFullscreen]);

    // Hide player when no song selected
    if (!currentSong) {
        return null;
    }

    const formatTime = (time: number) => {
        if (isNaN(time)) return "0:00";
        const minutes = Math.floor(time / 60);
        const seconds = Math.floor(time % 60);
        return `${minutes}:${seconds.toString().padStart(2, '0')}`;
    };

    const handleSeekInteraction = (e: React.MouseEvent<HTMLDivElement>, ref: React.RefObject<HTMLDivElement>) => {
        if (!ref.current || !duration) return;
        const rect = ref.current.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const width = rect.width;
        const percentage = Math.max(0, Math.min(1, x / width));
        onSeek(percentage * duration);
    };

    const progressPercent = duration ? (currentTime / duration) * 100 : 0;

    const seekToLyric = (time: number) => {
        // Recheck the media at activation so App never queues an unscoped lyric seek during a track change.
        if (canSeekLyrics()) onSeek(time);
    };
    const lyricsLabel = t('lyricsSection');
    const currentLyric = karaokeLines[currentLineIndex]?.text;
    const lyricsControl = hasLyrics && (
        <div className="relative" onKeyDown={(event) => {
            if (event.code === 'Space' || event.key === ' ') event.stopPropagation();
            if (event.key === 'Escape' && lyricsOpen) {
                event.stopPropagation();
                setLyricsOpen(false);
                lyricsTriggerRef.current?.focus();
            }
        }}>
            <button
                ref={lyricsTriggerRef}
                type="button"
                aria-label={currentLyric ? `${currentLyric} — ${lyricsLabel}` : lyricsLabel}
                aria-expanded={lyricsOpen}
                onClick={(event) => {
                    event.stopPropagation();
                    setLyricsOpen(!lyricsOpen);
                }}
                className="flex max-w-full items-center gap-1 rounded-sm text-left text-xs font-medium text-zinc-800 hover:text-pink-600 dark:text-zinc-100 dark:hover:text-pink-400"
            >
                <Mic2 size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{currentLyric || lyricsLabel}</span>
            </button>
            {lyricsOpen && (
                <ul
                    ref={lyricsListRef}
                    aria-label={lyricsLabel}
                    className="absolute bottom-full left-0 z-10 mb-2 max-h-[35vh] w-72 max-w-[calc(100vw-6rem)] overflow-y-auto rounded-lg border border-zinc-200 bg-white p-1 text-left text-sm text-zinc-800 shadow-xl dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100"
                    onClick={(event) => event.stopPropagation()}
                >
                    {karaokeLines.map((line, index) => {
                        const isCurrent = index === currentLineIndex;
                        return (
                            <li key={index} className={`relative rounded-md ${isCurrent ? 'bg-pink-500/10 font-semibold' : ''}`}>
                                <button
                                    type="button"
                                    aria-label={line.words ? line.text : undefined}
                                    aria-current={isCurrent ? 'true' : undefined}
                                    aria-disabled={isCurrent || !lyricsSeekable || undefined}
                                    onClick={() => {
                                        if (!isCurrent) seekToLyric(line.time);
                                    }}
                                    className={`w-full rounded-md px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pink-500 ${line.words ? 'absolute inset-0' : ''} ${!isCurrent && lyricsSeekable ? 'cursor-pointer hover:bg-zinc-500/10' : ''}`}
                                >
                                    {!line.words && line.text}
                                </button>
                                {line.words && (
                                    // Word buttons sit over the row button without nesting interactive elements.
                                    <span className="pointer-events-none relative block px-3 py-1.5">
                                        {line.words.map((word, wordIndex) => (
                                            <React.Fragment key={wordIndex}>
                                                {wordIndex > 0 && !word.joined && ' '}
                                                <button
                                                    type="button"
                                                    aria-disabled={!lyricsSeekable || undefined}
                                                    onClick={() => seekToLyric(word.time)}
                                                    className={`pointer-events-auto rounded-sm focus-visible:outline-pink-500 ${lyricsSeekable ? 'cursor-pointer hover:underline' : ''}`}
                                                >
                                                    {word.text}
                                                </button>
                                            </React.Fragment>
                                        ))}
                                    </span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );

    const handleDownload = async () => {
        if (!currentSong) return;
        try {
            await downloadSongAudio(currentSong);
        } catch (error) {
            console.error('Download failed:', error);
        }
    };

    if (isMobile) {
        if (isFullscreen) {
            return (
                <div className="fixed inset-0 z-50 bg-linear-to-b from-zinc-100 to-zinc-50 dark:from-zinc-900 dark:to-black flex flex-col safe-area-inset-top safe-area-inset-bottom transition-colors duration-300">
                    {/* Header with close button */}
                    <div className="flex items-center justify-between px-4 py-3">
                        <button
                            onClick={() => setIsFullscreen(false)}
                            {...named(t('collapsePlayer'))}
                            className="p-2 text-zinc-600 dark:text-white/70 tap-highlight-none"
                        >
                            <ChevronDown size={28} />
                        </button>
                        <span className="text-xs text-zinc-500 dark:text-white/50 uppercase tracking-wider">{t('nowPlaying')}</span>
                        <div className="w-11" />
                    </div>

                    {/* Album Art */}
                    <div className="flex-1 flex items-center justify-center px-8 py-4">
                        <div className="w-full max-w-[280px] aspect-square rounded-lg overflow-hidden shadow-2xl">
                            <SongCover song={currentSong} size="full" className="w-full h-full" />
                        </div>
                    </div>

                    {/* Song Info */}
                    <div className="px-6 mb-4">
                        <div className="flex items-center justify-between">
                            <div className="flex-1 min-w-0 mr-4">
                                <h2
                                    onClick={() => {
                                        setIsFullscreen(false);
                                    }}
                                    className="text-xl font-bold text-zinc-900 dark:text-white truncate"
                                >
                                    {currentSong.title}
                                </h2>
                                <p className="text-sm text-zinc-500 dark:text-white/60 truncate mt-1">
                                    {currentSong.creator || TRACK_ARTIST}
                                </p>
                                {lyricsControl}
                            </div>
                            {canRateSong(currentSong) && (
                                <SongHeart
                                    key={currentSong.id}
                                    liked={isLiked}
                                    rating={rating}
                                    onLike={onToggleLike}
                                    onUnlike={onUnlike}
                                    onRate={onRate}
                                    iconSize={24}
                                    className={`p-2 tap-highlight-none ${isLiked ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 dark:text-white/50'}`}
                                />
                            )}
                        </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="px-6 mb-2">
                        <div
                            ref={fullscreenProgressRef}
                            className="w-full h-1.5 bg-zinc-300 dark:bg-white/20 rounded-full cursor-pointer relative"
                            onClick={(e) => handleSeekInteraction(e, fullscreenProgressRef)}
                        >
                            <div
                                className="h-full bg-zinc-900 dark:bg-white rounded-full relative"
                                style={{ width: `${progressPercent}%` }}
                            >
                                <div className="absolute right-0 top-1/2 -translate-y-1/2 w-4 h-4 bg-zinc-900 dark:bg-white rounded-full shadow-lg -mr-2" />
                            </div>
                        </div>
                        <div className="flex justify-between mt-2 text-xs text-zinc-500 dark:text-white/50 font-mono">
                            <span>{formatTime(currentTime)}</span>
                            <span>{formatTime(duration || 0)}</span>
                        </div>
                    </div>

                    {/* Main Controls */}
                    <div className="flex items-center justify-center gap-8 py-4">
                        <button
                            onClick={onToggleShuffle}
                            {...named(t('shuffle'))} aria-pressed={isShuffle}
                            className={`p-2 tap-highlight-none ${isShuffle ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 dark:text-white/50'}`}
                        >
                            <Shuffle size={22} />
                        </button>
                        <button
                            onClick={onPrevious}
                            {...named(t('previous'))}
                            className="p-2 text-zinc-800 dark:text-white tap-highlight-none"
                        >
                            <SkipBack size={32} fill="currentColor" />
                        </button>
                        <button
                            onClick={onTogglePlay}
                            {...named(isPlaying ? t('pause') : t('play'))}
                            className="w-16 h-16 rounded-full bg-zinc-900 dark:bg-white text-white dark:text-black flex items-center justify-center shadow-lg tap-highlight-none"
                        >
                            {isPlaying ? <Pause size={32} fill="currentColor" /> : <Play size={32} fill="currentColor" className="ml-1" />}
                        </button>
                        <button
                            onClick={onNext}
                            {...named(t('next'))}
                            className="p-2 text-zinc-800 dark:text-white tap-highlight-none"
                        >
                            <SkipForward size={32} fill="currentColor" />
                        </button>
                        <button
                            onClick={onToggleRepeat}
                            {...named(t(`repeatMode_${repeatMode}`))}
                            className={`p-2 tap-highlight-none relative ${repeatMode !== 'none' ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 dark:text-white/50'}`}
                        >
                            {repeatMode === 'one' ? <Repeat1 size={22} /> : repeatMode === 'stop' ? <CircleStop size={22} /> : <Repeat size={22} />}
                        </button>
                    </div>

                    {/* Volume Control - Vertical */}
                    <div className="flex flex-col items-center gap-3 px-6 py-4">
                        <div className="relative h-32 w-8 flex items-center justify-center">
                            <input
                                type="range"
                                min="0"
                                max="1"
                                step="0.01"
                                value={volume}
                                onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                                className="w-32 h-8 -rotate-90 origin-center appearance-none bg-transparent cursor-pointer"
                                style={{
                                    WebkitAppearance: 'none',
                                    background: `linear-gradient(to right, rgb(236 72 153) 0%, rgb(236 72 153) ${volume * 100}%, rgb(228 228 231) ${volume * 100}%, rgb(228 228 231) 100%)`
                                }}
                            />
                        </div>
                        <button
                            onClick={() => onVolumeChange(volume === 0 ? 0.8 : 0)}
                            {...named(t('mute'))} aria-pressed={volume === 0}
                            className="text-zinc-400 dark:text-white/50 tap-highlight-none"
                        >
                            {volume === 0 ? <VolumeX size={20} /> : <Volume2 size={20} />}
                        </button>
                    </div>

                    {/* Extra Actions */}
                    <div className="flex items-center justify-center gap-6 px-6 pb-6 text-zinc-400 dark:text-white/50">
                        <button
                            onClick={handleDownload}
                            className="p-3 tap-highlight-none"
                            {...named(t('downloadAudio'))}
                        >
                            <Download size={20} />
                        </button>
                        <button
                            onClick={() => setShowDropdown(!showDropdown)}
                            {...named(t('moreActions'))} aria-haspopup="menu" aria-expanded={showDropdown}
                            className="p-3 tap-highlight-none relative"
                        >
                            <MoreVertical size={20} />
                        </button>
                    </div>

                    {showDropdown && (
                        <div className="absolute bottom-24 left-1/2 -translate-x-1/2">
                            <SongDropdownMenu
                                song={currentSong}
                                isOpen={showDropdown}
                                onClose={() => setShowDropdown(false)}
                                liked={isLiked}
                                rating={rating}
                            />
                        </div>
                    )}
                </div>
            );
        }

        return (
            <div className="bg-white dark:bg-black/95 backdrop-blur-sm border-t border-zinc-200 dark:border-white/10 flex flex-col z-50 transition-colors duration-300 safe-area-inset-bottom">
                {/* Progress Bar - taller for touch */}
                <div
                    ref={progressBarRef}
                    className="w-full h-1 bg-zinc-200 dark:bg-zinc-800 cursor-pointer relative"
                    onClick={(e) => handleSeekInteraction(e, progressBarRef)}
                >
                    <div
                        className="h-full bg-pink-600 dark:bg-pink-500"
                        style={{ width: `${progressPercent}%` }}
                    />
                </div>

                {/* Main content: Song info left, controls right */}
                <div className="flex items-center px-3 py-2 gap-3">
                    {/* Song Info - takes available space, tap to expand */}
                    <div
                        className="flex items-center gap-3 flex-1 min-w-0"
                        onClick={() => setIsFullscreen(true)}
                    >
                        <div className="w-11 h-11 rounded-sm bg-zinc-200 dark:bg-zinc-800 overflow-hidden shadow-xs shrink-0 relative">
                            <SongCover song={currentSong} size="full" className="w-full h-full" />
                            <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 active:opacity-100 transition-opacity">
                                <ChevronUp size={20} className="text-white" />
                            </div>
                        </div>
                        <div className="flex-1 min-w-0">
                            <h4 className="text-sm font-semibold text-zinc-900 dark:text-white truncate">
                                {currentSong.title}
                            </h4>
                            {lyricsControl || (
                                <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                                    {currentSong.creator || TRACK_ARTIST}
                                </p>
                            )}
                        </div>
                    </div>

                    {/* Mobile Controls - compact */}
                    <div className="flex items-center gap-1 shrink-0">
                        {canRateSong(currentSong) && (
                            <SongHeart
                                key={currentSong.id}
                                liked={isLiked}
                                rating={rating}
                                onLike={onToggleLike}
                                onUnlike={onUnlike}
                                onRate={onRate}
                                iconSize={20}
                                className={`p-2 tap-highlight-none ${isLiked ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400'}`}
                            />
                        )}
                        <button
                            onClick={onPrevious}
                            {...named(t('previous'))}
                            className="p-2 text-zinc-700 dark:text-zinc-300 tap-highlight-none"
                        >
                            <SkipBack size={22} fill="currentColor" />
                        </button>
                        <button
                            onClick={onTogglePlay}
                            {...named(isPlaying ? t('pause') : t('play'))}
                            className="w-11 h-11 rounded-full bg-zinc-900 dark:bg-white text-white dark:text-black flex items-center justify-center shadow-lg tap-highlight-none"
                        >
                            {isPlaying ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" className="ml-0.5" />}
                        </button>
                        <button
                            onClick={onNext}
                            {...named(t('next'))}
                            className="p-2 text-zinc-700 dark:text-zinc-300 tap-highlight-none"
                        >
                            <SkipForward size={22} fill="currentColor" />
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // Desktop fullscreen mode
    if (isFullscreen) {
        return (
            <div
                className="fixed inset-0 z-50 bg-linear-to-b from-zinc-100 to-zinc-50 dark:from-zinc-900 dark:to-black flex flex-col transition-colors duration-300"
                onClick={() => setIsFullscreen(false)}
            >
                {/* Header with close button */}
                <div className="flex items-center justify-between px-6 py-4" onClick={(e) => e.stopPropagation()}>
                    <button
                        onClick={() => setIsFullscreen(false)}
                        {...named(t('collapsePlayer'))}
                        className="p-2 text-zinc-600 dark:text-white/70 hover:bg-zinc-200 dark:hover:bg-white/10 rounded-full transition-colors"
                    >
                        <ChevronDown size={28} />
                    </button>
                    <span className="text-sm text-zinc-500 dark:text-white/50 uppercase tracking-wider font-medium">{t('nowPlaying')}</span>
                    <div className="w-11" />
                </div>

                {/* Main content area */}
                <div ref={fullscreenContentRef} className="flex-1 flex items-center justify-center px-8 py-4 overflow-hidden" onClick={(e) => e.stopPropagation()}>
                    <div className="flex flex-col lg:flex-row items-center gap-8 lg:gap-16 max-w-5xl w-full">
                        {/* Album Art */}
                        <div className="w-full max-w-[320px] lg:max-w-[400px] aspect-square rounded-lg overflow-hidden shadow-2xl shrink-0">
                            <SongCover song={currentSong} size="full" className="w-full h-full" />
                        </div>

                        {/* Right side: Song info and controls */}
                        <div className="flex flex-col items-center lg:items-start gap-6 flex-1 min-w-0 max-w-lg">
                            {/* Song Info */}
                            <div className="text-center lg:text-left w-full">
                                <h2
                                    onClick={() => {
                                        setIsFullscreen(false);
                                    }}
                                    className="text-2xl lg:text-3xl font-bold text-zinc-900 dark:text-white truncate cursor-pointer hover:underline"
                                >
                                    {currentSong.title}
                                </h2>
                                <p className="text-base lg:text-lg text-zinc-500 dark:text-white/60 truncate mt-2">
                                    {currentSong.creator || TRACK_ARTIST}
                                </p>
                                {lyricsControl}
                            </div>

                            {/* Progress Bar */}
                            <div className="w-full">
                                <div
                                    ref={fullscreenProgressRef}
                                    className="w-full h-2 bg-zinc-300 dark:bg-white/20 rounded-full cursor-pointer relative group"
                                    onClick={(e) => handleSeekInteraction(e, fullscreenProgressRef)}
                                >
                                    <div
                                        className="h-full bg-zinc-900 dark:bg-white rounded-full relative group-hover:bg-pink-600 dark:group-hover:bg-pink-500 transition-colors"
                                        style={{ width: `${progressPercent}%` }}
                                    >
                                        <div className="absolute right-0 top-1/2 -translate-y-1/2 w-4 h-4 bg-zinc-900 dark:bg-white group-hover:bg-pink-600 dark:group-hover:bg-pink-500 rounded-full shadow-lg -mr-2 opacity-0 group-hover:opacity-100 transition-opacity" />
                                    </div>
                                </div>
                                <div className="flex justify-between mt-2 text-sm text-zinc-500 dark:text-white/50 font-mono">
                                    <span>{formatTime(currentTime)}</span>
                                    <span>{formatTime(duration || 0)}</span>
                                </div>
                            </div>

                            {/* Main Controls */}
                            <div className="flex items-center justify-center gap-8 py-2 w-full">
                                <button
                                    onClick={onToggleShuffle}
                                    {...named(t('shuffle'))} aria-pressed={isShuffle}
                                    className={`p-2 transition-colors ${isShuffle ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white'}`}
                                >
                                    <Shuffle size={22} />
                                </button>
                                <button
                                    onClick={onPrevious}
                                    {...named(t('previous'))}
                                    className="p-2 text-zinc-800 dark:text-white hover:scale-110 transition-transform"
                                >
                                    <SkipBack size={36} fill="currentColor" />
                                </button>
                                <button
                                    onClick={onTogglePlay}
                                    {...named(isPlaying ? t('pause') : t('play'))}
                                    className="w-18 h-18 p-5 rounded-full bg-zinc-900 dark:bg-white text-white dark:text-black flex items-center justify-center shadow-lg hover:scale-105 transition-transform"
                                >
                                    {isPlaying ? <Pause size={36} fill="currentColor" /> : <Play size={36} fill="currentColor" className="ml-1" />}
                                </button>
                                <button
                                    onClick={onNext}
                                    {...named(t('next'))}
                                    className="p-2 text-zinc-800 dark:text-white hover:scale-110 transition-transform"
                                >
                                    <SkipForward size={36} fill="currentColor" />
                                </button>
                                <button
                                    onClick={onToggleRepeat}
                            {...named(t(`repeatMode_${repeatMode}`))}
                                    className={`p-2 transition-colors relative ${repeatMode !== 'none' ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white'}`}
                                >
                                    {repeatMode === 'one' ? <Repeat1 size={22} /> : repeatMode === 'stop' ? <CircleStop size={22} /> : <Repeat size={22} />}
                                    {repeatMode !== 'none' && <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 bg-current rounded-full"></div>}
                                </button>
                            </div>

                            {/* Speed and pitch: the slider and presets share one playback rate. */}
                            <SpeedPitchControl rate={playbackRate} onRateChange={onPlaybackRateChange} t={t} />

                            {/* Volume Control */}
                            <div className="flex items-center gap-4 w-full max-w-xs">
                                <button
                                    onClick={() => onVolumeChange(volume === 0 ? 0.8 : 0)}
                                    {...named(t('mute'))} aria-pressed={volume === 0}
                                    className="text-zinc-500 dark:text-white/50 hover:text-zinc-900 dark:hover:text-white transition-colors"
                                >
                                    {volume === 0 ? <VolumeX size={22} /> : <Volume2 size={22} />}
                                </button>
                                <div className="flex-1 h-1.5 bg-zinc-300 dark:bg-white/20 rounded-full relative">
                                    <input
                                        type="range"
                                        min="0"
                                        max="1"
                                        step="0.01"
                                        value={volume}
                                        onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                                    />
                                    <div
                                        className="h-full bg-zinc-700 dark:bg-white/70 rounded-full"
                                        style={{ width: `${volume * 100}%` }}
                                    />
                                    <div
                                        className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 bg-zinc-700 dark:bg-white/70 rounded-full shadow-sm pointer-events-none"
                                        style={{
                                            left: `clamp(0px, calc(${volume * 100}% - 7px), calc(100% - 14px))`
                                        }}
                                    />
                                </div>
                            </div>

                            {/* Extra Actions */}
                            <div className="flex items-center justify-center gap-4 text-zinc-400 dark:text-white/50">
                                {canRateSong(currentSong) && (
                                    <SongHeart
                                        key={currentSong.id}
                                        liked={isLiked}
                                        rating={rating}
                                        onLike={onToggleLike}
                                        onUnlike={onUnlike}
                                        onRate={onRate}
                                        iconSize={22}
                                        className={`p-3 rounded-full hover:bg-zinc-200 dark:hover:bg-white/10 transition-colors ${isLiked ? 'text-pink-600 dark:text-pink-500' : ''}`}
                                    />
                                )}
                                <button
                                    onClick={handleDownload}
                                    className="p-3 rounded-full hover:bg-zinc-200 dark:hover:bg-white/10 transition-colors"
                                    {...named(t('downloadAudio'))}
                                >
                                    <Download size={20} />
                                </button>
                                <div className="relative">
                                    <button
                                        onClick={() => setShowDropdown(!showDropdown)}
                                        {...named(t('moreActions'))} aria-haspopup="menu" aria-expanded={showDropdown}
                                        className="p-3 rounded-full hover:bg-zinc-200 dark:hover:bg-white/10 transition-colors"
                                    >
                                        <MoreVertical size={20} />
                                    </button>
                                    {showDropdown && (
                                        <SongDropdownMenu
                                            song={currentSong}
                                            isOpen={showDropdown}
                                            onClose={() => setShowDropdown(false)}
                                            liked={isLiked}
                                            rating={rating}
                                        />
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="h-20 lg:h-24 bg-white dark:bg-black/95 backdrop-blur-sm border-t border-zinc-200 dark:border-white/10 flex flex-col z-50 transition-colors duration-300 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.1)] dark:shadow-none">

            {/* Progress Bar */}
            <div
                ref={progressBarRef}
                className="w-full h-1 lg:h-1.5 bg-zinc-200 dark:bg-zinc-800 cursor-pointer group relative"
                onClick={(e) => handleSeekInteraction(e, progressBarRef)}
            >
                <div
                    className="h-full bg-zinc-900 dark:bg-white relative group-hover:bg-pink-600 dark:group-hover:bg-pink-500 transition-colors"
                    style={{ width: `${progressPercent}%` }}
                >
                    <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 bg-zinc-900 dark:bg-white group-hover:bg-pink-600 dark:group-hover:bg-pink-500 rounded-full shadow-lg -mr-2 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
                {/* Hit area for easier clicking */}
                <div className="absolute top-1/2 -translate-y-1/2 w-full h-4 -z-10"></div>
            </div>

            <div className="flex-1 flex items-center justify-between px-2 sm:px-4 lg:px-6 gap-2 sm:gap-4">

                {/* Song Info */}
                <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 max-w-[30%] lg:max-w-[33%]">
                    <div className="w-10 h-10 lg:w-12 lg:h-12 rounded-sm bg-zinc-200 dark:bg-zinc-800 overflow-hidden shadow-xs shrink-0">
                        <SongCover song={currentSong} size="full" className="w-full h-full" />
                    </div>
                    <div className="min-w-0">
                        <h4 className="text-xs sm:text-sm font-bold text-zinc-900 dark:text-white truncate">
                            {currentSong.title}
                        </h4>
                        {lyricsControl || (
                            <p className="text-[10px] sm:text-xs truncate text-zinc-500 dark:text-zinc-400">
                                {captionSummary(currentSong.style || '')}
                            </p>
                        )}
                    </div>
                    {canRateSong(currentSong) && (
                        <SongHeart
                            key={currentSong.id}
                            liked={isLiked}
                            rating={rating}
                            onLike={onToggleLike}
                            onUnlike={onUnlike}
                            onRate={onRate}
                            iconSize={18}
                            className={`ml-1 sm:ml-2 transition-colors shrink-0 hidden sm:inline-flex ${isLiked ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white'}`}
                        />
                    )}
                </div>

                {/* Controls */}
                <div className="flex flex-col items-center justify-center shrink-0">
                    <div className="flex items-center gap-2 sm:gap-4 lg:gap-6">
                        <button
                            onClick={onToggleShuffle}
                            {...named(t('shuffle'))} aria-pressed={isShuffle}
                            className={`transition-colors hidden sm:block ${isShuffle ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white'}`}
                        >
                            <Shuffle size={16} />
                        </button>
                        <button
                            onClick={onPrevious}
                            {...named(t('previous'))}
                            className="text-zinc-700 dark:text-zinc-300 hover:text-black dark:hover:text-white transition-colors"
                        >
                            <SkipBack size={18} className="sm:w-[22px] sm:h-[22px]" fill="currentColor" />
                        </button>
                        <button
                            onClick={onTogglePlay}
                            {...named(isPlaying ? t('pause') : t('play'))}
                            className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-zinc-900 dark:bg-white text-white dark:text-black flex items-center justify-center hover:scale-105 transition-transform shadow-lg"
                        >
                            {isPlaying ? <Pause size={18} className="sm:w-5 sm:h-5" fill="currentColor" /> : <Play size={18} className="sm:w-5 sm:h-5 ml-0.5" fill="currentColor" />}
                        </button>
                        <button
                            onClick={onNext}
                            {...named(t('next'))}
                            className="text-zinc-700 dark:text-zinc-300 hover:text-black dark:hover:text-white transition-colors"
                        >
                            <SkipForward size={18} className="sm:w-[22px] sm:h-[22px]" fill="currentColor" />
                        </button>
                        <button
                            onClick={onToggleRepeat}
                            {...named(t(`repeatMode_${repeatMode}`))}
                            className={`transition-colors hidden sm:block ${repeatMode !== 'none' ? 'text-pink-600 dark:text-pink-500' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white'} relative`}
                        >
                            {repeatMode === 'one' ? <Repeat1 size={16} /> : repeatMode === 'stop' ? <CircleStop size={16} /> : <Repeat size={16} />}
                            {repeatMode !== 'none' && <div className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-1 h-1 bg-current rounded-full"></div>}
                        </button>
                    </div>
                </div>

                {/* Volume & Extras */}
                <div className="flex items-center justify-end gap-1 sm:gap-2 lg:gap-3 min-w-0 flex-1 max-w-[30%] lg:max-w-[33%] text-zinc-500 dark:text-zinc-400">
                    <span className="text-[10px] sm:text-xs font-mono text-right text-zinc-600 dark:text-zinc-400 hidden md:block">
                        {formatTime(currentTime)} / {formatTime(duration || 0)}
                    </span>

                    {/* Speed and pitch, like a compact DJ rate control. */}
                    <SpeedPitchControl rate={playbackRate} onRateChange={onPlaybackRateChange} t={t} />

                    {/* Volume Control with Vertical Slider */}
                    <div
                        className="relative group hidden md:block"
                        onMouseEnter={() => {
                            if (volumeHideTimer.current) clearTimeout(volumeHideTimer.current);
                            setIsHoveringVolume(true);
                        }}
                        onMouseLeave={() => {
                            volumeHideTimer.current = setTimeout(() => setIsHoveringVolume(false), 400);
                        }}
                    >
                        <button
                            onClick={() => onVolumeChange(volume === 0 ? 0.8 : 0)}
                            {...named(t('mute'))} aria-pressed={volume === 0}
                            className="p-1.5 lg:p-2 hover:bg-zinc-100 dark:hover:bg-white/10 rounded-full transition-colors"
                        >
                            {volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                        </button>

                        {/* Vertical Volume Slider */}
                        {isHoveringVolume && (
                            <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 pb-2">
                                <div className="bg-white dark:bg-zinc-800 rounded-lg shadow-xl border border-zinc-200 dark:border-white/10 p-2">
                                    <div className="relative h-24 w-8 flex items-center justify-center">
                                        <input
                                            type="range"
                                            min="0"
                                            max="1"
                                            step="0.01"
                                            value={volume}
                                            onChange={(e) => onVolumeChange(parseFloat(e.target.value))}
                                            className="w-24 h-8 -rotate-90 origin-center appearance-none bg-transparent cursor-pointer"
                                            style={{
                                                WebkitAppearance: 'none',
                                                background: `linear-gradient(to right, rgb(236 72 153) 0%, rgb(236 72 153) ${volume * 100}%, rgb(228 228 231) ${volume * 100}%, rgb(228 228 231) 100%)`
                                            }}
                                        />
                                    </div>
                                    <div className="text-[10px] text-center font-mono text-zinc-600 dark:text-zinc-400 mt-1">
                                        {Math.round(volume * 100)}%
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>

                    <PlayerExtraButtons />
                    <button
                        onClick={handleDownload}
                        className="p-1.5 lg:p-2 hover:bg-zinc-100 dark:hover:bg-white/10 rounded-full transition-colors hidden lg:block"
                        {...named(t('downloadAudio'))}
                    >
                        <Download size={18} />
                    </button>
                    <button
                        onClick={() => setIsFullscreen(true)}
                        {...named(t('expandPlayer'))}
                        className="p-1.5 lg:p-2 hover:bg-zinc-100 dark:hover:bg-white/10 rounded-full transition-colors"
                    >
                        <Maximize2 size={16} />
                    </button>
                    <div className="relative hidden sm:block">
                        <button
                            onClick={() => setShowDropdown(!showDropdown)}
                            {...named(t('moreActions'))} aria-haspopup="menu" aria-expanded={showDropdown}
                            className="p-1.5 lg:p-2 hover:bg-zinc-100 dark:hover:bg-white/10 rounded-full transition-colors"
                        >
                            <MoreVertical size={18} />
                        </button>
                        <SongDropdownMenu
                            song={currentSong}
                            isOpen={showDropdown}
                            onClose={() => setShowDropdown(false)}
                            liked={isLiked}
                            rating={rating}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
};
