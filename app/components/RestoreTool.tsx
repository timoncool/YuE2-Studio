import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Loader2, Play, Sparkles, Square } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { poll } from '../services/poll';
import { readStatus, sameFailure, statusFailure } from '../services/toolStatus';
import { ConfirmDialog } from './ConfirmDialog';
import { ManualRuntimeArchive, type RuntimeArchive } from './ManualDownloads';
import { ToolResult } from './kit/ToolResult';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Notice } from './kit/Notice';
import { ActionReason, ToolCard, ToolState } from './kit/ToolCard';
import { ToolModelPicker } from './ToolModelPicker';
import { restoreToolStrings } from '../i18n/restoreTool';
import { toolsPageStrings } from '../i18n/toolsPage';
import { formatSize } from '../services/fileSize';

/**
 * Restore after compression on the tools page: Apollo on the track chosen there or on a
 * file from this computer. The result is a new library track beside the source.
 */

export interface RestoreRun {
  song_id: string | null;
  title: string;
  stage: 'restoring' | 'done' | 'stopped';
  started_ms: number;
  done: boolean;
  error: string | null;
  used_gpu: boolean | null;
  library_song: string | null;
}

export interface RestoreStatus {
  model: { id: string; label: string; bytes: number; note: string; installed: boolean };
  runtime_installed: boolean;
  ready: boolean;
  missing_bytes: number;
  error: string | null;
  download: { downloaded_bytes: number; total_bytes: number; done: boolean; error: string | null; manual_archive?: RuntimeArchive | null } | null;
  run: RestoreRun | null;
}

