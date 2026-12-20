import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { SecondaryButton } from './kit/Buttons';
import { useI18n } from '../context/I18nContext';
import { rvcCodeText } from '../i18n/rvcCodes';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { libraryChanged } from '../services/studioQueries';
import { poll } from '../services/poll';
import {
  cancelQuick, quickActive, readRvcBackend, restoreLastRvcVoice, RVC_QUICK_EVENT, startQuick,
  type QuickJob, type QuickRequest, type QuickWaiting,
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

export function RvcQuickJobs({ songs, displayedJobId, suspendedService = false }: {
  songs: { id: string; title: string }[];
  displayedJobId?: string | null;
  suspendedService?: boolean;
}) {
  const { language, t } = useI18n();
  const text = voiceReplaceStrings[language];
  const [jobs, setJobs] = useState<ListedJob[]>([]);
  const [pollError, setPollError] = useState<Failure>();
  const [actionError, setActionError] = useState<{ key: string; failure: Failure }>();
  const [restarted, setRestarted] = useState<ReadonlySet<string>>(() => new Set());
  const watched = useRef(new Set<string>());
  const reported = useRef(new Set<string>());
  const requestedRestarts = useRef(new Set<string>());
  const context = useRef({ songs, displayedJobId, text, language });
  context.current = { songs, displayedJobId, text, language };

  const serviceSession = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    serviceSession.current = suspendedService ? null : Symbol();
    if (suspendedService) setPollError(undefined);
  }, [suspendedService]);

  const report = useCallback((job: QuickJob, restart: () => void) => {
    if (reported.current.has(job.id)) return;
    reported.current.add(job.id);
    const { songs: list, displayedJobId: displayed, text: words, language: lang } = context.current;
    if (job.id === displayed || job.status === 'cancelled') return;
    const title = words.jobInSong.replace('{song}', list.find(song => song.id === job.song_id)?.title ?? words.jobs).replace('{label}', job.label);
    if (job.status === 'completed' && job.take) {
      const id = job.existing_take_id ?? job.take.song_id;
      toast({ message: `${title} · ${job.existing_take_id ? words.existing : words.resultSaved}`, type: 'success', action: { label: words.open, onClick: () => showSong(id) } });
    } else if (job.status === 'interrupted') {
      toast({ message: `${title} · ${rvcCodeText(lang, 'interrupted')}`, type: 'info', action: { label: words.restart, onClick: restart } });
    } else if (job.status === 'failed') {
      toast({ message: `${title} · ${rvcCodeText(lang, job.code, job.detail) ?? words.failedGeneric}`, type: 'error' });
    }
  }, []);

  const submit = useCallback(async function submit(body: QuickRequest, { signal, interruptedId }: {
    signal?: AbortSignal;
    interruptedId?: string;
  } = {}) {
    if (signal?.aborted) return;
    if (interruptedId) {
      if (requestedRestarts.current.has(interruptedId)) return;
      requestedRestarts.current.add(interruptedId);
    }
    const key = interruptedId ? `restart:${interruptedId}` : `start:${body.song_id}:${body.voice_id}`;
    setActionError(current => current?.key === key ? undefined : current);
    try {
      const job = await startQuick(body, signal);
      if (signal?.aborted) return;
      if (interruptedId) setRestarted(ids => new Set(ids).add(interruptedId));
      if (quickActive(job)) watched.current.add(job.id);
      else {
        watched.current.delete(job.id);
        report(job, () => void submit(job.request, { signal, interruptedId: job.id }));
      }
      setJobs(rows => rows.some(row => row.id === job.id)
        ? rows.map(row => row.id === job.id ? job : row)
        : [...rows, job]);
      if (job.take) void libraryChanged();
    } catch (failure) {
      if (interruptedId) requestedRestarts.current.delete(interruptedId);
      if (!signal?.aborted) setActionError({ key, failure: failureOf('rvcConvert', failure) });
    }
  }, [report]);

  useEffect(() => {
    const controller = new AbortController();
    void restoreLastRvcVoice(controller.signal);
    const knownTakes = new Set<string>();
    const stop = poll(async () => {
      const session = serviceSession.current;
      try {
        const fetched = await responseJson<ListedJob[]>(await fetch(URL, { signal: controller.signal }));
        if (controller.signal.aborted) return;
        if (!Array.isArray(fetched)) throw new TypeError('Expected a list of vocal replacement jobs');
        const added = fetched.flatMap(row => row.take && !knownTakes.has(row.take.song_id) ? [row.take.song_id] : []);
        added.forEach(id => knownTakes.add(id));
        if (added.length) void libraryChanged();
        for (const row of fetched) {
          if (quickActive(row)) watched.current.add(row.id);
          else if (watched.current.delete(row.id)) report(row, () => void submit(row.request, { signal: controller.signal, interruptedId: row.id }));
        }
        setJobs(fetched);
        setPollError(undefined);
      } catch (failure) {
        if (!controller.signal.aborted && session && session === serviceSession.current) {
          setPollError(failureOf('rvcJobs', failure));
        }
      }
    }, 1800);

    function start(event: Event) {
      const { songId, voiceId } = (event as CustomEvent<{ songId: string; voiceId: string }>).detail;
      void submit({ song_id: songId, voice_id: voiceId, backend: readRvcBackend() }, { signal: controller.signal });
    }
    window.addEventListener(RVC_QUICK_EVENT, start);
    return () => {
      controller.abort();
      stop();
      window.removeEventListener(RVC_QUICK_EVENT, start);
    };
  }, [report, submit]);

  const cancel = async (id: string) => {
    const key = `cancel:${id}`;
    setActionError(current => current?.key === key ? undefined : current);
    try {
      const stopped = await cancelQuick(id);
      setJobs(rows => rows.map(row => row.id === id ? stopped : row));
    } catch (failure) {
      setActionError({ key, failure: failureOf('rvcStop', failure) });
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

  const visible = jobs.filter(job => job.id !== displayedJobId
    && (quickActive(job) || (job.status === 'interrupted' && !restarted.has(job.id))));
  const error = actionError?.failure ?? (suspendedService ? undefined : pollError);
  if (!visible.length && !error) return null;

  return <aside className="max-h-[25vh] space-y-1.5 overflow-y-auto border-b border-[var(--color-border)] px-4 py-2 text-[13px] leading-[18px] text-[var(--color-text)]" aria-label={text.jobs}>
    {error && <FailureNote compact failure={error} onClose={() => actionError ? setActionError(undefined) : setPollError(undefined)} />}
    {visible.map(job => {
      const interrupted = job.status === 'interrupted';
      return (
        <div key={job.id} className="flex min-w-0 items-center gap-2">
          {!interrupted && <Loader2 size={14} className="shrink-0 animate-spin text-[var(--color-muted)]" aria-hidden />}
          <p role="status" className="min-w-0 flex-1 truncate">
            <span className="font-semibold">{songs.find(song => song.id === job.song_id)?.title ?? text.jobs} · {job.label}</span>
            <span className="text-[var(--color-muted)]"> · {interrupted ? rvcCodeText(language, 'interrupted') : statusText(job)}</span>
          </p>
          {interrupted
            ? <SecondaryButton className="shrink-0" onClick={() => void submit(job.request, { interruptedId: job.id })}>{text.restart}</SecondaryButton>
            : <SecondaryButton className="shrink-0" onClick={() => void cancel(job.id)}>{t('cancel')}</SecondaryButton>}
        </div>
      );
    })}
  </aside>;
}
