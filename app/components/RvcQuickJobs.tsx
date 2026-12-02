import { useEffect, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcCodeText } from '../i18n/rvcCodes';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { libraryChanged } from '../services/studioQueries';
import { poll } from '../services/poll';
import {
  cancelQuick, quickActive, readRvcBackend, restoreLastRvcVoice, RVC_QUICK_EVENT, startQuick, type QuickJob, type QuickWaiting,
} from '../services/rvcQuick';
import { responseJson } from '../services/rvcVoices';

const URL = '/v1/rvc/quick';
type ListedJob = QuickJob & { conversion_progress?: unknown };

const waitingKey = (waiting: QuickWaiting) => ({
  song: 'waitSong', score: 'waitScore', training: 'waitTraining', engine: 'waitEngine', replace: 'waitReplace', separation: 'waitSeparation',
} as const)[waiting];

export function RvcQuickJobs({ songs }: { songs: { id: string; title: string }[] }) {
  const { language, t } = useI18n();
  const text = voiceReplaceStrings[language];
  const [jobs, setJobs] = useState<ListedJob[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [error, setError] = useState<Failure>();

  useEffect(() => {
    const controller = new AbortController();
    void restoreLastRvcVoice(controller.signal);
    const knownTakes = new Set<string>();
    const stop = poll(async () => {
      try {
        const fetched = await responseJson<ListedJob[]>(await fetch(URL, { signal: controller.signal }));
        if (!Array.isArray(fetched) || controller.signal.aborted) return;
        const added = fetched.flatMap(row => row.take && !knownTakes.has(row.take.song_id) ? [row.take.song_id] : []);
        added.forEach(id => knownTakes.add(id));
        if (added.length) void libraryChanged();
        setJobs(fetched);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failureOf('rvcJobs', failure));
      }
    }, 1800);

    function start(event: Event) {
      const { songId, voiceId } = (event as CustomEvent<{ songId: string; voiceId: string }>).detail;
      setError(undefined);
      void startQuick({ song_id: songId, voice_id: voiceId, backend: readRvcBackend() }, controller.signal).then(job => {
        setDismissed(hidden => hidden.filter(id => id !== job.id));
        setJobs(rows => [job, ...rows.filter(row => row.id !== job.id)]);
        if (job.take) void libraryChanged();
      }).catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failureOf('rvcJobs', failure));
      });
    }
    window.addEventListener(RVC_QUICK_EVENT, start);
    return () => {
      controller.abort();
      stop();
      window.removeEventListener(RVC_QUICK_EVENT, start);
    };
  }, []);

  const cancel = async (id: string) => {
    try {
      const stopped = await cancelQuick(id);
      setJobs(rows => rows.map(row => row.id === id ? stopped : row));
    } catch (failure) {
      setError(failureOf('rvcStop', failure));
    }
  };
  const again = async (job: QuickJob) => {
    try {
      const started = await startQuick(job.request);
      setDismissed(hidden => [...hidden, job.id]);
      setJobs(rows => [started, ...rows.filter(row => row.id !== started.id)]);
    } catch (failure) {
      setError(failureOf('rvcJobs', failure));
    }
  };
  const statusText = (job: ListedJob) => {
    if (job.existing_take_id) return text.existing;
    switch (job.status) {
      case 'queued': return job.waiting ? text[waitingKey(job.waiting)] : text.stageQueued;
      case 'separating': return text.stageSeparating;
      case 'converting': {
        const fraction = job.conversion_progress;
        if (typeof fraction === 'number' && fraction >= 0 && fraction <= 1) {
          const percent = new Intl.NumberFormat(language, { style: 'percent' }).format(fraction);
          return `${text.stageConverting} (${percent})`;
        }
        return text.stageConverting;
      }
      case 'completed': return text.resultSaved;
      case 'cancelled': return rvcCodeText(language, 'cancelled') ?? '';
      case 'interrupted': return rvcCodeText(language, 'interrupted') ?? '';
      case 'failed': return rvcCodeText(language, job.code, job.detail) ?? text.failedGeneric;
    }
  };

  const visible = jobs.filter(row => !dismissed.includes(row.id));
  const rows = [...visible.filter(quickActive), ...visible.filter(row => !quickActive(row)).slice(0, 3)];
  if (!rows.length && !error) return null;

  return <aside className="space-y-1 border-y border-zinc-200 px-4 py-2 text-xs dark:border-white/10" aria-label={text.jobs}>
    {error && <FailureNote compact failure={error} onClose={() => setError(undefined)} />}
    {rows.map(job => (
      <div key={job.id} className="flex flex-wrap items-center gap-2">
        <p role="status">{songs.find(song => song.id === job.song_id)?.title ?? text.jobs} · {job.label} · {statusText(job)}</p>
        {quickActive(job) ? (
          <button type="button" className="underline" onClick={() => void cancel(job.id)}>{t('cancel')}</button>
        ) : (
          <>
            {job.take && <button type="button" className="underline" onClick={() =>
              window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId: job.existing_take_id ?? job.take!.song_id } }))}>{text.open}</button>}
            {job.status === 'interrupted' && <button type="button" className="underline" onClick={() => void again(job)}>{text.restart}</button>}
            <button type="button" className="underline" onClick={() => setDismissed(hidden => [...hidden, job.id])}>{t('dismiss')}</button>
          </>
        )}
      </div>
    ))}
  </aside>;
}
