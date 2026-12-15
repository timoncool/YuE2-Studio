import React, { useEffect, useRef, useState } from 'react';
import { Download, Layers, Loader2, Play, Square, Wand2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import type { TranslationKey } from '../i18n/translations';
import { apiUrl } from '../services/apiBase';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { saveFile } from '../services/saveFile';
import { SELF_READ } from '../services/studioQueries';
import { coversOf } from '../services/toolsSong';
import type { NativeLibrarySong } from '../types';
import { StemPlayer } from './kit/StemPlayer';
import { Select } from './kit/Select';
import { Switch } from './kit/Switch';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { CatalogSegments } from './kit/Catalog';
import { WorkProgress } from './WorkProgress';

/**
 * Re-back on the tools page: the chosen track's own vocals over a new backing track, its instrumental cover tuned,
 * time-warped to the original's tempo and stretched. The cover is made first with Create - Cover; the result is a new
 * library track beside the original.
 */

export interface RebackReport {
  tuning_cents: number;
  tuning_measured: boolean;
  original_seconds: number;
  cover_seconds: number;
  slowest: number;
  fastest: number;
  map: [number, number][];
}

export interface RebackRun {
  song_id: string;
  cover_id: string;
  title: string;
  stage: 'stems' | 'tuning' | 'aligning' | 'stretching' | 'mixing' | 'saving' | 'done' | 'stopped';
  started_ms: number;
  done: boolean;
  error: string | null;
  report: RebackReport | null;
  library_song: string | null;
}

export interface RebackStatus {
  run: RebackRun | null;
  separator_ready: boolean;
}

const STAGES: RebackRun['stage'][] = ['stems', 'tuning', 'aligning', 'stretching', 'mixing', 'saving'];

export const RebackTool: React.FC<{
  songId: string;
  songTitle: string;
  songs: NativeLibrarySong[];
  /** The chosen track has its vocal stem already, so nothing needs splitting. */
  hasVocals: boolean;
  card: string;
  /** A run ended: the library has a new track. */
  onDone: () => void;
}> = ({ songId, songTitle, songs, hasVocals, card, onDone }) => {
  const { t } = useI18n();
  const [status, setStatus] = useState<RebackStatus | null>(null);
  const [coverId, setCoverId] = useState('');
  const [alignOn, setAlignOn] = useState<'stems' | 'mix'>('stems');
  const [vocalGain, setVocalGain] = useState(0);
  const [backingGain, setBackingGain] = useState(0);
  const [tune, setTune] = useState(true);
  const [busy, setBusy] = useState(false);
  const pendingRun = useRef(false);
  const generation = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(onDone);
  finished.current = onDone;

  const covers = coversOf(songs, songId);
  useEffect(() => {
    // the newest cover of the chosen track, until one is picked
    setCoverId(current => (covers.some(song => song.id === current) ? current : covers[0]?.id ?? ''));
  }, [songId, covers.map(song => song.id).join(',')]);

  useEffect(() => {
    let alive = true;
    let wasRunning = false;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      const requested = generation.current;
      try {
        const response = await fetch('/v1/reback', { headers: SELF_READ });
        if (!response.ok) return;
        const next: RebackStatus = await response.json();
        if (!alive || requested !== generation.current) return;
        setStatus(next);
        const running = Boolean(next.run && !next.run.done);
        // A short track may finish before the first poll sees it running.
        if ((wasRunning || pendingRun.current) && !running && next.run?.library_song) finished.current();
        if (next.run) pendingRun.current = false;
        wasRunning = running;
      } finally {
        reading = false;
      }
    };
    void read().catch(() => undefined);
    const timer = window.setInterval(() => void read().catch(() => undefined), 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const post = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || `HTTP ${response.status}`);
      }
      if (path === '/v1/reback/start') {
        generation.current++;
        pendingRun.current = true;
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    post('/v1/reback/start', { song_id: songId, cover_id: coverId, align_on: alignOn, vocal_gain_db: vocalGain, backing_gain_db: backingGain, tune });

  const makeCover = () => {
    const chosen = songs.find(song => song.id === songId);
    if (chosen) window.dispatchEvent(new CustomEvent('yue:transcribe-song', { detail: { song: mapNativeLibrarySong(chosen), melodyOnly: false, instrumental: true } }));
  };

  const run = status?.run ?? null;
  const running = Boolean(run && !run.done);
  const needsSplit = !hasVocals && status !== null && !status.separator_ready;
  const canStart = Boolean(status && songId && coverId) && !running && !busy && !pendingRun.current && !needsSplit;
  const resultUrl = run?.library_song ? apiUrl(`/v1/library/media/${encodeURIComponent(run.library_song)}`) : null;
  const step = run ? STAGES.indexOf(run.stage) : -1;
  const report = run?.report ?? null;
  const gain = (label: TranslationKey, value: number, change: (value: number) => void) => (
    <label className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
      <span className="w-24 shrink-0">{t(label)}</span>
      <input type="range" min={-24} max={12} step={0.5} value={value} onChange={event => change(Number(event.target.value))} className="flex-1 accent-pink-500" />
      <span className="w-14 text-right tabular-nums">{value > 0 ? '+' : ''}{value} dB</span>
    </label>
  );

  return (
    <section className={card}>
      <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
        <Layers size={17} className="text-pink-500" /> {t('rebackTitle')}
      </div>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t('rebackHint')}</p>
      <p className="mt-2 truncate text-xs text-zinc-500">{songTitle || t('restoreNoSong')}</p>

      <p className="mt-3 text-xs font-semibold text-zinc-600 dark:text-zinc-300">{t('rebackCover')}</p>
      {covers.length > 0 ? (
        <Select label={t('rebackCover')} value={coverId} onChange={setCoverId}
          className="mt-1" options={covers.map(song => ({ value: song.id, label: song.title }))} />
      ) : (
        <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('rebackNoCover')}</p>
      )}
      <SecondaryButton onClick={makeCover} disabled={!songId} className="mt-2">
        <Wand2 size={13} /> {t('rebackMakeCover')}
      </SecondaryButton>

      <div className="mt-3 space-y-2">
        <CatalogSegments<'stems' | 'mix'> fill value={alignOn} label={t('rebackAlignOn')} onChange={setAlignOn}
          options={[{ value: 'stems', label: t('rebackAlignStems') }, { value: 'mix', label: t('rebackAlignMix') }]} />
        {gain('rebackVocalGain', vocalGain, setVocalGain)}
        {gain('rebackBackingGain', backingGain, setBackingGain)}
        <Switch checked={tune} onChange={setTune} label={t('rebackTune')} />
      </div>

      {needsSplit && <p className="mt-3 text-xs leading-5 text-amber-700 dark:text-amber-300">{t('rebackNeedsStems')}</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        <PrimaryButton onClick={() => void start()} disabled={!canStart}>
          {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
          {t('rebackStart')}
        </PrimaryButton>
        {running && (
          <SecondaryButton disabled={busy} onClick={() => void post('/v1/reback/cancel', {})}>
            <Square size={12} /> {t('restoreStop')}
          </SecondaryButton>
        )}
      </div>

      {running && run && (
        <WorkProgress
          label={`${t('rebackRunning').replace('{title}', run.title)} · ${t(`rebackStage_${run.stage}` as TranslationKey)}`}
          percent={step >= 0 ? Math.round((step / STAGES.length) * 100) : null}
          elapsedMs={Math.max(0, Date.now() - run.started_ms)}
        />
      )}

      {!running && run?.stage === 'done' && resultUrl && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <StemPlayer src={resultUrl} label={t('rebackedLabel').replace('{title}', run.title)} />
            </div>
            <button
              type="button"
              onClick={() => void saveFile(`${run.title} - re-backed.wav`, { url: resultUrl })}
              className="shrink-0 text-zinc-400 hover:text-pink-500"
              title={t('download')}
            >
              <Download size={15} />
            </button>
          </div>
          {report && (
            <p className="text-[11px] leading-4 text-zinc-500">
              {t(report.tuning_measured ? 'rebackReport' : 'rebackReportSpeed')
                .replace('{cents}', `${report.tuning_cents > 0 ? '+' : ''}${report.tuning_cents.toFixed(0)}`)
                .replace('{slowest}', `${Math.round(report.slowest * 100)}%`)
                .replace('{fastest}', `${Math.round(report.fastest * 100)}%`)}
            </p>
          )}
        </div>
      )}
      {!running && run?.stage === 'stopped' && !error && <p className="mt-3 text-xs text-zinc-500">{t('rebackStopped')}</p>}
      {(run?.error || error) && (
        <p role="alert" className="mt-3 select-text rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-700 wrap-anywhere dark:text-rose-300">{error || run?.error}</p>
      )}
    </section>
  );
};
