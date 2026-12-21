import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from '../kit/ErrorNote';
import { poll } from '../../services/poll';
import { readOk, readStatus, sameFailure, statusFailure } from '../../services/toolStatus';
import { Download, Loader2, Music, PencilLine, Piano, Play, Square, Trash2 } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { saveFile } from '../../services/saveFile';
import { apiUrl } from '../../services/apiBase';
import { mapNativeLibrarySong } from '../../services/nativeLibrary';
import type { NativeLibrarySong } from '../../types';
import { MidiEditor } from './MidiEditor';
import { MidiPlayer, type HeardNote } from './MidiPlayer';
import { MuscriptorFields, muscriptorOptions, type MuscriptorDraft } from './MuscriptorFields';
import { WorkProgress } from '../WorkProgress';
import { ManualRuntimeArchive, type RuntimeArchive } from '../ManualDownloads';
import { ConfirmDialog } from '../ConfirmDialog';
import { PrimaryButton, SecondaryButton } from '../kit/Buttons';
import { Notice } from '../kit/Notice';
import { ActionReason, ActionRow, ToolCard, ToolState } from '../kit/ToolCard';
import { ToolModelPicker } from '../ToolModelPicker';
import { errorNoteStrings } from '../../i18n/errorNote';
import { toolsPageStrings } from '../../i18n/toolsPage';
import { toolResultStrings } from '../../i18n/toolResult';
import { musicSourceStrings } from '../../i18n/musicSource';
import { formatSize } from '../../services/fileSize';

/**
 * Audio to MIDI on the tools page, for the track chosen there: a song, a
 * stem, a processed take. The transcriber and its weights are optional; the
 * first transcription fetches them, or the user does beforehand.
 */

interface MidiSize {
  id: 'small' | 'medium' | 'large' | 'vocal';
  params: string;
  bytes: number;
  installed: boolean;
  missing_bytes: number;
}

interface MidiRun {
  song_id: string | null;
  size: string;
  stage: 'preparing' | 'downloading' | 'waiting_for_runtime' | 'reading' | 'transcribing' | 'done' | 'stopped';
  chunks_done: number;
  chunks_total: number;
  notes: number;
  started_ms: number;
  /** How long the run has been going by the service's clock. */
  elapsed_ms?: number;
  done: boolean;
  error: string | null;
  file: string | null;
  progress: number;
  title: string;
  /** The set this track belongs to, when several were asked for at once. */
  batch: { done: number; total: number; queued: string[]; failed: string[] } | null;
}


interface MidiStatus {
  runtime_build?: string | null;
  tool_installed: boolean;
  sizes: MidiSize[];
  default_size: MidiSize['id'];
  download: { asset_id: string; model_id?: MidiSize['id']; downloaded_bytes: number; total_bytes: number; done: boolean; waiting_for_runtime?: boolean; error: string | null; manual_archive?: RuntimeArchive | null } | null;
  run: MidiRun | null;
  license: string;
}

interface SongMidi {
  file: string;
  size: string | null;
  instruments: string[];
  notes: HeardNote[];
}

