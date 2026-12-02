import React, { useEffect, useState } from 'react';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Music2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { isDesktop } from '../services/externalLinks';
import { saveFile } from '../services/saveFile';

interface ScoreFile { part: string; notes: number; chords: number }
interface Listing {
  score: { bpm: number; meter: string; key: string; files: ScoreFile[] } | { error: string } | null;
  own: { origin: 'transcribed' | 'edited' } | null;
}

const safeFileComponent = (text: string) => text.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').trim();
const WINDOWS_FILENAME_LIMIT = 255;
const UTF8_FILENAME_LIMIT = 255;

/**
 * A song's MIDI, each file named for where its notes come from: the score the
 * song was generated with, or the track's own MIDI (heard in the audio, or
 * edited). A song made without a score has no score MIDI.
 */
export const SongMidiFiles: React.FC<{ songId: string }> = ({ songId }) => {
  const { t } = useI18n();
  const [listing, setListing] = useState<Listing | null>(null);
  const [songTitle, setSongTitle] = useState<string | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const songUrl = `/v1/library/songs/${encodeURIComponent(songId)}`;

  useEffect(() => {
    let current = true;
    setListing(null);
    setSongTitle(null);
    setError(null);
    void fetch(apiUrl(`${songUrl}/midi/parts`))
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parts: Listing = await response.json();
        if (!current) return;
        setListing(parts);
        const scoreFiles = parts.score && 'files' in parts.score ? parts.score.files.length : 0;
        if (!parts.own && scoreFiles === 0) return;

        const songResponse = await fetch(apiUrl(songUrl), { cache: 'no-store' });
        if (!songResponse.ok) throw new Error(`HTTP ${songResponse.status}`);
        const song = await songResponse.json();
        if (typeof song?.title !== 'string') throw new Error('The library did not return a song title.');
        if (current) setSongTitle(song.title);
      })
      .catch(reason => { if (current) setError(failureOf('midiFiles', reason)); });
    return () => { current = false; };
  }, [songUrl]);

  const save = async (part: string, label: string, source: 'score' | 'own') => {
    if (songTitle === null) return;
    setError(null);
    try {
      const title = safeFileComponent(songTitle) || safeFileComponent(t('untitled'));
      const partName = safeFileComponent(label);
      const template = t(source === 'score' ? 'exportMidiScoreFileName' : 'exportMidiFileName');
      const formatName = (fileTitle: string) => template.replace(/\{title\}|\{part\}/g, token => token === '{title}' ? fileTitle : partName);
      const desktop = isDesktop();
      const fixedName = formatName('');
      let titleLimit = WINDOWS_FILENAME_LIMIT - fixedName.length;
      if (!desktop || !navigator.platform.startsWith('Win')) {
        const encoder = new TextEncoder();
        const availableBytes = UTF8_FILENAME_LIMIT - encoder.encode(fixedName).length;
        titleLimit = encoder.encodeInto(title, new Uint8Array(availableBytes)).read;
      }
      const shortenedTitle = title.slice(0, titleLimit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
      const name = formatName(shortenedTitle);
      const url = `${songUrl}/midi/parts/${part}`;

      if (desktop) {
        await saveFile(name, { url });
        return;
      }
      // A direct download would give the server's Content-Disposition filename priority.
      const response = await fetch(apiUrl(url));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      await saveFile(name, { blob: await response.blob() });
    } catch (reason) {
      setError(failureOf('fileSave', reason));
    }
  };
  const counted = (file: ScoreFile) => [
    file.notes ? t('exportMidiNotes').replace('{n}', String(file.notes)) : '',
    file.chords ? t('exportMidiChords').replace('{n}', String(file.chords)) : '',
  ].filter(Boolean).join(', ');
  const row = (key: string, label: string, detail: string, onSave: () => void) => (
    <li key={key} className="flex items-center gap-2 py-1">
      <span className="min-w-0 flex-1"><span className="font-semibold text-zinc-800 dark:text-zinc-100">{label}</span> <span className="text-zinc-500">{detail}</span></span>
      <button type="button" onClick={onSave} disabled={songTitle === null} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 font-semibold text-zinc-700 enabled:hover:border-pink-300 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200">
        <Download size={12} />.mid
      </button>
    </li>
  );

  const score = listing?.score && 'files' in listing.score ? listing.score : null;
  const badScore = listing?.score && 'error' in listing.score ? listing.score : null;
  const ownEdited = listing?.own?.origin === 'edited';
  const ownLabel = t(ownEdited ? 'exportMidiOwnEdited' : 'exportMidiOwnHeard');
  return (
    <section className="mt-5 border-t border-zinc-200 pt-4 text-xs dark:border-white/10" data-testid="song-midi">
      <h3 className="flex items-center gap-1.5 text-sm font-bold text-zinc-900 dark:text-white"><Music2 size={14} />MIDI</h3>
      {error && <div className="mt-2"><FailureNote compact failure={error} /></div>}
      {listing && (
        <>
          {score ? (
            <>
              <p className="mt-1.5 leading-5 text-zinc-500">
                {t('exportMidiFromScore').replace('{bpm}', String(score.bpm)).replace('{meter}', score.meter).replace('{key}', score.key)}
              </p>
              <ul className="mt-1">
                {score.files.map(file => {
                  const { part } = file;
                  const label = t(part === 'score' || part === 'lead' || part === 'voice' || part === 'chords'
                    ? `exportMidiPart_${part}` : 'exportMidiPart_unknown');
                  return row(part, label, counted(file), () => void save(part, label, 'score'));
                })}
              </ul>
            </>
          ) : badScore ? (
            <div className="mt-2"><ErrorNote compact text={t('exportMidiBadScore')} detail={badScore.error} /></div>
          ) : (
            <p className="mt-1.5 leading-5 text-zinc-500">{t('exportMidiNoScore')}</p>
          )}
          {listing.own ? (
            <ul className="mt-2 border-t border-zinc-100 pt-2 dark:border-white/5">
              {row('own', ownLabel, ownEdited ? '' : t('exportMidiOwnHeardHint'), () => void save('own', ownLabel, 'own'))}
            </ul>
          ) : (
            <p className="mt-2 leading-5 text-zinc-500">{t('exportMidiNoOwn')}</p>
          )}
        </>
      )}
    </section>
  );
};
