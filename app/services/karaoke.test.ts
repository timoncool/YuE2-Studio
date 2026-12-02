import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { karaokeReason, knownKaraokeReason, recogniseLyrics, saveSongLyrics } from './karaoke';

describe('karaokeReason', () => {
  const t = (key: string) => (key === 'songInTheBin' ? 'IN BIN: {title}' : key);

  it('puts the refusal of a song in the bin in the window language, with its title', () => {
    // the sentence the service writes (trashed_song_message), so the two cannot drift apart
    const source = readFileSync(resolve(__dirname, '../../crates/music-server/src/lib.rs'), 'utf8');
    const sentence = /format!\("\\"\{\}\\"( is in the library's bin; restore it in Library - Bin[^"]*)"/.exec(source)?.[1];
    expect(sentence).toBeTruthy();
    expect(karaokeReason(t, `"Song, "quoted""${sentence}`)).toBe('IN BIN: Song, "quoted"');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function answering(status: number, body: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const sent = (fetch: ReturnType<typeof answering>) => JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);

describe('recogniseLyrics', () => {
  it('names a library song by its id', async () => {
    const fetch = answering(200, { text: 'hello there.\nagain now' });
    expect(await recogniseLyrics({ songId: 'song-1' }, 'en')).toBe('hello there.\nagain now');
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/v1/lyrics/recognise');
    expect(sent(fetch)).toEqual({ song_id: 'song-1', language: 'en' });
  });

  it('sends a file with its format and name', async () => {
    const fetch = answering(200, { text: 'la la' });
    const file = new File([new Uint8Array([1, 2, 3])], 'demo take.wav', { type: 'audio/wav' });
    expect(await recogniseLyrics({ file })).toBe('la la');
    const body = sent(fetch);
    expect(body.audio_base64).toBe('AQID');
    expect(body.audio_format).toBe('wav');
    expect(body.audio_name).toBe('demo take.wav');
    expect(body.song_id).toBeUndefined();
  });

  it('passes the server reason on', async () => {
    answering(409, { error: 'karaoke.model-missing' });
    await expect(recogniseLyrics({ songId: 'song-1' })).rejects.toThrow('karaoke.model-missing');
  });

  it('reads the code of a refusal before its words', async () => {
    answering(404, { code: 'song_not_found', error: 'no such song' });
    await expect(recogniseLyrics({ songId: 'song-1' })).rejects.toThrow(/^song_not_found$/);
  });
});

describe('knownKaraokeReason', () => {
  const t = (key: string) => (key === 'songInTheBin' ? 'IN BIN: {title}' : key);

  it.each([
    ['song_not_found', 'karaokeSongNotFound'],
    ['song_no_audio', 'karaokeSongNoAudio'],
    ['lrc_save_failed', 'karaokeSaveFailed'],
    ['card_busy_training', 'karaokeBusyTraining'],
    ['karaoke.off', 'karaokeOff'],
    ['karaoke.downloading 37%', 'karaokeDownloading 37%'],
  ])('has words for %s', (code, words) => {
    expect(knownKaraokeReason(t, code)).toBe(words);
  });

  it('puts a trashed song in words with the title it was given', () => {
    expect(knownKaraokeReason(t, 'song_trashed', 'Harbour')).toBe('IN BIN: Harbour');
  });

  it('knows nothing of a code or a sentence that is not its own', () => {
    expect(knownKaraokeReason(t, 'something_new')).toBeUndefined();
    expect(knownKaraokeReason(t, 'raw english of the server')).toBeUndefined();
    expect(knownKaraokeReason(t, undefined)).toBeUndefined();
  });
});

describe('saveSongLyrics', () => {
  it('writes the stored song back with the new words, through the route that stores a song', async () => {
    const stored = { id: 's/1', title: 'Harbour', engine_id: 'yue2', lyrics: '' };
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === 'PUT' ? { ...stored, lyrics: 'La' } : stored));
    vi.stubGlobal('fetch', fetch);
    await saveSongLyrics('s/1', 'La');
    expect(fetch.mock.calls[0][0]).toBe('/v1/library/songs/s%2F1');
    const [url, init] = fetch.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe('/v1/library/songs/s%2F1');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ ...stored, lyrics: 'La' });
  });

  it('says why the words were not stored', async () => {
    answering(400, { error: 'Song not found' });
    await expect(saveSongLyrics('s1', 'La')).rejects.toThrow('Song not found');
  });
});
