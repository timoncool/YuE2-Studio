import React, { useEffect, useRef, useState } from 'react';
import { AudioLines, Play } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { soundWords, type SoundWords } from '../i18n/soundAnalysis';
import { apiUrl } from '../services/apiBase';
import type { Song } from '../types';
import { CancelWorkButton, SecondaryButton } from './kit/Buttons';
import { ErrorNote } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { elapsedClock, WorkProgress } from './WorkProgress';

const cues = ['dense', 'loud', 'peak', 'flat', 'phase', 'bright', 'texture'] as const;
const bands = ['0–250', '250–2000', '2000–5000', '5000–10000', '10000–16000', '16000–20000'];
const failures: Record<string, keyof SoundWords> = {
  sound_busy: 'busy', sound_format: 'format', sound_changed: 'changed', sound_tools: 'tools',
  song_trashed: 'missing', sound_audio: 'missing',
};

export type Report = {
  version: string; masterVersion: string; mixlens: string; ffmpeg: string; calibratedBuild: boolean;
  rich: number; quality: number; fullness: number; motion: number; treble: number; space: number;
  master: { dynamics: number; peaks: number; stereo: number; tone: number };
  hz: number; lufs: number; tp: number; flat: number; overs: number;
  info: { balance: number; negative: number; bass: number; sub30: number; presDb: number; topDb: number };
  m: Record<string, number>; ranges: Record<string, [number, number]>;
  ms: { width: (number | null)[]; quietHigh: number | null; highDelta: number | null };
  bands: number[];
  cues: Record<typeof cues[number], number | null>;
};

export async function fetchSoundReport(songId: string, version: string, signal: AbortSignal): Promise<Report> {
  const url = '/v1/library/songs/' + encodeURIComponent(songId) + '/sound-analysis?audioVersion=' + encodeURIComponent(version);
  const response = await fetch(apiUrl(url), { method: 'POST', signal });
  const data = await response.json().catch(() => null);
  if (!response.ok || !Number.isFinite(data?.rich) || !Number.isFinite(data?.quality) || !data.master || !data.info ||
      !data.m || !data.ranges || !data.cues || !Array.isArray(data.ms?.width) || !Array.isArray(data.bands)) {
    throw Object.assign(new Error(data?.error || 'HTTP ' + response.status), { code: data?.code ?? 'sound_failed' });
  }
  return data;
}

type Props = { song: Song; onCue?: (song: Song, seconds: number) => void };

/** Key the actual request by recording: a processed version is not its source. */
export function SoundAnalysis({ song, onCue }: Props) {
  if (!song.audioUrl || song.isGenerating || song.streaming || song.failure) return null;
  return <Analysis key={JSON.stringify([song.id, song.activeVersion ?? 'original', song.audioUrl])} song={song} onCue={onCue} />;
}

function Analysis({ song, onCue }: Props) {
  const { t, language } = useI18n();
  const w = soundWords[language];
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Report | null>(null);
  const [error, setError] = useState<{ message: keyof SoundWords; detail: string; ffmpeg?: boolean } | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  const run = async (afterInstall = false) => {
    if (current.current) return;
    const request = new AbortController();
    current.current = request;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await fetchSoundReport(song.id, song.activeVersion ?? 'original', request.signal);
      if (!request.signal.aborted) setResult(data);
    } catch (reason) {
      const code = reason instanceof Error && 'code' in reason ? String(reason.code) : '';
      if (!request.signal.aborted) setError({ message: failures[code] ?? 'failed',
        detail: reason instanceof Error ? reason.message : String(reason), ffmpeg: code === 'sound_ffmpeg' && !afterInstall });
    } finally {
      if (current.current === request) {
        current.current = null;
        if (!request.signal.aborted) setBusy(false);
      }
    }
  };

  const cancel = () => {
    current.current?.abort();
    current.current = null;
    setBusy(false);
  };

  return (
    <section aria-label={w.start} className="space-y-2 text-xs leading-5 text-[var(--color-text)]">
      {busy ? <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1"><WorkProgress label={w.running} percent={null} elapsedMs={0} /></div>
        <CancelWorkButton label={t('cancel')} onClick={cancel} />
      </div> : <SecondaryButton className="w-full" onClick={() => void run()}>
        <AudioLines size={14} aria-hidden />{result ? w.again : w.start}
      </SecondaryButton>}
      {error?.ffmpeg ? <AnalysisDownload onReady={() => void run(true)} /> :
      error && <ErrorNote compact text={w[error.message]} detail={error.detail}
        hint={error.message === 'failed' ? w.format : undefined} onClose={() => setError(null)} />}
      {result && <Results report={result} words={w} onCue={onCue && (time => onCue(song, time))} />}
    </section>
  );
}

