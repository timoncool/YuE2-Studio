import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../context/I18nContext';
import type { ToastAction } from '../components/Toast';
import { failureStrings } from '../i18n/failures';
import type { TranslationKey } from '../i18n/translations';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { paidCopy, songErrorText } from '../i18n/songErrors';
import type { Song, YueJob, YueProgress, YueRequest } from '../types';
import { followEngineProgress, stageDetail, type StageClock } from './engineProgress';
import type { createFlashPreview } from './flashPreview';
import { mapNativeLibrarySong } from './nativeLibrary';
import { hubStateChanged, playlistsChanged, queryClient, readJson, saveGenerationSongNote, updateLibraryPlaylists, updateLibrarySongs, useLibrarySongs } from './studioQueries';

/**
 * The songs being made, as cards in the list. A card follows its engine job
 * and, when the job is done, hands its row to the song the job made: the row
 * keeps its React key and its place and only changes what it shows (the view
 * key of TanStack DB's temporary ids), so nothing closes and reopens.
 */

const activeJobsKey = ['music', 'jobs'] as const;
const endedJobsKey = ['music', 'jobs', 'ended'] as const;
const ENDED_PREFIX = 'ended_';
const POLL_MS = 1_500;
const generationPauseKey = ['music', 'generation', 'pause'] as const;
const NO_SONGS: Song[] = [];

const STAGE_LABEL: Record<YueProgress['stage'], string> = {
  score: 'stageScore',
  semantic: 'stageSemanticProgress',
  acoustic: 'stageAcoustic',
  decode: 'stageDecode',
  transcribe: 'stageTranscribe',
};

type Notify = (message: string, type: 'success' | 'error' | 'info') => void;
type JobResponse = YueJob & { error?: string };
type FlashPreview = ReturnType<typeof createFlashPreview>;
type PreviewSubmission = { controller: FlashPreview; token: number; started: boolean };

function notifyJobFailure(job: JobResponse, language: Parameters<typeof songErrorText>[1], fallback: string, notify: Notify) {
  const message = songErrorText(job, language, fallback);
  const detail = job.error || job.message;
  if (detail && detail !== message) {
    const action: ToastAction = { label: serviceErrorStrings[language].failureReason_technical, detail };
    window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message, type: 'error', action } }));
  } else notify(message, 'error');
}


interface GenerationOptions {
  /** The engine is up; before that there are no jobs to follow. */
  enabled: boolean;
  notify: Notify;
  /** A card became the songs its job made, the first of them in its row. */
  onFinished: (cardId: string, songs: Song[]) => void;
  /** Fired once only after the job completes with songs, not on partial tracks or failures. */
  onCompleted?: (jobId: string, songs: Song[]) => void;
}

interface CardFields {
  title: string;
  style?: string;
  lyrics?: string;
  jobId?: string;
  engineId?: string;
  generationParams?: Song['generationParams'];
  createdAt?: Date;
  /** The playlist the songs go into. */
  playlistId?: string;
}

/** A note written on a song while it is still being made, by its card's id: the finished songs take it. */
export const pendingNotes = new Map<string, string>();

/** Hands a card's note to the songs its job made, once: the job's answer and the library's refresh may both bring them. */
function takePendingNote(cardId: string, made: Song[], onError: (message: string) => void): string | undefined {
  const note = pendingNotes.get(cardId)?.trim();
  pendingNotes.delete(cardId);
  if (!note || made.length === 0) return undefined;
  const ids = new Set(made.map(song => song.id));
  for (const song of made) saveGenerationSongNote(song.id, note).catch((error: Error) => onError(error.message));
  updateLibrarySongs(songs => songs.map(song => (ids.has(song.id) ? { ...song, note } : song)));
  return note;
}

function card(id: string, fields: CardFields): Song {
  const direct = fields.engineId === 'openrouter' || fields.engineId === 'audio.cpp';
  return {
    id,
    jobId: fields.jobId,
    ditModel: fields.engineId,
    generationParams: fields.generationParams,
    playlistId: fields.playlistId,
    title: fields.title,
    style: fields.style ?? '',
    lyrics: fields.lyrics ?? '',
    coverUrl: '',
    duration: '--:--',
    createdAt: fields.createdAt ?? new Date(),
    isGenerating: true,
    stage: direct ? 'stageGeneratingTrack' : 'stageWaitingInQueue',
    tags: fields.engineId === 'openrouter' ? ['OpenRouter'] : fields.engineId === 'audio.cpp' ? ['audio.cpp']
      : fields.engineId === 'hotstep' ? ['HOT-Step'] : fields.engineId === 'acemusic-cpp' ? ['acemusic.cpp']
      : fields.engineId === 'recipe-v1' ? [] : ['yue2'],
  };
}

/** The progress stream belongs to the local engine and carries no job IDs. */
export function followsLocalProgress(entry: Song): boolean {
  return Boolean(entry.isGenerating && entry.jobId && entry.ditModel === 'yue2-cpp' && !entry.jobId.startsWith('signed-'));
}

