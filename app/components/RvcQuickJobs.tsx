import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { SecondaryButton } from './kit/Buttons';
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

const toast = (detail: { message: string; type: 'success' | 'error' | 'info'; action?: { label: string; onClick: () => void } }) =>
  window.dispatchEvent(new CustomEvent('yue:toast', { detail }));
const showSong = (songId: string) => window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId } }));

/** Replacements running in the queue, shown under the window's header everywhere but on the vocal replacement page,
 *  which shows its own; a replacement that ends while the window is open is reported once as a toast. */
export function RvcQuickJobs({ songs, onPage = false }: { songs: { id: string; title: string }[]; onPage?: boolean }) {
  const { language, t } = useI18n();
  const text = voiceReplaceStrings[language];
  const [jobs, setJobs] = useState<ListedJob[]>([]);
  const [error, setError] = useState<Failure>();
  const watched = useRef(new Set<string>());
  const context = useRef({ songs, onPage, text, language });
  context.current = { songs, onPage, text, language };

  useEffect(() => {
    const controller = new AbortController();
    void restoreLastRvcVoice(controller.signal);
    const knownTakes = new Set<string>();
    const report = (job: ListedJob) => {
      const { songs: list, onPage: here, text: words, language: lang } = context.current;
      if (here || job.status === 'cancelled') return;
      const title = `${list.find(song => song.id === job.song_id)?.title ?? words.jobs} · ${job.label}`;
      if (job.status === 'completed' && job.take) {
        const id = job.existing_take_id ?? job.take.song_id;
        toast({ message: `${title} · ${job.existing_take_id ? words.existing : words.resultSaved}`, type: 'success', action: { label: words.open, onClick: () => showSong(id) } });
      } else if (job.status === 'interrupted') {
        toast({ message: `${title} · ${rvcCodeText(lang, 'interrupted') ?? ''}`, type: 'info', action: { label: words.restart, onClick: () => {
          void startQuick(job.request).catch((failure: Error) => setError(failureOf('rvcJobs', failure)));
        } } });
      } else if (job.status === 'failed') {
        toast({ message: `${title} · ${rvcCodeText(lang, job.code, job.detail) ?? words.failedGeneric}`, type: 'error' });
      }
    };
    const stop = poll(async () => {
      try {
        const fetched = await responseJson<ListedJob[]>(await fetch(URL, { signal: controller.signal }));
        if (!Array.isArray(fetched) || controller.signal.aborted) return;
        const added = fetched.flatMap(row => row.take && !knownTakes.has(row.take.song_id) ? [row.take.song_id] : []);
        added.forEach(id => knownTakes.add(id));
        if (added.length) void libraryChanged();
        for (const row of fetched) {
          if (quickActive(row)) watched.current.add(row.id);
          else if (watched.current.delete(row.id)) report(row);
        }
        setJobs(fetched);
        setError(undefined);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failureOf('rvcJobs', failure));
      }
    }, 1800);

    function start(event: Event) {
      const { songId, voiceId } = (event as CustomEvent<{ songId: string; voiceId: string }>).detail;
      setError(undefined);
      void startQuick({ song_id: songId, voice_id: voiceId, backend: readRvcBackend() }, controller.signal).then(job => {
        if (quickActive(job)) watched.current.add(job.id);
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
  const statusText = (job: ListedJob) => {
    if (job.status === 'queued') return job.waiting ? text[waitingKey(job.waiting)] : text.stageQueued;
    if (job.status === 'separating') return text.stageSeparating;
    const fraction = job.conversion_progress;
    if (typeof fraction === 'number' && fraction >= 0 && fraction <= 1) {
      return `${text.stageConverting} (${new Intl.NumberFormat(language, { style: 'percent' }).format(fraction)})`;
    }
    return text.stageConverting;
  };

  const active = onPage ? [] : jobs.filter(quickActive);
  if (!active.length && !error) return null;

  return <aside className="space-y-1.5 border-b border-[var(--color-border)] px-4 py-2 text-[13px] leading-[18px] text-[var(--color-text)]" aria-label={text.jobs}>
    {error && <FailureNote compact failure={error} onClose={() => setError(undefined)} />}
    {active.map(job => (
      <div key={job.id} className="flex min-w-0 items-center gap-2">
        <Loader2 size={14} className="shrink-0 animate-spin text-[var(--color-muted)]" aria-hidden />
        <p role="status" className="min-w-0 flex-1 truncate">
          <span className="font-semibold">{songs.find(song => song.id === job.song_id)?.title ?? text.jobs} · {job.label}</span>
          <span className="text-[var(--color-muted)]"> · {statusText(job)}</span>
        </p>
        <SecondaryButton className="shrink-0" onClick={() => void cancel(job.id)}>{t('cancel')}</SecondaryButton>
      </div>
    ))}
  </aside>;
}
