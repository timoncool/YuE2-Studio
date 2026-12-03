/**
 * What the studio can and cannot time, and how it says so.
 *
 * The server names a cause rather than a sentence - "karaoke.instrumental" -
 * so the interface can put it in the language the user is reading.
 */

import { audioFormatFor, base64For } from './nativeOpenRouter';

/** Whether anything is actually sung: an instrumental carries only its markers. */
export const hasSungLines = (lyrics?: string | null): boolean =>
    (lyrics ?? '')
        .split('\n')
        .map(line => line.trim())
        .some(line => line.length > 0 && !(line.startsWith('[') && line.endsWith(']')));

const REASONS: Record<string, string> = {
    'karaoke.off': 'karaokeOff',
    'karaoke.no-recogniser': 'karaokeNoRecogniser',
    'karaoke.instrumental': 'karaokeInstrumental',
    'karaoke.no-match': 'karaokeNoMatch',
    'karaoke.no-words': 'karaokeNoWords',
    'karaoke.no-timings': 'karaokeNoTimings',
    'karaoke.downloading': 'karaokeDownloading',
    'karaoke.model-missing': 'karaokeModelMissing',
    'karaoke.no-lines': 'karaokeNoLines',
    song_not_found: 'karaokeSongNotFound',
    song_no_audio: 'karaokeSongNoAudio',
    lrc_save_failed: 'karaokeSaveFailed',
    card_busy_training: 'karaokeBusyTraining',
};

/** A refusal's cause: the stable `code` when the server gave one, else its `error` (the older codes are both). */
export const refusalReason = (body: { code?: unknown; error?: unknown } | null): string | undefined =>
    typeof body?.code === 'string' ? body.code : typeof body?.error === 'string' ? body.error : undefined;

/** A server refusal that names a cause the window knows, in words; undefined for anything else. */
export const knownKaraokeReason = (t: (key: string) => string, reason: string | undefined, title?: string): string | undefined => {
    if (!reason) return undefined;
    if (reason.trim() === 'song_trashed') return t('songInTheBin').replace('{title}', title ?? '');
    const text = karaokeReason(t, reason);
    return text !== reason ? text : undefined;
};

/** The lyrics of a library song, written through the route that stores the words alone: the rest of the song is never read back and written over. */
export async function saveSongLyrics(songId: string, lyrics: string): Promise<void> {
    const written = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/lyrics`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lyrics }),
    });
    if (!written.ok) {
        const body = await written.json().catch(() => null) as { code?: unknown; error?: unknown } | null;
        throw new Error(refusalReason(body) ?? `the lyrics could not be saved (${written.status})`);
    }
}

/** What the words were heard from: the isolated vocals, the full mix of a song without a vocal stem, or a recording sent to the studio. */
export type LyricsHeardFrom = 'vocals' | 'mix' | 'recording';

const HEARD_FROM: readonly string[] = ['vocals', 'mix', 'recording'];

/** The lyrics a library song or an audio file sings, heard by the recogniser chosen for karaoke, with what they were heard from. */
export async function recogniseLyricsFrom(source: { songId: string } | { file: File }, language?: string): Promise<{ text: string; source: LyricsHeardFrom }> {
    const body = 'songId' in source
        ? { song_id: source.songId, language: language || undefined }
        : { audio_base64: await base64For(source.file), audio_format: audioFormatFor(source.file), audio_name: source.file.name, language: language || undefined };
    const response = await fetch('/v1/lyrics/recognise', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null) as { text?: unknown; source?: unknown; code?: unknown; error?: unknown } | null;
    if (!response.ok) throw new Error(refusalReason(payload) ?? `the lyrics could not be recognised (${response.status})`);
    if (typeof payload?.text !== 'string') throw new Error('the recogniser returned no lyrics');
    if (typeof payload.source !== 'string' || !HEARD_FROM.includes(payload.source)) throw new Error('the recogniser did not say what the lyrics were heard from');
    return { text: payload.text, source: payload.source as LyricsHeardFrom };
}

/** The lyrics a library song or an audio file sings, heard by the recogniser chosen for karaoke. */
export async function recogniseLyrics(source: { songId: string } | { file: File }, language?: string): Promise<string> {
    return (await recogniseLyricsFrom(source, language)).text;
}

/** The server's refusal of a song in the library's bin (`trashed_song_message`), with the song's title. */
const IN_THE_BIN = /^"(.*)" is in the library's bin; restore it in Library - Bin/;

/** The reason in words, or whatever the server said if it is not one of ours. */
export const karaokeReason = (t: (key: string) => string, reason?: string | null): string | undefined => {
    if (!reason) return undefined;
    const binned = IN_THE_BIN.exec(reason.trim());
    if (binned) return t('songInTheBin').replace('{title}', binned[1]);
    // A reason can carry a number - "karaoke.downloading 37%" - so the strip
    // shows progress instead of a word that never moves.
    const [code, ...rest] = reason.trim().split(' ');
    const key = REASONS[code];
    if (!key) return reason;
    return rest.length > 0 ? `${t(key)} ${rest.join(' ')}` : t(key);
};