export function isVevoJobSettings(settings: Song['generationParams']): boolean {
  const source = settings?.music_source as YueRequest['music_source'];
  return (source?.kind === 'audio_cpp' && source.model === 'vevo2')
    || settings?.model === 'vevo2' || settings?.profile_id === 'vevo2' || Boolean(settings?.vevo2);
}

function withJobStatus(entry: Song, job: YueJob): Song {
  const settings = job.generation_settings;
  const needsRecipe = settings?.recipe && !entry.generationParams?.recipe;
  const needsVevo = isVevoJobSettings(settings) && !isVevoJobSettings(entry.generationParams);
  const needsSettings = needsRecipe || needsVevo;
  const current = needsSettings || (job.engine_id && entry.ditModel !== job.engine_id)
    ? { ...entry, ditModel: job.engine_id || entry.ditModel, ...(needsSettings ? { generationParams: settings } : {}) }
    : entry;
  if (followsLocalProgress(current)) return current;
  if (job.status !== 'queued' && job.status !== 'running') return current;
  if (current.stage === 'stageStopping') return current;
  let stage = job.status === 'queued' ? 'stageWaitingInQueue' : 'stageGeneratingTrack';
  if (job.status === 'running' && job.engine_id === 'audio.cpp') {
    if (job.phase === 'preparing') stage = 'stageStartingTrack';
    if (job.phase === 'encoding') stage = 'stageEncodingTrack';
  } else if (job.status === 'running') {
    if (job.phase === 'preparing') stage = 'stagePlanningTrack';
    if (job.phase === 'synthesizing') stage = 'stageRenderingTrack';
  }
  if (job.status === 'running' && job.phase === 'extracting_vocals') stage = 'stageExtractingVocals';
  const parameters = job.generation_settings?.parameters as YueRequest['parameters'];
  const streaming = job.status === 'running' && Boolean(job.generation_settings?.recipe) && parameters?.stream === true;
  return current.stage === stage && current.stageDetail === undefined && current.progress === undefined && Boolean(current.streaming) === streaming
    ? current : { ...current, stage, stageDetail: undefined, progress: undefined, streaming };
}

/** The tracks a job makes: its songs times the variations of each. */
function tracksOf(job: YueJob): number {
  const of = (key: string) => Math.max(1, Number(job.generation_settings?.[key]) || 1);
  return of('lm_batch_size') * of('synth_batch_size');
}

function tracksAsked(job: YueJob): number {
  return Math.max(job.tracks_asked ?? 0, tracksOf(job));
}

function uniqueTracks(entries: NonNullable<YueJob['songs']>) {
  return [...new Map(entries.map(entry => [entry.song.id, entry])).values()];
}

function producedTracks(job: YueJob) {
  return uniqueTracks(job.songs?.length ? job.songs : job.song ? [job.song] : []);
}

/** The rows a job's cards are drawn in, top to bottom: one a track, the first of them the card the request began as. */
export function rowsFor(first: string, tracks: number): string[] {
  return Array.from({ length: tracks }, (_, index) => (index === 0 ? first : `${first}~${index + 1}`));
}

/** The row a song took: `made` are its job's songs in the library, newest first, and the first song a job finished
 *  took its lowest card, the last one the card on top. */
export function rowTaken(rows: string[], made: Song[], song: Song): string | undefined {
  return rows[rows.length - (made.length - made.indexOf(song))];
}

/** The cards still waiting for a song: a job keeps a card for each track the library does not hold yet, its lower
 *  cards leaving first, so a finished song takes the row of the card under which nothing moves. */
export function stillWaiting(cards: Song[], madeOf: ReadonlyMap<string, Song[]>, rowsOfJob: ReadonlyMap<string, string[]>): Song[] {
  const kept = new Map<string, number>();
  return cards.filter(entry => {
    if (!entry.jobId) return true;
    const left = (rowsOfJob.get(entry.jobId)?.length ?? 1) - (madeOf.get(entry.jobId)?.length ?? 0);
    const seen = kept.get(entry.jobId) ?? 0;
    kept.set(entry.jobId, seen + 1);
    return seen < left;
  });
}

/** `made` with the songs `known` held before and the library lists no longer, each job's newest first: a song deleted
 *  while its job still runs keeps its place among the job's songs, so the job's cards and rows do not shift. */
export function keepingDeleted(made: Map<string, Song[]>, known: ReadonlyMap<string, Song[]>): Map<string, Song[]> {
  for (const [job, before] of known) {
    const there = made.get(job) ?? [];
    const gone = before.filter(song => !there.some(entry => entry.id === song.id));
    if (gone.length > 0) made.set(job, [...there, ...gone].sort((a, b) => (a.id < b.id ? 1 : -1)));
  }
  return made;
}

class QueueHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The job may have finished while the stop request was in flight. */
async function stopJob(jobId: string): Promise<YueJob> {
  const response = await fetch(`/v1/music/jobs/${encodeURIComponent(jobId)}`, { method: 'POST' });
  if (!response.ok) throw new QueueHttpError(`The engine did not stop the job (${response.status})`, response.status);
  return response.json();
}

