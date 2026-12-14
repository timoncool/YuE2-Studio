import { mapNativeLibrarySong } from './nativeLibrary';
import { libraryChanged } from './studioQueries';
import { saveFile } from './saveFile';
import type { Language } from '../i18n/translations';
import type { NativeLibrarySong, Song } from '../types';

/**
 * The MIDI editor is signal (github.com/ryohey/signal; the studio build of our
 * fork sits in public/midi-editor) opened in a frame. It holds one song at a
 * time: the studio hands it a track's MIDI or a new song, and asks for the
 * song back as a MIDI file, or as WAV played through its SoundFont when the
 * song becomes a library track of its own.
 */

export const MIDI_EDITOR_PAGE = `${import.meta.env.BASE_URL}midi-editor/studio.html`;

const SIGNAL_SETTINGS_KEY = 'SettingStore';
const SIGNAL_LANGUAGES = new Set(['en', 'fr', 'ja', 'ko', 'ru', 'sk', 'zh-Hans', 'zh-Hant']);

export type EditorEvent = { type: 'ready' } | { type: 'dirty'; dirty: boolean; name: string };

type Reply =
  | { type: 'midi'; id: number; data: ArrayBuffer; name: string }
  | { type: 'wav'; id: number; data: ArrayBuffer };

export class MidiEditorLink {
  private nextId = 1;
  private waiting = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void }>();

  constructor(private readonly frame: HTMLIFrameElement, private readonly onEvent: (event: EditorEvent) => void) {}

  /** Starts hearing the editor; the returned function stops it. */
  listen(): () => void {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!event.source || event.source !== this.frame.contentWindow || event.origin !== window.location.origin || data?.signal !== true) return;
      if (data.type === 'ready' || data.type === 'dirty') {
        this.onEvent(data as EditorEvent);
        return;
      }
      // the editor's own WAV, MP3 and MIDI exports: a download link inside the frame goes nowhere
      if (data.type === 'save' && data.data instanceof ArrayBuffer && typeof data.name === 'string') {
        void saveFile(data.name, { blob: new Blob([data.data]) });
        return;
      }
      const waiting = this.waiting.get(data.id);
      if (!waiting) return;
      this.waiting.delete(data.id);
      if (data.type === 'failed' && typeof data.error === 'string') {
        waiting.reject(new Error(data.error));
      } else if (data.data instanceof ArrayBuffer && (data.type === 'wav' || (data.type === 'midi' && typeof data.name === 'string'))) {
        waiting.resolve(data as Reply);
      } else {
        waiting.reject(new Error('Invalid reply from the MIDI editor'));
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea === window.localStorage && (event.key === SIGNAL_SETTINGS_KEY || event.key === null)) {
        this.syncDocumentLanguage();
      }
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      for (const waiting of this.waiting.values()) waiting.reject(new Error('the MIDI editor was closed'));
      this.waiting.clear();
    };
  }

  private send(message: object, transfer: Transferable[] = []): void {
    const target = this.frame.contentWindow;
    if (!target) throw new Error('the MIDI editor is not open');
    target.postMessage({ studio: true, ...message }, window.location.origin, transfer);
  }

  private ask(type: 'midi' | 'wav'): Promise<Reply> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      try {
        this.send({ type, id });
      } catch (error) {
        this.waiting.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  open(data: ArrayBuffer, name: string): void {
    this.send({ type: 'open', data, name }, [data]);
  }

  newSong(name: string): void {
    this.send({ type: 'new', name });
  }

  saved(): void {
    this.send({ type: 'saved' });
  }

  look(language: Language, theme: 'dark' | 'light'): void {
    if (language === 'pt') {
      this.setTheme(theme);
      this.syncDocumentLanguage();
      return;
    }
    this.send({ type: 'look', language, theme });
    this.syncDocumentLanguage(language);
  }

  setTheme(theme: 'dark' | 'light'): void {
    this.send({ type: 'look', theme });
  }

  private syncDocumentLanguage(requestedLanguage?: Exclude<Language, 'pt'>): void {
    const root = this.frame.contentDocument?.documentElement;
    if (!root) return;

    let editorLanguage: unknown = requestedLanguage;
    if (editorLanguage === undefined) {
      const settings = window.localStorage.getItem(SIGNAL_SETTINGS_KEY);
      if (settings !== null) {
        try {
          editorLanguage = JSON.parse(settings)?.language;
        } catch (error) {
          console.warn('Invalid Signal settings:', error);
        }
      }
      if (editorLanguage == null) editorLanguage = new URL(this.frame.src, window.location.href).searchParams.get('lang');
    }
    if (editorLanguage === 'zh') editorLanguage = 'zh-Hans';
    root.lang = typeof editorLanguage === 'string' && SIGNAL_LANGUAGES.has(editorLanguage) ? editorLanguage : 'en';
  }

  async midi(): Promise<{ data: ArrayBuffer; name: string }> {
    const reply = await this.ask('midi');
    if (reply.type !== 'midi') throw new Error('the MIDI editor answered with something else');
    return { data: reply.data, name: reply.name };
  }

  async wav(): Promise<ArrayBuffer> {
    const reply = await this.ask('wav');
    if (reply.type !== 'wav') throw new Error('the MIDI editor answered with something else');
    return reply.data;
  }
}