export const MidiTool: React.FC<{ songId: string; songTitle: string; recorded?: boolean }> = ({ songId, songTitle, recorded }) => {
  const { t, language } = useI18n();
  const page = toolsPageStrings[language];
  const [deleteSongId, setDeleteSongId] = useState<string | null>(null);
  const tt = t as unknown as (key: string) => string;
  const [status, setStatus] = useState<MidiStatus | null>(null);
  const statusRevision = useRef(0);
  const [size, setSize] = useState<MidiSize['id'] | null>(null);
  const [draft, setDraft] = useState<MuscriptorDraft>({});
  const [loadedMidi, setLoadedMidi] = useState<(SongMidi & { songId: string; revision: number }) | null>(null);
  const [midiReadError, setMidiReadError] = useState<Failure | null>(null);
  const [statusError, setStatusError] = useState<Failure | null>(null);
  const [removeError, setRemoveError] = useState<Failure | null>(null);
  const activeSongId = useRef<string | null>(null);
  const songMidiRequest = useRef<AbortController | null>(null);
  const songMidiRevision = useRef(0);
  const [liveNotes, setLiveNotes] = useState<HeardNote[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<Failure | null>(null);
  const [readingCover, setReadingCover] = useState(false);
  const coverRequest = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingSongId, setEditingSongId] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const run = status?.run?.song_id === songId ? status.run : null;
  const running = Boolean(run && !run.done);
  const batch = status?.run?.batch ?? null;
  const batchActive = Boolean(batch && (batch.queued.length > 0 || !status?.run?.done));
  const songMidi = loadedMidi?.songId === songId ? loadedMidi : null;
  // the track's MIDI was made with one of the models: that one stays chosen until the person picks another
  const made = status?.sizes.find(entry => entry.id === songMidi?.size)?.id;
  const chosen = size ?? made ?? status?.default_size ?? 'medium';
  const chosenSize = status?.sizes.find(entry => entry.id === chosen);

  const loadSongMidi = useCallback(async () => {
    songMidiRequest.current?.abort();
    if (!songId) return setLoadedMidi(null);
    const request = new AbortController();
    songMidiRequest.current = request;
    try {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/midi`, { signal: request.signal });
      const midi = response.status === 404 ? null : await readOk<SongMidi>(response);
      if (request.signal.aborted) return;
      setLoadedMidi(midi && { ...midi, songId, revision: ++songMidiRevision.current });
      setMidiReadError(null);
    } catch (reason) {
      if (request.signal.aborted) return;
      setLoadedMidi(previous => previous?.songId === songId ? previous : null);
      setMidiReadError(statusFailure('midiFiles', reason));
    } finally {
      if (songMidiRequest.current === request) songMidiRequest.current = null;
    }
  }, [songId]);

  useEffect(() => {
    activeSongId.current = songId;
    setDraft({});
    setLoadedMidi(null);
    setDeleteSongId(null);
    setEditingSongId(null);
    setMidiReadError(null);
    setRemoveError(null);
    void loadSongMidi();
    return () => {
      activeSongId.current = null;
      songMidiRequest.current?.abort();
    };
  }, [songId, loadSongMidi]);

  useEffect(() => {
    setCoverError(null);
    return () => coverRequest.current?.abort();
  }, [songId]);

  // the MIDI editor saved this track's MIDI
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<{ songId: string }>).detail?.songId === songId) void loadSongMidi();
    };
    window.addEventListener('yue:midi-changed', changed);
    return () => window.removeEventListener('yue:midi-changed', changed);
  }, [songId, loadSongMidi]);

  // the state, and while a run of this track is at work, the notes it has heard
  useEffect(() => {
    let alive = true;
    let lastCompletedRun: number | undefined;
    const stop = poll(async () => {
      const revision = statusRevision.current;
      try {
        const next = await readStatus<MidiStatus>('/v1/midi');
        if (!alive || revision !== statusRevision.current) return;
        setStatus(next);
        const mine = next.run?.song_id === songId ? next.run : null;
        if (mine?.done && mine.started_ms !== lastCompletedRun) {
          lastCompletedRun = mine.started_ms;
          void loadSongMidi();
        }
        if (mine && !mine.done && mine.stage === 'transcribing') {
          const body = await readStatus<{ notes: HeardNote[] }>('/v1/midi/notes');
          if (alive) setLiveNotes(body.notes);
        }
        if (alive) setStatusError(null);
      } catch (problem) {
        if (alive) setStatusError(previous => sameFailure(previous, statusFailure('toolStatus', problem)));
      }
    }, 1000);
    return () => {
      alive = false;
      stop();
    };
  }, [songId, loadSongMidi]);

  const post = async (path: string, body: object) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.error || `HTTP ${response.status}`);
      }
      statusRevision.current += 1;
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (targetSongId: string) => {
    setRemoveError(null);
    try {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(targetSongId)}/midi`, { method: 'DELETE' });
      if (!response.ok) await readOk(response);
    } catch (problem) {
      if (activeSongId.current === targetSongId) setRemoveError(statusFailure('midiRemove', problem));
      return;
    }
    if (activeSongId.current === null) return;
    setLoadedMidi(previous => previous?.songId === targetSongId ? null : previous);
    if (activeSongId.current === targetSongId) {
      setMidiReadError(null);
      void loadSongMidi();
    }
  };

  const makeSongFromNotes = async () => {
    if (!songMidi || coverRequest.current) return;
    const request = new AbortController();
    coverRequest.current = request;
    setReadingCover(true);
    setCoverError(null);
    try {
      const response = await fetch(apiUrl(`/v1/library/songs/${encodeURIComponent(songMidi.songId)}`), { signal: request.signal });
      const body = await readOk<NativeLibrarySong>(response);
      if (!request.signal.aborted) {
        const song = mapNativeLibrarySong(body);
        window.dispatchEvent(new CustomEvent('yue:cover-midi', { detail: { song } }));
      }
    } catch (reason) {
      if (!request.signal.aborted) setCoverError(statusFailure('songs', reason));
    } finally {
      coverRequest.current = null;
      setReadingCover(false);
    }
  };

  const download = status?.download && !status.download.done ? status.download : null;
  const downloadingSize = download?.model_id;
  const downloadPercent = download && download.total_bytes > 0 ? Math.round(download.downloaded_bytes / download.total_bytes * 100) : null;
  const percent = run?.stage === 'downloading' && downloadingSize === run.size
    ? downloadPercent
    : run && run.chunks_total > 0
      ? Math.round(run.progress * 100)
      : null;
  const audioUrl = songId ? apiUrl(`/v1/library/media/${encodeURIComponent(songId)}`) : undefined;
  const runtimeAvailable = status?.runtime_build !== null;
  const chosenInstalled = Boolean(status?.tool_installed && chosenSize?.installed);
  const needsInstall = Boolean(chosenSize && runtimeAvailable && !chosenInstalled);
  const missingBytes = chosenSize?.missing_bytes;
  const missingSize = missingBytes && missingBytes > 0 ? formatSize(missingBytes, language) : undefined;
  const sizeName = tt(`midiSize_${chosen}`);
  const sung = chosen === 'vocal';
  const locked = running || busy || batchActive;
  const ready = runtimeAvailable && chosenInstalled && !download;
  const muscriptor = ready && !sung ? muscriptorOptions(draft) : undefined;
  const canTranscribe = ready && Boolean(songId) && !locked && muscriptor !== null;
  const transcribe = () => {
    if (!canTranscribe) return;
    setLiveNotes([]);
    void post('/v1/midi/transcribe', { song_id: songId, size: chosen, muscriptor });
  };
  const modelName = sung ? 'ROSVOT' : `MuScriptor (${sizeName.toLowerCase()})`;
  const bytesText = (bytes: number) => formatSize(bytes, language);
  const reason = !songId ? page.chooseTrack : null;
  const installFailure = needsInstall && status?.download?.error && status.download.error !== 'cancelled' &&
    (!status.download.model_id || status.download.model_id === chosen) ? status.download : null;
  const failure = run?.error || error || installFailure?.error;
  const installLabel = missingSize ? page.download(modelName, missingSize) : t('download');
  const downloadingModel = downloadingSize && (downloadingSize === 'vocal' ? 'ROSVOT' : `MuScriptor (${tt(`midiSize_${downloadingSize}`).toLowerCase()})`);
  const progressLabel = download && (download.waiting_for_runtime
    ? [downloadingModel, t('midiStage_waiting_for_runtime')].filter(Boolean).join(' · ')
    : downloadingModel
    ? page.downloading(downloadingModel, bytesText(download.downloaded_bytes), bytesText(download.total_bytes))
    : `${musicSourceStrings[language].transferStages.downloading} · ${bytesText(download.downloaded_bytes)} / ${bytesText(download.total_bytes)}`);

  const action = !running && download && progressLabel && (downloadingSize || needsInstall) ? (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <WorkProgress label={progressLabel} percent={downloadPercent} />
      </div>
      <SecondaryButton disabled={busy} onClick={() => void post('/v1/midi/cancel', {})}>{t('cancelDownload')}</SecondaryButton>
    </div>
  ) : needsInstall && !running ? (
    <ActionRow>
      <PrimaryButton disabled={busy} onClick={() => void post('/v1/midi/install', { size: chosen })}>
        <Download size={14} />{installLabel}
      </PrimaryButton>
    </ActionRow>
  ) : (
    <>
      <ActionRow>
        {reason && <ActionReason>{reason}</ActionReason>}
        {running && <SecondaryButton onClick={() => void post('/v1/midi/cancel', {})}><Square size={12} /> {t('midiStop')}</SecondaryButton>}
        <PrimaryButton onClick={transcribe} disabled={!canTranscribe}>
          {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
          {songMidi ? t('midiAgain') : t('midiStart')}
        </PrimaryButton>
      </ActionRow>
      {running && run && <WorkProgress label={tt(`midiStage_${run.stage}`)} percent={percent} elapsedMs={run.elapsed_ms} />}
    </>
  );

  return (
    <div ref={cardRef}>
      <ToolCard icon={<Piano size={17} />} title={t('midiTitle')}
        state={status && (progressLabel && !chosenInstalled && (downloadingSize || needsInstall) ? <ToolState tone="busy">{progressLabel}</ToolState>
          : !runtimeAvailable ? <ToolState tone="blocked">{page.unavailable}</ToolState>
          : chosenSize && (chosenInstalled ? <ToolState tone="ready">{page.ready}</ToolState>
            : <ToolState tone="missing">{missingSize ? page.needsDownload(missingSize) : page.needsDownloadShort}</ToolState>))}
        description={sung ? tt('midiHint_vocal') : t('midiHint')}
        action={action}
        result={<>
          {batch && (
            <Notice tone={batch.failed.length > 0 ? 'warn' : 'info'} role={null}
              text={<>
                {batchActive && <Loader2 size={13} className="mr-1.5 inline animate-spin" aria-hidden />}
                <span className="font-semibold tabular-nums">{t('midiBatchProgress').replace('{done}', String(batch.done)).replace('{total}', String(batch.total))}</span>
                {batchActive && status?.run?.title && <> · {status.run.title}</>}
              </>}
              action={batchActive ? { label: t('midiStop'), run: () => void post('/v1/midi/cancel', {}) } : undefined}>
              {batch.queued.includes(songId) && <p>{t('midiBatchQueuedHere')}</p>}
              {batch.failed.length > 0 && (
                <ul className="space-y-0.5 wrap-anywhere">
                  {batch.failed.map(line => <li key={line}>{line}</li>)}
                </ul>
              )}
            </Notice>
          )}
          {running && run?.stage === 'transcribing' && (
            <MidiPlayer key={`live-${songId}`} notes={liveNotes} sourceAudioUrl={audioUrl} live chunks={{ done: run.chunks_done, total: run.chunks_total }} />
          )}
          {!running && songMidi && (
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {songMidi.size ? `${tt(`midiSize_${songMidi.size}`)} · ` : ''}{songMidi.instruments.length} {t('midiInstruments')}
              </p>
              <MidiPlayer key={`done-${songId}-${songMidi.revision}`} notes={songMidi.notes} sourceAudioUrl={audioUrl} live={false} />
              <div className="flex flex-wrap gap-2">
                <SecondaryButton disabled={readingCover} onClick={() => void makeSongFromNotes()}>
                  <Music size={13} aria-hidden /> {toolResultStrings[language].songFromNotes}
                </SecondaryButton>
                <SecondaryButton onClick={() => setEditingSongId(songMidi.songId)}><PencilLine size={13} /> {tt('midiEdEdit')}</SecondaryButton>
                <SecondaryButton onClick={() => void saveFile(`${songTitle || 'track'}.mid`, { url: apiUrl(`/v1/library/songs/${encodeURIComponent(songMidi.songId)}/midi/file`) })}>
                  <Download size={13} /> {t('midiSave')}
                </SecondaryButton>
                <SecondaryButton onClick={() => setDeleteSongId(songMidi.songId)}><Trash2 size={13} /> {page.midiDelete}</SecondaryButton>
              </div>
              {coverError && <FailureNote compact failure={coverError} />}
            </div>
          )}
          {!running && run?.stage === 'stopped' && !error && <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('midiStopped')}</p>}
        </>}
        error={(failure || midiReadError || statusError || removeError) && <>
          {failure && <FailureNote failure={failureOf(!run?.error && !error ? 'component' : 'midiNotes', failure)} />}
          {statusError && <FailureNote compact failure={statusError} />}
          {removeError && <FailureNote compact failure={removeError} onClose={() => setRemoveError(null)} />}
          {midiReadError && <FailureNote compact failure={midiReadError}
            action={{ label: errorNoteStrings[language].retry, run: () => void loadSongMidi() }} />}
          {installFailure && <ManualRuntimeArchive archive={installFailure.manual_archive} retryLabel={installLabel} />}
        </>}>
        <ToolModelPicker<MidiSize['id']> tool="midi" value={chosen} onChange={setSize} disabled={running || busy}
          models={status ? status.sizes.map(entry => {
            const present = status.tool_installed && entry.installed;
            const installed = present ? true : !runtimeAvailable || download ? undefined : false;
            return {
              id: entry.id,
              name: tt(`midiSize_${entry.id}`),
              hint: tt(entry.id === 'vocal' ? 'midiHint_vocal' : 'midiHint_all'),
              installed,
              bytes: installed === false ? entry.missing_bytes : undefined,
            };
          }) : []}
          note={recorded && chosen !== 'vocal' && status?.sizes.some(entry => entry.id === 'vocal') && (
            <p className="flex flex-wrap items-center gap-2 text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">
              {tt('midiPickVocal')}
              <SecondaryButton disabled={running} onClick={() => setSize('vocal')}>{tt('midiPickVocalAction')}</SecondaryButton>
            </p>
          )} />
        {ready && !sung && <MuscriptorFields value={draft} onChange={setDraft} disabled={locked} />}
      </ToolCard>
      {deleteSongId !== null && deleteSongId === songMidi?.songId && (
        <ConfirmDialog isOpen title={page.midiDeleteTitle} message={page.midiDeleteMessage} confirmLabel={page.midiDelete}
          onConfirm={() => { setDeleteSongId(null); void remove(deleteSongId); }} onCancel={() => setDeleteSongId(null)} />
      )}
      {editingSongId === songId && <MidiEditor source={{ kind: 'track', songId: editingSongId, title: songTitle }} onClose={() => setEditingSongId(null)} />}
    </div>
  );
};
