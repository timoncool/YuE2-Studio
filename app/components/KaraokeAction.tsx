import React, { useEffect, useState } from 'react';
import { Loader2, Mic2 } from 'lucide-react';
import { ErrorNote } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { SecondaryButton } from './kit/Buttons';
import Combobox from './kit/Combobox';
import { WorkProgress } from './WorkProgress';
import { failureStrings } from '../i18n/failures';
import { karaokeStatusChanged, useKaraokeStatus } from '../services/studioQueries';
import { hasSungLines, knownKaraokeReason, recogniseLyricsFrom, refusalReason } from '../services/karaoke';
import { toolResultStrings } from '../i18n/toolResult';
import { toolsPageStrings } from '../i18n/toolsPage';
import { formatSize } from '../services/fileSize';
import { useI18n } from '../context/I18nContext';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { readOk } from '../services/toolStatus';
import type { NativeLibrarySong, Song } from '../types';

type Step = 'turn-on' | 'download' | 'words' | 'make';
type ActionFailure = { songId: string } & (
    | { kind: 'recogniser'; provider: string; model: string | null }
    | { kind: 'other'; text: string; detail: string }
);

const vocalLanguages = [
    'ru', 'en', 'uk', 'be', 'kk', 'zh', 'ja', 'ko', 'pt', 'es', 'de', 'fr', 'it', 'pl', 'cs', 'nl', 'sv', 'fi', 'no',
    'da', 'tr', 'el', 'he', 'ar', 'fa', 'hi', 'id', 'vi', 'th', 'hu', 'ro', 'bg', 'sr', 'hr', 'lt', 'lv', 'et',
];

const lyricsConflictText = {
    de: 'Der erkannte Text wurde nicht übernommen, weil der Song bereits einen Text hat.',
    sl: 'Razpoznano besedilo ni bilo prevzeto, ker pesem že ima besedilo.',
    en: 'The recognised words were not applied because the song already has lyrics.',
    ru: 'Распознанные слова не применены: у песни уже есть текст.',
    zh: '这首歌已有歌词，因此未应用识别出的歌词。',
    ja: 'この曲にはすでに歌詞があるため、認識した歌詞は反映されませんでした。',
    ko: '이 곡에 이미 가사가 있어 인식한 가사를 적용하지 않았습니다.',
    pt: 'A letra reconhecida não foi aplicada porque a música já tem letra.',
    hu: 'A felismert szöveg nem került mentésre, mert a dalnak már van dalszövege.',
};

const send = async (url: string, method: 'POST' | 'PUT', body: object): Promise<Record<string, unknown>> => {
    const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) throw new Error(refusalReason(payload) ?? String(response.status));
    return payload ?? {};
};

