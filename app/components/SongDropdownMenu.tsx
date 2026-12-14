import React, { useCallback, useEffect, useState } from 'react';
import { ErrorNote } from './kit/ErrorNote';
import { Menu, MenuItem } from './kit/Menu';
import { failureStrings } from '../i18n/failures';
import { useKaraokeStatus } from '../services/studioQueries';
import { hasSungLines, karaokeReason } from '../services/karaoke';
import { Song } from '../types';
import { useI18n } from '../context/I18nContext';
import { studioAdditions } from '../i18n/studioAdditions';
import { openAudioEditor } from '../services/audioEditor';
import { downloadSongAudio } from '../services/songDownload';
import { useLastRvcVoice, useRvcVoiceName, RVC_QUICK_EVENT } from '../services/rvcQuick';
import { rvcQuickStrings } from '../i18n/rvcQuick';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { openMidi, openStems } from '../services/openStems';
import { useAuth } from '../context/AuthContext';
import { ownsSong, useSongActions } from '../context/SongActionsContext';
import { stemOf } from '../services/songStems';
import { queueDjLoad, setDjModeOn, type DjLoad } from '../services/djMode';
import type { CompareRequest } from './CompareDialog';
import {
    Check,
    Clapperboard,
    HeartOff,
    Edit3,
    Layers,
    Repeat,
    ListPlus,
    ListMinus,
    ListStart,
    ListEnd,
    Download,
    Trash2,
    Loader2,
    Mic2,
    Scissors,
    FileMusic,
    Wand2,
    Piano,
    FileOutput,
    AudioLines,
    Disc3,
} from 'lucide-react';
import { openExport } from './ExportDialog';
import { songMenuStrings, reuseSeedStrings } from '../i18n/songMenu';

/** The one menu of a song. Its actions come from the app through
 *  SongActionsContext, so every place that opens it offers the same items. */
interface SongDropdownMenuProps {
    song: Song;
    isOpen: boolean;
    onClose: () => void;
    playlistId?: string;
    /** Opened by a right click: the menu stands at the pointer, kept inside the window. */
    at?: { x: number; y: number };
    onRemoveFromCollection?: () => void;
    removeFromCollectionLabel?: string;
    /** The reaction to show when the song object is not the latest one. */
    liked?: boolean;
    rating?: number;
    /** Told when the menu is open, so a list can hold still while a level is chosen from it. */
    onOpenChange?: (open: boolean) => void;
}

const RATING_LEVELS = [1, 2, 3, 4, 5];

const MenuDivider: React.FC = () => (
    <div role="separator" className="h-px bg-white/10 my-1 mx-2" />
);

const MenuHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <p className="px-3 pb-0.5 pt-1 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{children}</p>
);