type ToolStatus = {
  bytes: number; free: number | null; installed: boolean; mixlens: boolean;
  download?: { done: boolean; error?: string; downloaded_bytes: number; total_bytes: number } | null;
};

function AnalysisDownload({ onReady }: { onReady: () => void }) {
  const { t, language } = useI18n();
  const [status, setStatus] = useState<ToolStatus>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const latest = useRef(onReady);
  const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const current = useRef<AbortController | null>(null);
  useEffect(() => { latest.current = onReady; }, [onReady]);
  const request = async (method: 'GET' | 'POST' | 'DELETE') => {
    clearTimeout(poll.current);
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setPending(method !== 'GET');
    setError('');
    try {
      const url = apiUrl('/v1/sound-tools');
      const send = async (verb: string) => {
        const response = await fetch(url, { method: verb, signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'HTTP ' + response.status);
        return body;
      };
      if (method !== 'GET') await send(method);
      const info: ToolStatus = await send('GET');
      if (controller.signal.aborted) return;
      setStatus(info);
      if (info.installed && info.mixlens && method !== 'DELETE') latest.current();
      else if (info.download && !info.download.done && !info.download.error)
        poll.current = setTimeout(() => void request('GET'), 500);
      else if (info.download?.error) setError(info.download.error);
    } catch (reason) {
      if (!controller.signal.aborted) setError(String(reason));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  };
  useEffect(() => {
    void request('GET');
    return () => { current.current?.abort(); clearTimeout(poll.current); };
  }, []);
  const dl = status?.download;
  const size = (bytes: number) => Math.ceil(bytes / 1048576).toLocaleString(language) + ' MiB';
  return <>
    {dl && !dl.done && !dl.error ? <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1"><WorkProgress label="FFmpeg" elapsedMs={0}
        percent={dl.total_bytes ? 100 * dl.downloaded_bytes / dl.total_bytes : null} /></div>
      <CancelWorkButton label={t('cancel')} onClick={() => void request('DELETE')} />
    </div> : status && <div className="flex flex-wrap items-center gap-2">
      <SecondaryButton disabled={pending} onClick={() => void request('POST')}>
        {t('download')} FFmpeg · {size(status.bytes)}
      </SecondaryButton>
      {status.free != null && <span>{t('legacyLibraryFree').replace('{size}', size(status.free))}</span>}
    </div>}
    {error && <ErrorNote compact text={soundWords[language].tools} detail={error} onClose={() => setError('')} />}
  </>;
}

function Results({ report: r, words: w, onCue }: { report: Report; words: SoundWords; onCue?: (time: number) => void }) {
  const { language } = useI18n();
  const number = (x: number | null, digits = 2) => x == null || !Number.isFinite(x)
    ? '—' : x.toLocaleString(language, { maximumFractionDigits: digits });
  const score = (name: string, value: number, rows: [string, number][]) => <div className="rounded-lg bg-zinc-100 px-2.5 py-2 dark:bg-white/5">
    <h4 className="flex flex-wrap items-baseline justify-between gap-x-2 font-semibold">
      {name}<span className="text-base tabular-nums">{number(value)}<span className="text-xs text-[var(--color-muted)]"> / 100</span></span>
    </h4>
    <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2">
      {rows.map(([title, v]) => <React.Fragment key={title}>
        <dt>{title}</dt><dd className="text-right tabular-nums">{number(v, 1)}</dd>
      </React.Fragment>)}
    </dl>
  </div>;
  const summary = 'cursor-pointer font-semibold text-[var(--color-text)]';
  const fixed: [string, number | null, string][] = [
    ['LUFS-I', r.lufs, 'LUFS'], ['TP', r.tp, 'dBTP'], [w.overs, r.overs, '%'], [w.flatRuns, r.flat, ''],
    [w.balance, r.info.balance, 'dB'], [w.negative, r.info.negative, '%'], ['ρ (LF)', r.info.bass, ''],
    ['< 30 Hz', r.info.sub30, 'dB'], ['2–5 kHz', r.info.presDb, 'dB'], ['12.7 kHz', r.info.topDb, 'dB'],
    ['10–20 kHz · ' + w.quiet, r.ms.quietHigh, 'dB'], ['Δ 10–20 kHz', r.ms.highDelta, 'dB'],
  ];
  const measured = [
    [w.coverage, 'effectiveBands', ''], [w.variability, 'texture', 'bit'], [w.sections, 'sections', 'bit'],
    ['10–20 kHz', 'high', 'dB'], ['16–20 kHz', 'air', 'dB'], [w.highIqr, 'highIqr', 'dB'],
    ['Side/Mid', 'side', 'dB'], ['PSR min', 'psr', 'LU'], ['LRA', 'lra', 'LU'], ['PLR', 'plr', 'dB'],
    [w.mono, 'mono', 'LU'], [w.body, 'body', 'dB'], ['5–10 kHz P99', 'bite', 'dB'],
    [w.centre, 'centroid', 'Hz'], [w.spread, 'spread', 'Hz'], [w.edge, 'rolloff', 'Hz'],
    [w.edge + ' P90', 'rollHigh', 'Hz'], [w.centre + ' IQR', 'colour', 'Hz'], [w.edge + ' IQR', 'edgeChange', 'Hz'],
    [w.flatness, 'flatness', ''], [w.crest, 'crest', ''], [w.flux, 'flux', ''],
  ];
  return <>
    <div className="space-y-2" role="status">
      {score(w.rich, r.rich, [[w.fullness, r.fullness], [w.motion, r.motion], [w.treble, r.treble], [w.space, r.space]])}
      {score(w.quality, r.quality, [[w.dynamics, r.master.dynamics], [w.peaks, r.master.peaks], [w.stereo, r.master.stereo], [w.tone, r.master.tone]])}
    </div>
    <p className="text-[var(--color-muted)]">{w.scope}</p>
    {!r.calibratedBuild && <Notice variant="plain" text={w.different} />}
    <details>
      <summary className={summary}>{w.method}</summary>
      <p>{w.explain}</p>
      <p className="mt-1 break-all text-[11px] text-[var(--color-muted)]">{r.version} · {r.masterVersion}<br />{r.ffmpeg}<br />MixLens SHA-256: {r.mixlens}</p>
    </details>
    <details open>
      <summary className={summary}>{w.listen}</summary>
      {cues.map(key => {
        const at = r.cues[key];
        if (at == null || !Number.isFinite(at)) return null;
        const time = elapsedClock(at) + '.' + Math.floor((at * 10 + 1e-6) % 10);
        return <div key={key} className="mt-1 flex items-center justify-between gap-1">
          {w[key]}
          {onCue ? <SecondaryButton className="shrink-0 tabular-nums" aria-label={w[key] + ' ' + time} onClick={() => onCue(at)}>
            <Play size={11} aria-hidden />{time}
          </SecondaryButton> : <span className="tabular-nums">{time}</span>}
        </div>;
      })}
    </details>
    <details>
      <summary className={summary}>{w.details} · {number(r.hz / 1000)} kHz</summary>
      <dl className="mt-1 grid grid-cols-[1fr_auto] gap-x-2">
        {fixed.map(([label, value, unit]) => <React.Fragment key={label}>
          <dt>{label}</dt><dd className="text-right tabular-nums">{number(value)} {value != null && unit}</dd>
        </React.Fragment>)}
      </dl>
      <p className="mt-3 text-[var(--color-muted)]">{w.range}</p>
      <dl className="divide-y divide-zinc-200 dark:divide-white/10">
        {measured.map(([label, key, unit]) => <div key={key} className="grid grid-cols-[1fr_auto] gap-x-1 py-1">
          <dt>{label}</dt><dd className="text-right font-medium tabular-nums">{number(r.m[key], 3)} {unit}</dd>
          {r.ranges[key] && <dd className="col-span-2 text-right text-[11px] tabular-nums text-[var(--color-muted)]">
            {number(r.ranges[key][0], 3)} … {number(r.ranges[key][1], 3)} {unit}
          </dd>}
        </div>)}
      </dl>
    </details>
    <details>
      <summary className={summary}>{w.width}</summary>
      <table className="mt-1 w-full text-right tabular-nums">
        <thead><tr><th scope="col" className="text-left">{w.band} (Hz)</th><th scope="col">{w.power} (dB)</th><th scope="col">Side/Mid (dB)</th></tr></thead>
        <tbody>{bands.map((band, i) => <tr key={band}>
          <th scope="row" className="text-left font-normal">{band}</th><td>{number(r.bands[i])}</td><td>{number(r.ms.width[i])}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </>;
}