/** "Without stopping" sends the same request again: one that failed would fail on every round. */
function generationFailed(): void {
  window.dispatchEvent(new CustomEvent('yue:generation-failed'));
}

/** Removes a stopped or failed job for good; a job still running is left (409). */
async function removeEnded(jobId: string): Promise<void> {
  try {
    const response = await fetch(`/v1/music/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
    // 404: the service no longer has it, which is what removing asked for
    if (!response.ok && response.status !== 404) throw new QueueHttpError(`The song could not be removed: HTTP ${response.status}`, response.status);
  } finally {
    void queryClient.invalidateQueries({ queryKey: endedJobsKey });
  }
}

export function useGenerations({ enabled, notify, onFinished, onCompleted }: GenerationOptions) {
  const { t, language } = useI18n();
  const client = useQueryClient();
  const [cards, setCards] = useState<Song[]>([]);
  const [generationPauseBusy, setGenerationPauseBusy] = useState(false);
  // Only the studio-owned YuE2 process can pause. Native sidecars, cloud jobs
  // and requests awaiting an id must not show a pause action.
  const canPauseGeneration = cards.some(followsLocalProgress);
  const pauseState = useQuery({
    queryKey: generationPauseKey,
    queryFn: () => readJson<{ paused: boolean }>('/v1/music/generation/pause'),
    enabled,
    refetchInterval: query => canPauseGeneration || query.state.data?.paused ? POLL_MS : false,
  });
  const generationPaused = pauseState.data?.paused === true;
  // job -> the rows its cards were drawn in, top to bottom; kept after the cards are gone, so the
  // songs that took the rows keep them
  const [rowsOfJob, setRowsOfJob] = useState<ReadonlyMap<string, string[]>>(() => new Map());
  const library = useLibrarySongs().data ?? NO_SONGS;
  const settling = useRef(new Set<string>());
  // jobs this window stopped: a read of the running jobs sent before the stop
  // landed still lists them, and they must not come back as cards
  const stopped = useRef(new Set<string>());
  const stopOnAcceptance = useRef(new Set<string>());
  const pendingPreviews = useRef(new Map<string, PreviewSubmission>());
  const jobPreviews = useRef(new Map<string, PreviewSubmission>());
  const endPreview = useCallback((jobId: string, failed: boolean) => {
    const preview = jobPreviews.current.get(jobId);
    if (!preview) return;
    jobPreviews.current.delete(jobId);
    preview.controller.finish(jobId, failed, preview.token);
  }, []);
  const observePreview = useCallback((job: YueJob) => {
    const preview = jobPreviews.current.get(job.id);
    if (!preview) return;
    if (job.status === 'running' && !preview.started) {
      preview.started = true;
      preview.controller.start(preview.token, job.id);
    } else if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      endPreview(job.id, job.status !== 'completed' || (!job.songs?.length && !job.song));
    }
  }, [endPreview]);
  const dropPreview = useCallback((cardId: string) => {
    const preview = pendingPreviews.current.get(cardId);
    if (!preview) return;
    pendingPreviews.current.delete(cardId);
    preview.controller.stop(preview.token);
  }, []);
  useEffect(() => {
    const pending = pendingPreviews.current;
    const active = jobPreviews.current;
    return () => {
      for (const id of pending.keys()) dropPreview(id);
      for (const id of active.keys()) endPreview(id, true);
    };
  }, [dropPreview, endPreview]);
  const cardsNow = useRef(cards);
  useEffect(() => {
    cardsNow.current = cards;
  }, [cards]);

  // the songs each job made, newest first as the library lists them. A song deleted while this window is open keeps
  // its place among them: a job's cards and rows count every song it handed over, not only the ones still there.
  const handed = useRef(new Map<string, Song[]>());
  const madeOf = useMemo(() => {
    const made = new Map<string, Song[]>();
    for (const song of library) {
      if (!song.madeByJob) continue;
      const songs = made.get(song.madeByJob);
      if (songs) songs.push(song);
      else made.set(song.madeByJob, [song]);
    }
    handed.current = keepingDeleted(made, handed.current);
    return handed.current;
  }, [library]);

  // a card stays until the library holds its song, so its row is never empty
  const waiting = useMemo(() => stillWaiting(cards, madeOf, rowsOfJob), [cards, madeOf, rowsOfJob]);
  const following = new Set(cards.filter(entry => entry.jobId && entry.isGenerating).map(entry => entry.jobId)).size;
  // A batch is one job, not one job per track; pending submissions also occupy a queue slot.
  const activeJobCount = new Set(cards.filter(entry => entry.isGenerating).map(entry => entry.jobId ?? entry.id)).size;

  const noteError = useEffectEvent((message: string) => notify(`${t('songNote')}: ${message}`, 'error'));
  // The service files each take as it imports it, so the library usually
  // shows a job's first song while the job still reads as running: its card
  // leaves the list then, and is finished from here once the job's answer is read.
  const leftEarly = useRef(new Map<string, Song>());
  const finishedJobs = useRef(new Set<string>());

  // the cards take the service's time for their job: a window on another
  // computer has another clock, and the cards are ordered by this time. A job
  // of several tracks gets a card for each, under the one the request began as.
  const follow = useCallback((cardId: string, job: YueJob) => {
    const rows = rowsFor(cardId, tracksOf(job));
    setCards(prev => prev.flatMap(entry => (entry.id === cardId ? rows.map(id => withJobStatus({ ...entry, id, jobId: job.id, createdAt: new Date(job.submitted_at) }, job)) : [entry])));
    setRowsOfJob(prev => (prev.has(job.id) ? prev : new Map(prev).set(job.id, rows)));
  }, []);

  const remove = useCallback((cardId: string) => {
    setCards(prev => prev.filter(entry => entry.id !== cardId));
  }, []);

  /** Takes every card of a job away, or the one card of a request that has no job yet. */
  const removeCards = useCallback((of: Song) => {
    setCards(prev => prev.filter(entry => (of.jobId ? entry.jobId !== of.jobId : entry.id !== of.id)));
  }, []);

  // One read of the running jobs for all cards, while any is running. It goes
  // on in a hidden window: "without stopping" sends the next song from there.
  const jobs = useQuery({
    queryKey: activeJobsKey,
    queryFn: () => readJson<YueJob[]>('/v1/music/jobs'),
    enabled,
    refetchInterval: query => (following > 0 || jobPreviews.current.size > 0 || (query.state.data?.length ?? 0) > 0 ? POLL_MS : false),
    refetchIntervalInBackground: true,
  });

  // A job of several songs hands each one over as it is finished: it joins the library, and its playlist, while the
  // rest are still made.
  const takenEarly = useRef(new Set<string>());
  const announcedEarly = useRef(new Set<string>());
  const publishPartial = (job: YueJob, entries: ReturnType<typeof producedTracks>) => {
    const made = entries.filter(entry => !takenEarly.current.has(entry.song.id)).map(entry => mapNativeLibrarySong(entry.song));
    if (made.length === 0) return false;
    made.forEach(song => takenEarly.current.add(song.id));
    updateLibrarySongs(songs => [...made.filter(song => !songs.some(entry => entry.id === song.id)), ...songs]);
    if (job.playlist_id) {
      const into = job.playlist_id;
      updateLibraryPlaylists(lists => lists.map(list => (list.id === into
        ? { ...list, songIds: [...(list.songIds ?? []), ...made.map(song => song.id).filter(id => !(list.songIds ?? []).includes(id))] }
        : list)));
      playlistsChanged();
    }
    return true;
  };

  const takeEarly = useEffectEvent((running: YueJob[]) => {
    for (const job of running) {
      if (job.status !== 'running' || finishedJobs.current.has(job.id) || !publishPartial(job, uniqueTracks(job.songs ?? []))) continue;
      if (!announcedEarly.current.has(job.id)) {
        announcedEarly.current.add(job.id);
        notify(t('trackReady'), 'success');
      }
    }
  });
  useEffect(() => {
    if (jobs.data) takeEarly(jobs.data);
  }, [jobs.data]);

  // Jobs that ended without a song stay as cards, across restarts, until removed.
  const ended = useQuery({
    queryKey: endedJobsKey,
    queryFn: () => readJson<JobResponse[]>('/v1/music/jobs/ended'),
    enabled,
    staleTime: Infinity,
  });
  const endedCards = useMemo(() => {
    const shown = new Set(cards.flatMap(entry => (entry.jobId ? [entry.jobId] : [])));
    return (ended.data ?? []).filter(job => !shown.has(job.id)).map(job => ({
      ...card(`${ENDED_PREFIX}${job.id}`, {
        title: job.title || t('generating'),
        style: job.style,
        lyrics: job.lyrics,
        createdAt: new Date(job.submitted_at),
        playlistId: job.playlist_id,
      }),
      isGenerating: false,
      stage: job.status === 'failed' ? 'failed' : 'cancelled',
      failure: job.status === 'failed' ? songErrorText(job, language, t('generationFailed')) : t('generationStopped'),
      failureDetail: job.status === 'failed' ? job.error || job.message : undefined,
      failureCode: job.code,
    }));
  }, [ended.data, cards, t, language]);

  const finish = useEffectEvent((finished: Song, job: YueJob) => {
    finishedJobs.current.add(job.id);
    const wasAnnounced = announcedEarly.current.delete(job.id);
    // newest first, as the library lists them, so the first takes the row
    const made = producedTracks(job)
      .map(entry => mapNativeLibrarySong(entry.song))
      .sort((a, b) => (a.id < b.id ? 1 : -1));
    if (made.length === 0) {
      removeCards(finished);
      generationFailed();
      notifyJobFailure(job, language, t('generationFailed'), notify);
      return;
    }
    // a song the job handed over earlier and the person has deleted since is not brought back
    const deleted = new Set((handed.current.get(job.id) ?? []).filter(song => !library.some(entry => entry.id === song.id)).map(song => song.id));
    const remaining = made.filter(song => !deleted.has(song.id));
    const note = takePendingNote(finished.id, remaining, noteError);
    const kept = note ? remaining.map(song => ({ ...song, note })) : remaining;
    updateLibrarySongs(songs => [...kept.filter(song => !songs.some(entry => entry.id === song.id)), ...songs]);
    if (job.playlist_id) {
      // the songs are in their playlist at once, so a list showing it keeps their row
      const into = job.playlist_id;
      updateLibraryPlaylists(lists => lists.map(list => (list.id === into
        ? { ...list, songIds: [...(list.songIds ?? []), ...kept.map(song => song.id).filter(id => !(list.songIds ?? []).includes(id))] }
        : list)));
      playlistsChanged();
    }
    if (kept.length > 0) {
      onFinished(finished.id, kept);
      onCompleted?.(job.id, kept);
    }
    const asked = tracksAsked(job);
    if (made.length < asked) {
      const ready = t(`tracksReady_${new Intl.PluralRules(language).select(made.length)}` as TranslationKey).replace('{count}', String(made.length));
      notify(`${ready} (${made.length}/${asked})`, 'info');
    } else if (made.length > 1) {
      notify(t(`tracksReady_${new Intl.PluralRules(language).select(made.length)}` as TranslationKey).replace('{count}', String(made.length)), 'success');
    } else if (!wasAnnounced) {
      notify(t('trackReady'), 'success');
    }
  });

  const settle = useEffectEvent(async (running: Song) => {
    const jobId = running.jobId;
    if (!jobId || settling.current.has(jobId) || finishedJobs.current.has(jobId)) return;
    settling.current.add(jobId);
    try {
      const job = await readJson<YueJob>(`/v1/music/jobs/${encodeURIComponent(jobId)}`);
      observePreview(job);
      if (job.status === 'completed') {
        leftEarly.current.delete(jobId);
        finish(running, job);
      } else if (job.status === 'failed' || job.status === 'cancelled') {
        leftEarly.current.delete(jobId);
        announcedEarly.current.delete(jobId);
        publishPartial(job, producedTracks(job));
        // the cards leave with the running jobs and one comes back from the ended ones
        removeCards(running);
        void queryClient.invalidateQueries({ queryKey: endedJobsKey });
        if (job.status === 'failed') {
          generationFailed();
          notifyJobFailure(job, language, t('generationFailed'), notify);
        } else notify(t('generationStopped'), 'info');
      }
      // still queued or running: the list was read before this job was sent
      // an ended song can bring the hub's next step, and the hub's asks wait for no song to run
      if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') hubStateChanged();
    } catch (error) {
      endPreview(jobId, true);
      leftEarly.current.delete(jobId);
      removeCards(running);
      console.error('[ERROR] Could not read the generation result:', error);
      notify(failureStrings[language].songs, 'error');
    } finally {
      settling.current.delete(jobId);
    }
  });

  useEffect(() => {
    if (waiting.length === cards.length) return;
    const staying = new Set(waiting.flatMap(entry => (entry.jobId ? [entry.jobId] : [])));
    for (const entry of cards) {
      const id = entry.jobId;
      if (!id || !entry.isGenerating || staying.has(id) || finishedJobs.current.has(id)) continue;
      leftEarly.current.set(id, entry);
      // A late acknowledgement can lose its last card without a new list update.
      if (jobPreviews.current.has(id) && !jobs.data?.some(job => job.id === id)) void settle(entry);
    }
    setCards(prev => stillWaiting(prev, madeOf, rowsOfJob));
  }, [waiting, cards, madeOf, rowsOfJob, jobs.data]);

  const reconcile = useEffectEvent((listed: YueJob[]) => {
    for (const job of listed) observePreview(job);
    const running = new Map(listed.map(job => [job.id, job]));
    // an agent's jobs, and the ones sent before this window was opened
    const shown = new Set([...cards, ...leftEarly.current.values()].flatMap(entry => (entry.jobId ? [entry.id, entry.jobId] : [entry.id])));
    const fresh = listed.filter(job => !shown.has(job.id) && !(job.client_ref && shown.has(job.client_ref)) && !stopped.current.has(job.id));
    if (fresh.length > 0) {
      setCards(prev => [
        ...fresh.flatMap(job => rowsFor(`restored_${job.id}`, tracksOf(job)).map(id => withJobStatus(card(id, {
          title: job.title || t('generating'),
          style: job.style,
          lyrics: job.lyrics,
          jobId: job.id,
          engineId: job.engine_id,
          createdAt: new Date(job.submitted_at),
          playlistId: job.playlist_id,
        }), job))),
        ...prev,
      ]);
      setRowsOfJob(prev => {
        const next = new Map(prev);
        for (const job of fresh) next.set(job.id, rowsFor(`restored_${job.id}`, tracksOf(job)));
        return next;
      });
    }
    setCards(prev => {
      const next = prev.map(entry => {
        const job = entry.isGenerating && entry.jobId ? running.get(entry.jobId) : undefined;
        if (!job) return entry;
        const current = withJobStatus(entry, job);
        return job.card_memory_short && !current.memoryShort ? { ...current, memoryShort: true } : current;
      });
      return next.some((entry, index) => entry !== prev[index]) ? next : prev;
    });
    // a job that left the list finished, failed or was stopped elsewhere
    for (const entry of [...waiting, ...leftEarly.current.values()]) {
      if (entry.jobId && entry.isGenerating && !running.has(entry.jobId)) void settle(entry);
    }
  });

  useEffect(() => {
    if (jobs.data) reconcile(jobs.data);
  }, [jobs.data, jobs.dataUpdatedAt]);

  useEffect(() => {
    if (!jobs.isError) return;
    for (const id of jobPreviews.current.keys()) endPreview(id, true);
  }, [jobs.isError, jobs.errorUpdateCount, endPreview]);

  // The engine renders one job at a time in the order they came, so the
  // oldest running card is the one its progress belongs to.
  const making = waiting.some(followsLocalProgress);
  const stageClock = useRef<StageClock | null>(null);
  useEffect(() => {
    if (!making) return;
    return followEngineProgress(progress => {
      if (!progress || progress.stage === 'transcribe') return;
      const stage = Object.hasOwn(STAGE_LABEL, progress.stage) ? STAGE_LABEL[progress.stage] : 'stageGeneratingTrack';
      const detail = stageDetail(progress.detail, progress.stage, stageClock, Date.now(), language);
      setCards(prev => {
        const running = prev.filter(followsLocalProgress);
        if (running.length === 0) return prev;
        // of a job's cards the lowest one shows the work: the song being made takes that card's row
        const active = running.reduce((oldest, entry) => (entry.createdAt <= oldest.createdAt ? entry : oldest));
        return prev.map(entry => {
          if (!followsLocalProgress(entry)) return entry;
          if (entry.id === active.id) {
            return entry.progress === progress.fraction && entry.stage === stage && entry.stageDetail === detail ? entry : { ...entry, progress: progress.fraction, stage, stageDetail: detail };
          }
          return !entry.progress && entry.stage === 'stageWaitingInQueue' ? entry : { ...entry, progress: 0, stage: 'stageWaitingInQueue', stageDetail: undefined };
        });
      });
    });
  }, [making, language]);

  const queueError = useCallback((error: unknown) => {
    console.error('[ERROR] Could not update the generation queue:', error);
    const words = serviceErrorStrings[language];
    const text = error instanceof QueueHttpError
      ? `${words.queueChangeFailed} ${words.failureReason_httpStatus.replace('{status}', String(error.status))}`
      : words.queueChangeFailed;
    notify(text, 'error');
  }, [language, notify]);

  const cancel = useCallback(async (jobId: string) => {
    endPreview(jobId, true);
    try {
      const job = await stopJob(jobId);
      if (job.status !== 'cancelled') {
        setCards(prev => prev.map(entry => entry.isGenerating && entry.jobId === jobId
          ? { ...entry, stage: 'stageStopping', stageDetail: undefined, progress: undefined } : entry));
        void queryClient.invalidateQueries({ queryKey: activeJobsKey });
        return;
      }
    } catch (error) {
      queueError(error);
      return;
    }
    stopped.current.add(jobId);
    announcedEarly.current.delete(jobId);
    // a stopped job of several tracks is one stopped card: the tracks it finished are songs already
    setCards(prev => {
      let marked = false;
      return prev.flatMap(entry => {
        if (entry.jobId !== jobId) return [entry];
        if (marked) return [];
        marked = true;
        return [{ ...entry, isGenerating: false, stage: 'cancelled', stageDetail: undefined, progress: undefined }];
      });
    });
  }, [queueError, endPreview]);

  const reportRejection = useCallback((operation: 'submit' | 'retry', status: number, job: JobResponse | null) => {
    const words = serviceErrorStrings[language];
    const summary = words.engineRejectedRequest.replace('{status}', String(status));
    const message = songErrorText(job, language, summary);
    const detail = job?.error || job?.message;
    const code = typeof job?.code === 'string' && /^[a-z][a-z0-9_]*$/.test(job.code) ? job.code : undefined;
    console.error('[ERROR] Generation request rejected:', { operation, status, code });
    if (!detail || detail === message) {
      notify(message, 'error');
      return;
    }
    const action: ToastAction = { label: words.failureReason_technical, detail };
    window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message, type: 'error', action } }));
  }, [language, notify]);

  const generate = useCallback(async (request: YueRequest, preview?: FlashPreview) => {
    const id = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
    const source = request.music_source;
    const engineId = source?.kind === 'audio_cpp' ? 'audio.cpp'
      : source?.kind === 'openrouter' ? 'openrouter'
      : source?.kind === 'native' || source?.kind === 'signed' ? source.engine : 'yue2-cpp';
    const generationParams = source?.kind === 'audio_cpp' && source.model === 'vevo2' ? { music_source: source } : undefined;
    setCards(prev => [card(id, { title: request.title?.trim() || t('generating'), style: request.style, lyrics: request.lyrics, playlistId: request.playlist_id, engineId, generationParams }), ...prev]);
    try {
      if (preview && request.parameters?.stream === true) {
        const token = preview.arm();
        if (token !== null) pendingPreviews.current.set(id, { controller: preview, token, started: false });
      }
      const response = await fetch('/v1/music/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, client_ref: id }),
      });
      const job = (await response.json().catch(() => null)) as JobResponse | null;
      const submission = pendingPreviews.current.get(id);
      if (submission && job?.id) {
        pendingPreviews.current.delete(id);
        if (!response.ok || stopOnAcceptance.current.has(id) || stopped.current.has(job.id)) {
          submission.controller.finish(job.id, true, submission.token);
        } else {
          jobPreviews.current.set(job.id, submission);
          observePreview(job);
          if (job.status === 'queued') {
            const listed = client.getQueryData<YueJob[]>(activeJobsKey)?.find(entry => entry.id === job.id);
            if (listed) observePreview(listed);
          }
        }
      }
      if (!response.ok || !job || job.status === 'failed') {
        remove(id);
        generationFailed();
        reportRejection('submit', response.status, job);
        return;
      }
      follow(id, job);
      if (stopOnAcceptance.current.delete(id)) {
        await cancel(job.id);
        return;
      }
      if (job.tracks_asked && job.tracks_asked > tracksOf(job)) notify(t('tracksForCardHint').replace('{asked}', String(job.tracks_asked)), 'info');
      if (job.laid) {
        notify(t('scoreLaidToast').replace('{seconds}', String(Math.round(job.laid.seconds))), 'info');
        const crowded = job.laid.crowded;
        if (crowded) notify(crowded.ratio > 1 ? t('scoreCrowdedNotes').replace('{ratio}', crowded.ratio.toFixed(1)) : t('scoreCrowdedWords'), 'info');
      }
    } catch (error) {
      remove(id);
      generationFailed();
      console.error('[ERROR] Could not start generation:', error);
      notify(request.controlfoley_video ? serviceErrorStrings[language].foleyGenerateFailed : t('generationFailed'), 'error');
    }
    finally {
      dropPreview(id);
      stopOnAcceptance.current.delete(id);
    }
  }, [follow, remove, notify, t, language, cancel, reportRejection, dropPreview, endPreview, observePreview, client]);

  /** Freeze or thaw the owned engine process; the same generation state is retained. */
  const setPaused = useCallback(async (paused: boolean) => {
    setGenerationPauseBusy(true);
    try {
      const response = await fetch('/v1/music/generation/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paused }),
      });
      const result = (await response.json().catch(() => null)) as { paused?: boolean; error?: string } | null;
      if (!response.ok || typeof result?.paused !== 'boolean') throw new Error(result?.error || `Could not ${paused ? 'pause' : 'resume'} generation (HTTP ${response.status})`);
      queryClient.setQueryData(generationPauseKey, { paused: result.paused });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setGenerationPauseBusy(false);
    }
  }, [notify]);

  /** A job sent from elsewhere in this window (a re-render) gets its card. */
  const track = useCallback((jobId: string, fields: CardFields) => {
    const id = `replay_${jobId}`;
    setCards(prev => (prev.some(entry => entry.jobId === jobId)
      ? prev.map(entry => (entry.jobId === jobId ? { ...entry, title: fields.title, style: fields.style ?? entry.style, lyrics: fields.lyrics ?? entry.lyrics } : entry))
      : [card(id, { ...fields, jobId }), ...prev]));
    setRowsOfJob(prev => (prev.has(jobId) ? prev : new Map(prev).set(jobId, [id])));
  }, []);

  /** Drops a cancelled card, stopping its job if it still runs. */
  const paidAction = useCallback(async (key: string, action: 'recover' | 'wav' | 'discard') => {
    const id = key.startsWith(ENDED_PREFIX) ? key.slice(ENDED_PREFIX.length) : key;
    if (!id.startsWith('openrouter-')) return;
    const path = '/v1/music/jobs/' + encodeURIComponent(id);
    try {
      if (action === 'wav') {
        const { saveFile } = await import('./saveFile');
        if (await saveFile(id + '.wav', { url: path + '/saved-audio' }) === 'failed') throw new Error('WAV');
        return;
      }
      if (action === 'discard') {
        const response = await fetch(path + '?discard_audio=true', { method: 'DELETE' });
        if (!response.ok && response.status !== 404) throw new Error('HTTP ' + response.status);
        return;
      }
      const response = await fetch(path + '/recover', { method: 'POST' });
      const body = await response.json() as JobResponse;
      if (!response.ok || body.id !== id || body.status !== 'completed' || !body.song) {
        throw new Error(body.error || body.message || 'HTTP ' + response.status);
      }
      const saved = mapNativeLibrarySong(body.song.song);
      updateLibrarySongs(rows => rows.some(row => row.id === saved.id) ? rows : [saved, ...rows]);
      if (body.playlist_id) playlistsChanged();
      notify(t('trackReady'), 'success');
    } catch (error) {
      notify(paidCopy[language].failed + ': ' + (error instanceof Error ? error.message : String(error)), 'error');
    } finally {
      void queryClient.invalidateQueries({ queryKey: endedJobsKey });
    }
  }, [language, notify, t]);

  const reset = useCallback(async (key: string) => {
    if (key.startsWith(ENDED_PREFIX)) {
      await removeEnded(key.slice(ENDED_PREFIX.length)).catch(queueError);
      return;
    }
    const target = cardsNow.current.find(entry => entry.jobId === key || entry.id === key);
    if (!target) return;
    if (target.jobId) endPreview(target.jobId, true);
    else dropPreview(target.id);
    if (target.jobId) stopped.current.add(target.jobId);
    removeCards(target);
    if (target.jobId && target.isGenerating) {
      try {
        await stopJob(target.jobId);
      } catch (error) {
        queueError(error);
      }
    }
    if (target.jobId) await removeEnded(target.jobId).catch(queueError);
  }, [removeCards, queueError, dropPreview, endPreview]);

  /** A song whose score could not be written made again with its LoRA at 1.0 on Composition (the service keeps the
   * request); the failed card goes once the new song is on its way. */
  const scoreAgain = useCallback(async (key: string, how: 'score-strength' | 'again' = 'score-strength') => {
    const jobId = key.startsWith(ENDED_PREFIX) ? key.slice(ENDED_PREFIX.length) : key;
    try {
      const response = await fetch(`/v1/music/jobs/${encodeURIComponent(jobId)}/${how}`, { method: 'POST' });
      const body = (await response.json().catch(() => null)) as JobResponse | null;
      if (!response.ok || body?.status === 'failed') {
        reportRejection('retry', response.status, body);
        return;
      }
      await removeEnded(jobId);
      void queryClient.invalidateQueries({ queryKey: activeJobsKey });
    } catch (error) {
      console.error('[ERROR] Could not generate the song again:', error);
      notify(failureStrings[language].replay, 'error');
    }
  }, [notify, language, reportRejection]);

  /**
   * Stops the songs this window is making. With `everything` it stops every
   * job of the service: another window's, an agent's, ones sent before this
   * window was opened.
   */
  const cancelAll = useCallback(async (everything = false) => {
    // "without stopping" would send the form again the moment the queue empties
    window.dispatchEvent(new CustomEvent('yue:cancel-all'));
    for (const id of pendingPreviews.current.keys()) dropPreview(id);
    for (const id of jobPreviews.current.keys()) endPreview(id, true);
    const making = cardsNow.current.filter(entry => entry.isGenerating);
    const mine = making.flatMap(entry => (entry.jobId ? [entry.jobId] : []));
    const marks = new Set(making.map(entry => entry.id));
    for (const entry of making) {
      if (!entry.jobId) stopOnAcceptance.current.add(entry.id);
    }
    // The service's list: a request whose answer is still on its way back has
    // no job id here, but the service knows it by this window's mark.
    let listed: YueJob[] = [];
    try {
      listed = await readJson<YueJob[]>('/v1/music/jobs');
    } catch (error) {
      queueError(error);
    }
    const ours = listed.filter(job => everything || (job.client_ref && marks.has(job.client_ref)));
    const ids = [...new Set([...mine, ...ours.map(job => job.id)])];
    await Promise.all(ids.map(cancel));
    void queryClient.invalidateQueries({ queryKey: activeJobsKey });
  }, [cancel, queueError, dropPreview, endPreview]);

  // The list for the create page: the cards, then the library; a song of a
  // job is drawn in the row of the card it took the place of. The first song
  // a job finishes takes its lowest card, the last one the card on top.
  const keyed = useMemo(() => library.map(song => {
    const rows = song.madeByJob ? rowsOfJob.get(song.madeByJob) : undefined;
    const made = song.madeByJob ? madeOf.get(song.madeByJob) : undefined;
    if (!rows || !made) return song;
    const row = rowTaken(rows, made, song);
    return row ? { ...song, viewKey: row } : song;
  }), [library, madeOf, rowsOfJob]);
  const songs = useMemo(() => (waiting.length || endedCards.length ? [...waiting, ...endedCards, ...keyed] : keyed), [waiting, endedCards, keyed]);

  return {
    songs,
    activeJobCount,
    canPauseGeneration,
    queueBusy: cards.some(entry => entry.isGenerating) || (jobs.data?.length ?? 0) > 0,
    isGenerating: waiting.some(entry => entry.isGenerating),
    generationPaused,
    generationPauseBusy,
    setPaused,
    generate,
    track,
    cancel,
    reset,
    paidAction,
    scoreAgain,
    cancelAll,
  };
}

if (typeof window !== 'undefined') {
  // an agent's job, or one sent before a reload, is read at once
  window.addEventListener('studio:jobs-changed', () => {
    void queryClient.invalidateQueries({ queryKey: activeJobsKey });
    void queryClient.invalidateQueries({ queryKey: endedJobsKey });
  });
}