async function answer<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
  return body as T;
}

export function base64Of(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let raw = '';
  for (let index = 0; index < bytes.length; index += 0x8000) raw += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(raw);
}

/** The MIDI of a track changed after it was read: the write was refused and nothing was overwritten. */
export class StaleTrackMidi extends Error {
  readonly code = 'stale_revision';
  constructor() {
    super("The track's MIDI changed after it was opened.");
    this.name = 'StaleTrackMidi';
  }
}

/** A library track's MIDI file with the revision (a strong ETag) of that very snapshot. */
export async function trackMidiSnapshot(songId: string): Promise<{ data: ArrayBuffer; revision: string }> {
  const response = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/midi/file`);
  if (!response.ok) await answer(response);
  const revision = response.headers.get('ETag');
  if (!revision) throw new Error("The studio sent this track's MIDI without a revision.");
  return { data: await response.arrayBuffer(), revision };
}

/** A library track's MIDI file. */
export async function trackMidi(songId: string): Promise<ArrayBuffer> {
  return (await trackMidiSnapshot(songId)).data;
}

/** A library track's MIDI file as base64, the way the score import reads it. */
export async function trackMidiBase64(songId: string): Promise<string> {
  return base64Of(await trackMidi(songId));
}

/** What a write of a track's MIDI must find on disk: the snapshot it read, or no MIDI at all. */
export type TrackMidiCondition = { ifMatch: string } | { ifNoneMatch: true };

/** The edited MIDI kept as the track's MIDI, in place of the one it had; the revision of what was written. */
export async function keepTrackMidi(songId: string, data: ArrayBuffer, condition: TrackMidiCondition): Promise<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if ('ifMatch' in condition) headers['If-Match'] = condition.ifMatch;
  else headers['If-None-Match'] = '*';
  const response = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/midi`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ data: base64Of(data) }),
  });
  if (response.status === 412) throw new StaleTrackMidi();
  await answer(response);
  const revision = response.headers.get('ETag');
  if (!revision) throw new Error("The studio saved this track's MIDI without sending its revision.");
  return revision;
}

/** A new library track: the song's audio as the editor rendered it, with its MIDI kept beside it. */
export async function addMidiTrack(title: string, wav: ArrayBuffer, midi: ArrayBuffer): Promise<Song> {
  const name = title.trim() || 'MIDI';
  const form = new FormData();
  form.append('audio', new Blob([wav], { type: 'audio/wav' }), `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'MIDI'}.wav`);
  form.append('title', name);
  const song = await answer<NativeLibrarySong>(await fetch('/v1/library/import', { method: 'POST', body: form }));
  await keepTrackMidi(song.id, midi, { ifNoneMatch: true });
  libraryChanged();
  return mapNativeLibrarySong(song);
}

export type ScoreMidiEdit = { ok: true; abc: string; lyrics: string | null; unusedTracks: string[] };

export type ScoreMidiError = { ok: false } & (
  | { code: 'chord_unreadable'; bar: number; beat: number; notes: string[] }
  | { code: 'chords_overlap'; bar: number; beat: number }
  | { code: 'sections_overlap'; bar: number }
  | { code: 'invalid_data' | 'midi_too_large' | 'midi_unreadable' | 'timing_unreadable' | 'score_unwritable' }
  | { code: 'apply_failed' | 'draft_store_failed'; detail: string }
  | { code: 'stale_revision' }
);

/** The editor's named parts, chords and section markers read back into a score. */
export async function scoreFromMidi(data: string): Promise<ScoreMidiEdit | ScoreMidiError> {
  const response = await fetch('/v1/score/from-midi', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data, editor: true }),
  });
  const body = await response.json().catch(() => null);
  if (body?.ok === false) {
    const { code, bar, beat, notes } = body;
    switch (code) {
      case 'chord_unreadable':
        if (Number.isInteger(bar) && Number.isInteger(beat) && Array.isArray(notes) && notes.every(note => typeof note === 'string')) {
          return { ok: false, code, bar, beat, notes };
        }
        break;
      case 'chords_overlap':
        if (Number.isInteger(bar) && Number.isInteger(beat)) return { ok: false, code, bar, beat };
        break;
      case 'sections_overlap':
        if (Number.isInteger(bar)) return { ok: false, code, bar };
        break;
      case 'invalid_data':
      case 'midi_too_large':
      case 'midi_unreadable':
      case 'timing_unreadable':
      case 'score_unwritable':
        return { ok: false, code };
    }
  }
  const unusedTracks: unknown = body?.unused_tracks;
  if (response.ok && body?.ok === true && typeof body.abc === 'string'
    && Array.isArray(unusedTracks) && unusedTracks.every(name => typeof name === 'string')) {
    return { ok: true, abc: body.abc, lyrics: body.facts?.karaoke && body.lyrics ? String(body.lyrics) : null, unusedTracks };
  }
  const detail = typeof body?.error === 'string' ? body.error : `Unexpected score MIDI response (HTTP ${response.status})`;
  return { ok: false, code: 'apply_failed', detail };
}