export const RestoreTool: React.FC<{
  songId: string;
  songTitle: string;
  trackUnavailableReason: string | null;
  /** The track an earlier restoration of the chosen one made, which restoring again replaces. */
  restoredId: string | null;
  /** The chosen track is itself a restoration. */
  chosenIsRestored: boolean;
  chosenStem: string | null;
  stemSourceId: string | null;
  onChooseSong: (id: string) => void;
  /** A run ended: the library has a new track. */
  onDone: () => void;
}> = ({ songId, songTitle, trackUnavailableReason, restoredId, chosenIsRestored, chosenStem, stemSourceId, onChooseSong, onDone }) => {
  const { t, language } = useI18n();
  const page = toolsPageStrings[language];
  const copy = restoreToolStrings[language];
  const size = (bytes: number) => formatSize(bytes, language);
  const [status, setStatus] = useState<RestoreStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<Failure | null>(null);
  const [replacement, setReplacement] = useState<{ songId: string; restoredId: string } | null>(null);
  const matchesReplacement = replacement?.songId === songId && replacement.restoredId === restoredId;
  if (replacement && !matchesReplacement) setReplacement(null);

  const mainButton = useRef<HTMLButtonElement>(null);
  const downloadProgress = useRef<HTMLDivElement>(null);
  const focusAfterDownload = useRef(false);
  const actionArea = useRef<HTMLDivElement>(null);
  const registerDownloadProgress = useCallback((node: HTMLDivElement | null) => {
    downloadProgress.current = node;
    if (!node) return;
    return () => {
      focusAfterDownload.current = document.activeElement === node;
      downloadProgress.current = null;
    };
  }, []);
  const finished = useRef(onDone);
  finished.current = onDone;

  useEffect(() => {
    let alive = true;
    let wasRunning = false;
    const stop = poll(async () => {
      try {
        const next = await readStatus<RestoreStatus>('/v1/restore');
        if (!alive) return;
        setStatus(next);
        setStatusError(null);
        const running = Boolean(next.run && !next.run.done);
        if (wasRunning && !running) finished.current();
        wasRunning = running;
      } catch (problem) {
        if (alive) setStatusError(previous => sameFailure(previous, statusFailure('toolStatus', problem)));
      }
    }, 1000);
    return () => {
      alive = false;
      stop();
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
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
    }
  };

  const start = () => post('/v1/restore/start', { song_id: songId });

  const run = status?.run ?? null;
  const running = Boolean(run && !run.done);
  const download = status?.download && !status.download.done ? status.download : null;
  const showingDownload = Boolean(!status?.ready && download);
  useLayoutEffect(() => {
    if (showingDownload || !focusAfterDownload.current) return;
    focusAfterDownload.current = false;
    const button = mainButton.current;
    (button && !button.disabled ? button : actionArea.current)?.focus();
  }, [showingDownload]);

  const showStemWarning = chosenStem !== null && !running;
  const replaces = Boolean(restoredId);
  const reason = !songId ? page.chooseTrack : chosenIsRestored ? t('restoreOfRestored') : trackUnavailableReason;
  const canStart = Boolean(status?.ready) && !running && !busy && !reason;
  const canConfirmReplace = matchesReplacement && canStart;
  const failure = run?.error || error || status?.error || status?.download?.error;

  return (
    <ToolCard icon={<Sparkles size={17} />} title={t('restoreTitle')}
      state={status && (status.ready ? <ToolState tone="ready">{page.ready}</ToolState>
        : download ? <ToolState tone="busy">{page.downloading('Apollo', size(download.downloaded_bytes), size(download.total_bytes))}</ToolState>
          : <ToolState tone="missing">{page.needsDownload(size(status.missing_bytes))}</ToolState>)}
      description={copy.description}
      action={<div ref={actionArea} tabIndex={-1}>
        <div role="status" className={showStemWarning ? 'mb-3' : undefined}>
          {showStemWarning && (
            <Notice tone="warn" variant="box" role={null}
              title={chosenStem === '' ? copy.stemTitleNoName : copy.stemTitle(chosenStem)}
              text={stemSourceId === null ? copy.stemText : `${copy.stemText} ${copy.stemAdvice}`}
              action={stemSourceId === null ? undefined : {
                label: copy.chooseSource,
                run: () => {
                  onChooseSong(stemSourceId);
                  const button = mainButton.current;
                  const target = button && !button.disabled ? button : downloadProgress.current ?? actionArea.current;
                  target?.focus();
                },
              }} />
          )}
        </div>
        {status && !status.ready ? (download ? (
          <div className="flex items-end gap-2">
            <div ref={registerDownloadProgress} tabIndex={-1} className="min-w-0 flex-1">
              <WorkProgress label={page.downloading('Apollo', size(download.downloaded_bytes), size(download.total_bytes))}
                percent={Math.round((download.downloaded_bytes / Math.max(1, download.total_bytes)) * 100)} />
            </div>
            <SecondaryButton onClick={() => void post('/v1/restore/cancel', {})}><Square size={11} />{t('cancelDownload')}</SecondaryButton>
          </div>
        ) : (
          <PrimaryButton ref={mainButton} onClick={() => void post('/v1/restore/install', {})} disabled={busy}>
            <Download size={14} />{page.download('Apollo', size(status.missing_bytes))}
          </PrimaryButton>
        )) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <PrimaryButton ref={mainButton} onClick={() => (restoredId ? setReplacement({ songId, restoredId }) : void start())} disabled={!canStart}>
                {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                {replaces ? t('restoreAgain') : t('restoreStart')}
              </PrimaryButton>
              {running && <SecondaryButton onClick={() => void post('/v1/restore/cancel', {})}><Square size={12} /> {t('restoreStop')}</SecondaryButton>}
            </div>
            {reason && !running && <ActionReason>{reason}</ActionReason>}
            {running && run && <WorkProgress label={t('restoreRunning').replace('{title}', run.title)} percent={null} elapsedMs={Math.max(0, Date.now() - run.started_ms)} />}
            <ConfirmDialog
              isOpen={canConfirmReplace}
              title={t('restoreReplaceTitle')}
              message={t('restoreReplaceMessage')}
              confirmLabel={t('restoreReplaceConfirm')}
              onConfirm={() => {
                setReplacement(null);
                if (canConfirmReplace) void start();
              }}
              onCancel={() => setReplacement(null)}
            />
          </>
        )}
      </div>}
      result={<>
        {!running && run?.stage === 'done' && run.library_song && (
          <>
            <p className="mb-2 truncate text-sm font-semibold" title={run.title}>{run.title}</p>
            <ToolResult songId={run.library_song} title={t('restoredLabel').replace('{title}', () => run.title)}
              resultUrl={apiUrl(`/v1/library/media/${encodeURIComponent(run.library_song)}`)}
              originalUrl={run.song_id === null ? null : apiUrl(`/v1/library/media/${encodeURIComponent(run.song_id)}`)} fileExt="wav" />
          </>
        )}
        {!running && run?.stage === 'stopped' && !error && <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('restoreStopped')}</p>}
      </>}
      error={(failure || statusError) && <>
        {failure && <FailureNote failure={failureOf(status?.download?.error && failure === status.download.error ? 'component' : 'restore', failure)} />}
        {statusError && <FailureNote compact failure={statusError} />}
        {status?.download?.error && <ManualRuntimeArchive archive={status.download.manual_archive} retryLabel={page.download('Apollo', size(status.missing_bytes))} />}
      </>}
      footer={<>{page.model}: Apollo (JusperLee) · {page.license} CC BY-SA 4.0</>}>
      <ToolModelPicker tool="restore" value="apollo" disabled={running}
        models={[{
          id: 'apollo', name: 'Apollo', hint: copy.modelHint, bytes: status && !status.ready && !download ? status.missing_bytes : undefined,
          installed: status ? (status.ready ? true : download ? undefined : false) : undefined,
        }]} />
    </ToolCard>
  );
};