/// Karaoke timings for one track, made on demand. The menu asks the service
/// whether karaoke is configured at all; with it off nothing is shown.
function useKaraoke(song: Song, onSongUpdate?: (song: Song) => void) {
    const ready = useKaraokeStatus().data?.ready === true;
    const [busy, setBusy] = useState(false);

    // A refusal used to be thrown out of an unawaited promise and land
    // nowhere: the menu item stopped spinning and nothing else happened, which
    // reads exactly like a button that does not work.
    const [failed, setFailed] = useState<string | null>(null);
    const make = async () => {
        setBusy(true);
        setFailed(null);
        try {
            const response = await fetch(`/v1/library/songs/${encodeURIComponent(song.id)}/karaoke`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({}),
            });
            const body = await response.json().catch(() => null);
            if (!response.ok) {
                setFailed(body?.error || `${response.status}`);
                return;
            }
            onSongUpdate?.({ ...song, lrcContent: body.lrc as string });
        } catch (error) {
            setFailed(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    return { ready, busy, make, failed };
}

export const SongDropdownMenu: React.FC<SongDropdownMenuProps> = ({
    song,
    isOpen,
    onClose,
    playlistId,
    at,
    onRemoveFromCollection,
    removeFromCollectionLabel,
    liked = song.liked,
    rating = song.rating,
    onOpenChange,
}) => {
    const { t, language } = useI18n();
    const menuText = songMenuStrings[language];
    const rvcVoice = useLastRvcVoice();
    const rvcVoiceLabel = useRvcVoiceName(rvcVoice);
    const { user } = useAuth();
    const actions = useSongActions();
    const isOwner = ownsSong(user, song);
    // the menu stands in a portal; the element it was written in is what it is placed against
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const markAnchor = useCallback((node: HTMLElement | null) => {
        if (node) setAnchor(node.parentElement);
    }, []);
    const { ready: karaokeReady, busy: karaokeBusy, make: makeKaraoke, failed: karaokeFailed } = useKaraoke(song, actions.update);

    useEffect(() => {
        if (!isOpen) return;
        onOpenChange?.(true);
        return () => onOpenChange?.(false);
    }, [isOpen, onOpenChange]);

    const marker = <span ref={markAnchor} hidden />;
    if (!isOpen) return marker;

    const handleAction = (action?: () => void) => {
        if (action) {
            action();
        }
        onClose();
    };

    const unavailable = song.audioUrl ? undefined : t('compareSongGenerating');
    const loadDj = (deck: DjLoad['deck']) => handleAction(() => {
        queueDjLoad(song.id, deck);
        setDjModeOn(true);
    });

    const handleEditAudio = () => {
        if (!song.audioUrl) return;
        const audioUrl = song.audioUrl.startsWith('http')
            ? song.audioUrl
            : `${window.location.origin}${song.audioUrl}`;
        // AudioMass is a fully client-side editor shipped as static assets, so
        // it runs without any backend service - in a window of the studio.
        void openAudioEditor(audioUrl);
        onClose();
    };


    const handleDownload = async () => {
        try {
            await downloadSongAudio(song);
        } catch (error) {
            console.error('Download failed:', error);
        }
        onClose();
    };

    const level = liked ? RATING_LEVELS.find(value => value === rating) : undefined;

    return (
        <>
        {marker}
        <Menu anchor={at ? null : anchor} position={at} label={song.title} onClose={onClose}>
            {actions.rateSong && !song.isGenerating && (
                <>
                    <div role="group" aria-label={t('ratingGroup')}>
                        <MenuHeading>{t('ratingGroup')}</MenuHeading>
                        {RATING_LEVELS.map(value => (
                            <MenuItem
                                key={value}
                                role="menuitemradio"
                                aria-checked={value === level}
                                icon={value === level ? <Check size={14} /> : undefined}
                                onClick={() => handleAction(() => actions.rateSong?.(song.id, value === level ? null : value))}
                            >
                                {t('ratingLevel').replace('{n}', String(value))}
                            </MenuItem>
                        ))}
                        {liked && actions.unlikeSongs && (
                            <MenuItem
                                icon={<HeartOff size={14} />}
                                onClick={() => handleAction(() => actions.unlikeSongs?.([song.id]))}
                            >
                                {t('ratingRemoveLike')}
                            </MenuItem>
                        )}
                    </div>
                    <MenuDivider />
                </>
            )}
            <div role="group" aria-label={t('library')}>
                {actions.queue && (
                    <>
                        <MenuItem
                            icon={<ListStart size={14} />}
                            label={t('playNextMenu')}
                            onClick={() => handleAction(() => actions.queue?.([song], true))}
                            disabled={!song.audioUrl || song.isGenerating}
                        />
                        <MenuItem
                            icon={<ListEnd size={14} />}
                            label={t('addToQueueMenu')}
                            onClick={() => handleAction(() => actions.queue?.([song], false))}
                            disabled={!song.audioUrl || song.isGenerating}
                        />
                    </>
                )}
                <MenuItem
                    icon={<ListPlus size={14} />}
                    label={t('addToPlaylist')}
                    onClick={() => handleAction(() => actions.addToPlaylist?.(song))}
                />
                {actions.addToAlbum && <MenuItem
                    icon={<ListPlus size={14} />}
                    label={t('addToAlbum')}
                    onClick={() => handleAction(() => actions.addToAlbum?.(song))}
                />}
                <MenuItem
                    icon={<Download size={14} />}
                    label={t('download')}
                    onClick={handleDownload}
                />
            </div>

            <MenuDivider />
            <MenuItem
                icon={<AudioLines size={14} />}
                label={t('compareWith')}
                disabled={Boolean(unavailable)}
                hint={unavailable}
                onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent<CompareRequest>('yue:compare', {
                    detail: { a: song, playlistId },
                })))}
            />
            <MenuItem icon={<Disc3 size={14} />} label={t('compareDjDeckA')}
                disabled={Boolean(unavailable)} hint={unavailable} onClick={() => loadDj('A')} />
            <MenuItem icon={<Disc3 size={14} />} label={t('compareDjDeckB')}
                disabled={Boolean(unavailable)} hint={unavailable} onClick={() => loadDj('B')} />

            <MenuDivider />
            <div role="group" aria-label={t('exportMenu')}>
                <MenuItem
                    icon={<FileOutput size={14} />}
                    label={t('exportMenu')}
                    onClick={() => handleAction(() => openExport(song))}
                />
                {actions.exportVideo && (
                    <MenuItem
                        icon={<Clapperboard size={14} />}
                        label={t('videoExport')}
                        onClick={() => handleAction(() => actions.exportVideo?.(song))}
                        disabled={!song.audioUrl}
                    />
                )}
            </div>

            <MenuDivider />
            <div role="group" aria-label={menuText.sound}>
                <MenuHeading>{menuText.sound}</MenuHeading>
                {isOwner && (
                    <MenuItem
                        icon={<Edit3 size={14} />}
                        label={t('editAudio')}
                        onClick={handleEditAudio}
                    />
                )}
                {song.audioUrl && (
                    <MenuItem
                        icon={<Wand2 size={14} />}
                        label={t('processMenu')}
                        onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:process-song', { detail: song })))}
                    />
                )}
                <MenuItem
                    icon={<Scissors size={14} />}
                    label={t('stemsTitle')}
                    onClick={() => handleAction(() => openStems(song))}
                    disabled={!song.audioUrl || stemOf(song) !== null}
                    hint={stemOf(song) !== null ? t('stemOfStem') : undefined}
                />
                {song.audioUrl && (
                    <>
                        <MenuItem
                            icon={<Mic2 size={14} />}
                            label={rvcVoiceStrings[language].title}
                            onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:open-rvc', { detail: song.id })))}
                        />
                        {rvcVoice && rvcVoiceLabel && stemOf(song) === null && (
                            <MenuItem
                                icon={<Mic2 size={14} />}
                                label={rvcQuickStrings[language].quick.replace('{voice}', () => rvcVoiceLabel)}
                                onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent(RVC_QUICK_EVENT, {
                                    detail: { songId: song.id, voiceId: rvcVoice },
                                })))}
                            />
                        )}
                    </>
                )}
            </div>

            {(song.audioUrl || karaokeFailed) && (
                <>
                    <MenuDivider />
                    <div role="group" aria-label={menuText.notes}>
                        <MenuHeading>{menuText.notes}</MenuHeading>
                        {song.audioUrl && (
                            <>
                                <MenuItem
                                    icon={<Piano size={14} />}
                                    label={t('midiMenu')}
                                    onClick={() => handleAction(() => openMidi(song))}
                                />
                                <MenuItem
                                    icon={<FileMusic size={14} />}
                                    label={`${menuText.score}: ${t('transcribeMelody').toLowerCase()}`}
                                    onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:transcribe-song', { detail: { song, melodyOnly: true } })))}
                                />
                                <MenuItem
                                    icon={<FileMusic size={14} />}
                                    label={`${menuText.score}: ${t('transcribeFull').toLowerCase()}`}
                                    onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:transcribe-song', { detail: { song, melodyOnly: false } })))}
                                />
                                {karaokeReady && hasSungLines(song.lyrics) && (
                                    <MenuItem
                                        icon={karaokeBusy ? <Loader2 size={14} className="animate-spin" /> : <Mic2 size={14} />}
                                        label={karaokeBusy ? t('karaokeMaking') : song.lrcContent ? t('karaokeReady') : t('karaokeMake')}
                                        onClick={() => void makeKaraoke()}
                                        disabled={karaokeBusy}
                                    />
                                )}
                            </>
                        )}
                        {karaokeFailed && (
                            <div className="px-3 py-1.5"><ErrorNote compact text={karaokeReason(t, karaokeFailed) ?? failureStrings[language].karaoke} detail={karaokeFailed} /></div>
                        )}
                    </div>
                </>
            )}

            {song.audioUrl && !song.isGenerating && stemOf(song) === null && <MenuItem
                icon={<Repeat size={14} />}
                label={studioAdditions[language].cover}
                onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:cross-model-cover', { detail: { song } })))}
            />}
            {(actions.reusePrompt || (actions.replay && song.nativeReplayAvailable)) && (
                <>
                    <MenuDivider />
                    <div role="group" aria-label={menuText.again}>
                        <MenuHeading>{menuText.again}</MenuHeading>
                        {actions.reusePrompt && (
                            <>
                                <MenuItem
                                    icon={<Repeat size={14} />}
                                    label={reuseSeedStrings[language].same}
                                    onClick={() => handleAction(() => actions.reusePrompt?.(song, 'same'))}
                                />
                                <MenuItem
                                    icon={<Repeat size={14} />}
                                    label={reuseSeedStrings[language].random}
                                    onClick={() => handleAction(() => actions.reusePrompt?.(song, 'random'))}
                                />
                            </>
                        )}
                        {actions.reusePrompt && typeof (song.generationParams as Record<string, unknown> | undefined)?.abc === 'string' && (
                            <MenuItem
                                icon={<Repeat size={14} />}
                                label={t('resingNewLyrics' as never)}
                                onClick={() => handleAction(() => window.dispatchEvent(new CustomEvent('yue:resing', { detail: { song } })))}
                            />
                        )}
                        {actions.replay && song.nativeReplayAvailable && (
                            <MenuItem
                                icon={<Repeat size={14} />}
                                label={t('replayTitle')}
                                onClick={() => handleAction(() => actions.replay?.(song))}
                            />
                        )}
                    </div>
                </>
            )}

            {onRemoveFromCollection && (
                <>
                    <MenuDivider />
                    <MenuItem
                        icon={<ListMinus size={14} />}
                        label={removeFromCollectionLabel || t('removeFromPlaylist')}
                        onClick={() => handleAction(onRemoveFromCollection)}
                    />
                </>
            )}

            {/* Owner-only Actions */}
            {isOwner && (
                <>
                    <MenuDivider />
                    <div role="group" aria-label={t('deleteSong')}>
                        <MenuItem
                            icon={<Trash2 size={14} />}
                            label={t('deleteSong')}
                            onClick={() => handleAction(() => actions.remove?.(song))}
                            danger
                        />
                    </div>
                </>
            )}
        </Menu>
        </>
    );
};
