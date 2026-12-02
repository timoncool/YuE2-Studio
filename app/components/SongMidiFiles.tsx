import React, { useEffect, useState } from 'react';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Music2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { isDesktop } from '../services/externalLinks';
import { saveFile, type SaveSource } from '../services/saveFile';

interface ScoreFile { part: string; notes: number; chords: number }
interface Listing {
  title: string;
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
  const [error, setError] = useState<Failure | null>(null);
  const songUrl = `/v1/library/songs/${encodeURIComponent(songId)}`;

  useEffect(() => {
    let current = true;
    setListing(null);
    setError(null);
    void fetch(apiUrl(`${songUrl}/midi/parts`))
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const parts: Listing = await response.json();
        if (current) setListing(parts);
      })
      .catch(reason => { if (current) setError(failureOf('midiFiles', reason)); });
    return () => { current = false; };
  }, [songUrl]);

  const save = async (part: string, label: string, source: 'score' | 'own') => {
    if (!listing) return;
    setError(null);
    try {
      const desktop = isDesktop();
      const url = `${songUrl}/midi/parts/${part}`;
      let payload: SaveSource = { url };
      let downloadLabel = label;
      if (!desktop) {
        const response = await fetch(apiUrl(url));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (source === 'own') {
          // The track may have been edited since the dialog fetched its listing.
          const origin = response.headers.get('X-Midi-Origin');
          if (origin === 'edited') downloadLabel = t('exportMidiOwnEdited');
          else if (origin === 'transcribed') downloadLabel = t('exportMidiOwnHeard');
          else downloadLabel = 'MIDI';
        }
        payload = { blob: await response.blob() };
      }
      const title = safeFileComponent(listing.title ?? '') || safeFileComponent(t('untitled'));
      const partName = safeFileComponent(downloadLabel);
      const template = t(source === 'score' ? 'exportMidiScoreFileName' : 'exportMidiFileName');
      const formatName = (fileTitle: string) => template.replace(/\{title\}|\{part\}/g, token => token === '{title}' ? fileTitle : partName);
      const fixedName = formatName('');
      let titleLimit = WINDOWS_FILENAME_LIMIT - fixedName.length;
      if (!desktop || !navigator.platform.startsWith('Win')) {
        const encoder = new TextEncoder();
        const availableBytes = UTF8_FILENAME_LIMIT - encoder.encode(fixedName).length;
        titleLimit = encoder.encodeInto(title, new Uint8Array(availableBytes)).read;
      }
      const shortenedTitle = title.slice(0, titleLimit).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
      const name = formatName(shortenedTitle);
      await saveFile(name, payload);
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
      <button type="button" onClick={onSave} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-2 py-1 font-semibold text-zinc-700 hover:border-pink-300 dark:border-white/10 dark:text-zinc-200">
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
