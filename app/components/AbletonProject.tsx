import React, { useLayoutEffect, useRef, useState } from 'react';
import { PrimaryButton } from './kit/Buttons';
import { Hint } from './kit/Hint';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Loader2, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { saveFile } from '../services/saveFile';

interface Made {
  id: string;
  file_name: string;
  stems: number;
  midi_parts: number;
  tempo_from_score: boolean;
  score_midi_omitted?: boolean;
  bpm: number;
  meter: string;
  tracks: string[];
  left_off: string[];
}

const forget = (id: string) => void fetch(apiUrl(`/v1/exports/live/${encodeURIComponent(id)}`), { method: 'DELETE' }).catch(() => undefined);

/**
 * The song as an Ableton Live 12 project, made on demand from what the song
 * has now: the song on a track that plays, its stems on tracks switched off,
 * its MIDI on MIDI tracks. A new zip is made each time.
 */
export const AbletonProject: React.FC<{ songId: string }> = ({ songId }) => (
  <SongProject key={songId} songId={songId} />
);

const SongProject: React.FC<{ songId: string }> = ({ songId }) => {
  const { t } = useI18n();
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const held = useRef<string | null>(null);
  const generation = useRef(0);

  const letGo = () => {
    if (held.current) forget(held.current);
    held.current = null;
  };

  useLayoutEffect(() => () => {
    generation.current++;
    letGo();
  }, []);

  const make = async () => {
    const request = ++generation.current;
    setBusy(true);
    setError(null);
    letGo();
    setMade(null);
    try {
      const response = await fetch(apiUrl('/v1/exports/live'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ song_id: songId }) });
      const answer = await response.json().catch(() => null);
      if (!response.ok) throw new Error(answer?.error ?? `HTTP ${response.status}`);
      const id = String(answer.id);
      if (request !== generation.current) {
        forget(id);
        return;
      }
      held.current = id;
      setMade(answer as Made);
    } catch (reason) {
      if (request === generation.current) setError(failureOf('exportLive', reason));
    } finally {
      if (request === generation.current) setBusy(false);
    }
  };

  return (
    <section className="mt-5 border-t border-zinc-200 pt-4 text-xs dark:border-white/10" data-testid="ableton-project">
      <h3 className="flex items-center gap-1.5 text-sm font-bold text-zinc-900 dark:text-white"><SlidersHorizontal size={14} />{t('exportLiveTitle')}</h3>
      <p className="mt-1.5 leading-5 text-zinc-500">{t('exportLiveHint')}{' '}<Hint text={t('exportLiveHintMore')} /></p>
      {error && <div className="mt-2"><FailureNote compact failure={error} onClose={() => setError(null)} /></div>}
      {made && (
        <div className="mt-2 space-y-1 leading-5 text-zinc-600 dark:text-zinc-300">
          <p className="font-semibold text-zinc-800 dark:text-zinc-100">
            {t('exportLiveMade').replace('{file}', made.file_name).replace('{tracks}', String(made.tracks.length)).replace('{bpm}', String(made.bpm)).replace('{meter}', made.meter)}
          </p>
          <p>{made.tracks.join(' · ')}</p>
          {!made.tempo_from_score && <p>{t('exportLiveTempoDefault')}</p>}
          {made.score_midi_omitted && <p role="status">{t('exportLiveScoreMidiOmitted')}</p>}
          {made.stems === 0 && <p>{t('exportLiveNoStems')}</p>}
          {made.left_off.length > 0 && <p>{t('exportLiveLeftOff').replace('{files}', made.left_off.map(file => file.split('/').pop()).join(', '))}</p>}
        </div>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" disabled={busy} onClick={() => void make()} className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-300 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200">
          {busy && <Loader2 size={13} className="animate-spin" />}{t(busy ? 'exportLiveMaking' : 'exportLiveMake')}
        </button>
        {made && (
          <PrimaryButton type="button" onClick={() => void saveFile(made.file_name, { url: `/v1/exports/live/${encodeURIComponent(made.id)}/file` })}>
            <Download size={13} />{t('exportSave')}
          </PrimaryButton>
        )}
      </div>
    </section>
  );
};
