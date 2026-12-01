import React, { useEffect, useState } from 'react';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Music2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { saveFile } from '../services/saveFile';

interface ScoreFile { part: string; notes: number; chords: number }
interface Listing {
  score: { bpm: number; meter: string; key: string; files: ScoreFile[] } | { error: string } | null;
  own: { origin: 'transcribed' | 'edited' } | null;
}

const safeFileComponent = (text: string) => text.replace(/[\\/:*?"<>|\p{Cc}]/gu, '_').trim();

/**
 * A song's MIDI, each file named for where its notes come from: the score the
 * song was generated with, or the track's own MIDI (heard in the audio, or
 * edited). A song made without a score has no score MIDI.
 */
export const SongMidiFiles: React.FC<{ songId: string; songTitle: string }> = ({ songId, songTitle }) => {
  const { t } = useI18n();
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<Failure | null>(null);

  useEffect(() => {
    let current = true;
    setListing(null);
    setError(null);
    void fetch(apiUrl(`/v1/library/songs/${encodeURIComponent(songId)}/midi/parts`))
      .then(response => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
      .then(answer => { if (current) setListing(answer as Listing); })
      .catch(reason => { if (current) setError(failureOf('midiFiles', reason)); });
    return () => { current = false; };
  }, [songId]);

  const save = (part: string, label: string) => {
    const title = safeFileComponent(songTitle) || safeFileComponent(t('untitled'));
    const partName = safeFileComponent(label);
    const name = t('exportMidiFileName').replace(/\{title\}|\{part\}/g, token => token === '{title}' ? title : partName);
    void saveFile(name, { url: `/v1/library/songs/${encodeURIComponent(songId)}/midi/parts/${part}` });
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
                  return row(part, label, counted(file), () => save(part, label));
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
              {row('own', ownLabel, ownEdited ? '' : t('exportMidiOwnHeardHint'), () => save('own', ownLabel))}
            </ul>
          ) : (
            <p className="mt-2 leading-5 text-zinc-500">{t('exportMidiNoOwn')}</p>
          )}
        </>
      )}
    </section>
  );
};