export const KaraokeAction: React.FC<{
    song: Song;
    onDone?: (lrc: string) => void;
    /** The song with the words the recogniser heard in it, once they are stored. */
    onSongChange?: (song: Song) => void;
}> = ({ song, onDone, onSongChange }) => {
    const { t, language } = useI18n();
    const { data: status, refetch } = useKaraokeStatus();
    const [step, setStep] = useState<Step | null>(null);
    const [starting, setStarting] = useState(false);
    const [failure, setFailure] = useState<ActionFailure | null>(null);
    const [trainingBusySongId, setTrainingBusySongId] = useState<string | null>(null);
    const [nothingHeardSongId, setNothingHeardSongId] = useState<string | null>(null);
    const [languageChoices, setLanguageChoices] = useState(() => new Map<string, string>());
    const [lyricsConflictSongId, setLyricsConflictSongId] = useState<string | null>(null);
    const [updatedLyrics, setUpdatedLyrics] = useState<{ songId: string; previous: string; lyrics: string; fromMix: boolean } | null>(null);

    const download = status?.active_download ?? null;
    const downloading = Boolean(download && !download.done && !download.error);
    const downloadFailure = download?.error && download.error !== 'cancelled' ? download.error : null;
    useEffect(() => {
        if (!downloading && !starting) return;
        const timer = window.setInterval(karaokeStatusChanged, 1000);
        return () => window.clearInterval(timer);
    }, [downloading, starting]);
    useEffect(() => {
        if (starting && (downloading || download?.error || status?.ready)) setStarting(false);
    }, [starting, downloading, download?.error, status?.ready]);

    if (!status) return null;

    const songLyrics = song.lyrics ?? '';
    const update = updatedLyrics?.songId === song.id ? updatedLyrics : null;
    const lyrics = update?.previous === songLyrics ? update.lyrics : songLyrics;
    const provider = status.provider ?? 'none';
    const model = status.openrouter_model ?? null;

    const attempt = async (next: Step, work: () => Promise<void>) => {
        setStep(next);
        setFailure(null);
        setTrainingBusySongId(null);
        setNothingHeardSongId(null);
        setLyricsConflictSongId(null);
        try {
            await work();
        } catch (reason) {
            const message = reason instanceof Error ? reason.message : String(reason);
            if (message === 'card_busy_training') setTrainingBusySongId(song.id);
            else if (next === 'words' && message === 'karaoke.no-words') setNothingHeardSongId(song.id);
            else if ((next === 'words' || next === 'make') && message === 'karaoke.no-recogniser') {
                setFailure({ kind: 'recogniser', songId: song.id, provider, model });
                void refetch();
            } else {
                setFailure({ kind: 'other', songId: song.id, text: knownKaraokeReason(t, message, song.title) ?? failureStrings[language].karaoke, detail: message });
            }
        } finally {
            setStep(null);
        }
    };

    const local = provider === 'parakeet' || provider === 'whisper';
    const openSettings = (
        <SecondaryButton className="w-full"
            onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models:karaoke' }))}>
            {t('karaokeOpenSettings')}
        </SecondaryButton>
    );
    const chooseRecogniser = (
        <div className="space-y-1">
            <Notice tone="info" variant="plain" text={t('karaokeNoRecogniser')} />
            {openSettings}
        </div>
    );
    const currentFailure = failure?.songId === song.id ? failure : null;
    const note = currentFailure?.kind === 'other' &&
        <ErrorNote compact text={currentFailure.text} detail={currentFailure.detail} onClose={() => setFailure(null)} />;
    const actionNote = currentFailure?.kind === 'recogniser' && currentFailure.provider === provider && currentFailure.model === model
        ? chooseRecogniser
        : note;
    const trainingBusy = trainingBusySongId === song.id;
    const lyricsConflict = lyricsConflictSongId === song.id && <Notice tone="info" variant="plain" text={lyricsConflictText[language]} />;

    if (status.enabled === false) {
        return (
            <div className="space-y-1">
                <SecondaryButton className="w-full" disabled={step !== null}
                    onClick={() => void attempt('turn-on', async () => { await send('/v1/karaoke/status', 'PUT', { enabled: true }); karaokeStatusChanged(); })}>
                    {step === 'turn-on' ? <Loader2 size={14} className="animate-spin" /> : <Mic2 size={14} />}
                    {t('karaokeTurnOn')}
                </SecondaryButton>
                {note}
            </div>
        );
    }

    if (provider === 'none') return chooseRecogniser;
    if (provider === 'open_router' && status.ready !== true) return openSettings;

    if (local && status.ready !== true) {
        const install = () => attempt('download', async () => {
            setStarting(true);
            try {
                await send('/v1/karaoke/install', 'POST', { asset_id: provider });
            } catch (reason) {
                setStarting(false);
                throw reason;
            }
            karaokeStatusChanged();
        });
        if (downloading || starting) {
            const percent = download && download.total_bytes > 0 ? Math.min(100, Math.round(download.downloaded_bytes / download.total_bytes * 100)) : null;
            return (
                <div className="space-y-1">
                    <WorkProgress label={t('karaokeFetching')} percent={percent} />
                    <SecondaryButton disabled={!downloading}
                        onClick={() => void attempt('download', async () => { await send('/v1/karaoke/cancel', 'POST', {}); karaokeStatusChanged(); })}>
                        {t('cancel')}
                    </SecondaryButton>
                    {note}
                </div>
            );
        }
        const bytes = status.set?.bytes;
        return (
            <div className="space-y-1">
                {downloadFailure && (
                    <ErrorNote compact text={failureStrings[language].karaoke} detail={downloadFailure}
                        action={{ label: t('karaokeRetry'), run: () => void install() }} />
                )}
                {!downloadFailure && (
                    <SecondaryButton className="w-full" disabled={step !== null} onClick={() => void install()}>
                        <Mic2 size={14} />
                        {bytes ? `${t('karaokeDownload')} · ${formatSize(bytes, language)}` : t('karaokeDownload')}
                    </SecondaryButton>
                )}
                {note}
            </div>
        );
    }

    if (!song.audioUrl) return null;

    if (!lyrics.trim()) {
        const strings = toolsPageStrings[language];
        const names = new Intl.DisplayNames([language], { type: 'language' });
        const { vocal_language, recipe, parameters } = song.generationParams ?? {};
        let hint = vocal_language;
        if (hint === undefined && recipe && typeof recipe === 'object' && !Array.isArray(recipe)
            && 'family' in recipe && recipe.family === 'ace_music'
            && parameters && typeof parameters === 'object' && !Array.isArray(parameters) && 'language' in parameters) {
            hint = parameters.language;
        }
        const code = typeof hint === 'string' ? hint.trim().toLowerCase() : '';
        const vocalLanguage = languageChoices.get(song.id) ?? (vocalLanguages.includes(code) ? code : '');
        const recognise = () => attempt('words', async () => {
            const { text: words, source } = await recogniseLyricsFrom({ songId: song.id }, vocalLanguage || undefined);
            if (!words.trim()) {
                setNothingHeardSongId(song.id);
                return;
            }
            const songUrl = `/v1/library/songs/${encodeURIComponent(song.id)}`;
            try {
                await send(`${songUrl}/lyrics`, 'PUT', { lyrics: words, expected_lyrics: lyrics });
            } catch (reason) {
                if (!(reason instanceof Error) || reason.message !== 'song_lyrics_changed') throw reason;
                setLyricsConflictSongId(song.id);
                window.dispatchEvent(new CustomEvent('yue:library-changed'));
                const current = await readOk<NativeLibrarySong>(await fetch(songUrl, { cache: 'no-store' }));
                if (current?.id !== song.id || typeof current.lyrics !== 'string') throw new Error('Invalid song response');
                setUpdatedLyrics({ songId: song.id, previous: songLyrics, lyrics: current.lyrics, fromMix: false });
                onSongChange?.(mapNativeLibrarySong(current));
                return;
            }
            setUpdatedLyrics({ songId: song.id, previous: songLyrics, lyrics: words, fromMix: source === 'mix' });
            onSongChange?.({ ...song, lyrics: words });
            window.dispatchEvent(new CustomEvent('yue:library-changed'));
        });
        return (
            <div className="space-y-1">
                {nothingHeardSongId === song.id
                    ? <Notice tone="info" variant="plain" text={t('karaokeNoWordsHeard')} />
                    : (
                        <>
                            <div className="min-w-0 space-y-1">
                                <div className="text-[12px] text-[var(--color-muted)]">{strings.language}</div>
                                <Combobox key={`${song.id}:${step !== null}`} label={strings.language} value={vocalLanguage} disabled={step !== null}
                                    options={[
                                        { value: '', label: strings.autoLanguage },
                                        ...vocalLanguages.map(value => ({ value, label: names.of(value) ?? value })),
                                    ]}
                                    onChange={value => setLanguageChoices(previous => new Map(previous).set(song.id, value))} />
                            </div>
                            <SecondaryButton className="w-full" disabled={step !== null} onClick={() => void recognise()}>
                                {step === 'words' ? <Loader2 size={14} className="animate-spin" /> : <Mic2 size={14} />}
                                {step === 'words' ? t('karaokeRecognisingWords') : t('karaokeRecogniseWords')}
                            </SecondaryButton>
                        </>
                    )}
                {trainingBusy && <Notice tone="info" text={t('karaokeBusyTraining')} />}
                {lyricsConflict}
                {actionNote}
            </div>
        );
    }

    if (!hasSungLines(lyrics)) {
        return (
            <>
                <Notice tone="info" variant="plain" text={t('karaokeNoSungWords')} />
                {lyricsConflict}
            </>
        );
    }

    const make = () => attempt('make', async () => {
        const body = await send(`/v1/library/songs/${encodeURIComponent(song.id)}/karaoke`, 'POST', {});
        onDone?.(body.lrc as string);
    });
    return (
        <div className="space-y-1">
            <SecondaryButton className="w-full" disabled={step !== null} onClick={() => void make()}>
                {step === 'make' ? <Loader2 size={14} className="animate-spin" /> : <Mic2 size={14} />}
                {step === 'make' ? t('karaokeMaking') : song.lrcContent ? t('karaokeReady') : t('karaokeMake')}
            </SecondaryButton>
            {update?.fromMix && update.lyrics === lyrics && <Notice tone="info" variant="plain" text={toolResultStrings[language].heardFromMix} />}
            {trainingBusy && <Notice tone="info" text={t('karaokeBusyTraining')} />}
            {lyricsConflict}
            {actionNote}
        </div>
    );
};
