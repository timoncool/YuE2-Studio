import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Hint } from './kit/Hint';
import { formatSize } from '../services/fileSize';
import { FolderCog, Loader2, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { translations, type TranslationKey } from '../i18n/translations';
import { apiUrl } from '../services/apiBase';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { ReasonDetails } from './kit/ReasonDetails';
import type { FailureKey } from '../i18n/failures';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { modelPageLabels } from '../i18n/enginePage';
import { settingsTails } from '../i18n/settingsTails';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';

interface FolderUse { name: string; bytes: number; elsewhere: boolean }
interface Storage {
  directory: string;
  chosen: string | null;
  default: string;
  free_bytes: number;
  total_bytes: number;
  used_bytes: number;
  folders: FolderUse[];
}
interface Moved { name: string; bytes: number; error: string | null }
interface Move {
  running: boolean;
  folder: string | null;
  done_bytes: number;
  total_bytes: number;
  moved: Moved[];
  error: string | null;
  engine_error: string | null;
}
interface Picked { path: string; directory: string; free_bytes: number; copy_bytes: number }

async function answer(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`);
  return body ?? {};
}

/**
 * Where the studio's downloads are kept and how much room that disk has, with
 * the move to another disk: the folders go there and a link stays where they
 * were, so nothing else in the studio changes.
 */
export const ModelStorageCard: React.FC<{
  modelsPage?: boolean;
  offline?: boolean;
  dataDirectory?: string | null;
  portable?: boolean;
  adoptAction?: React.ReactNode;
  adoptFeedback?: React.ReactNode;
}> = ({ modelsPage, offline = false, dataDirectory, portable, adoptAction, adoptFeedback }) => {
  const { t, language } = useI18n();
  const size = (value: number) => formatSize(value, language);
  const [storage, setStorage] = useState<Storage | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [asking, setAsking] = useState(false);
  const [starting, setStarting] = useState(false);
  const startPending = useRef(false);
  const nextRead = useRef(0);
  const appliedRead = useRef(0);
  const confirmedDirectory = useRef<string | null>(null);
  const moveObserved = useRef(false);

  const load = useCallback(async () => {
    if (startPending.current) return;
    const read = ++nextRead.current;
    try {
      const body = await answer(await fetch(apiUrl('/v1/storage')));
      if (read <= appliedRead.current) return;
      appliedRead.current = read;
      const snapshot = body.storage as Storage;
      const transfer = body.move as Move;
      setStorage(snapshot);
      setMove(transfer);
      const previousDirectory = confirmedDirectory.current;
      const finishedMove = moveObserved.current && !transfer.running;
      moveObserved.current = transfer.running;
      if (previousDirectory === null || !transfer.running) {
        confirmedDirectory.current = snapshot.directory;
        if (previousDirectory !== null && (previousDirectory !== snapshot.directory
          || finishedMove && transfer.moved.some(folder => !folder.error))) {
          // A retry can move the remaining folders to the previously
          // confirmed destination without changing the displayed directory.
          window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED));
        }
      }
      setError(current => current?.key === 'engineStatus' ? null : current);
    } catch (reason) {
      // An old HTTP error is no more authoritative than an old status snapshot.
      if (read <= appliedRead.current) return;
      appliedRead.current = read;
      if (modelsPage && !(reason instanceof TypeError)) setError(failureOf('engineStatus', reason));
    }
  }, [modelsPage]);

  useEffect(() => {
    if (offline) return;
    void load();
    return () => { appliedRead.current = nextRead.current; };
  }, [load, offline]);

  const running = move?.running === true;
  useEffect(() => {
    if (!running || offline) return;
    const timer = window.setInterval(() => void load(), 700);
    return () => window.clearInterval(timer);
  }, [running, load, offline]);

  const guarded = async (key: FailureKey, work: () => Promise<void>) => {
    setError(null);
    try {
      await work();
    } catch (reason) {
      setError(failureOf(key, reason));
    }
  };

  const choose = () => guarded('folderPick', async () => {
    setAsking(true);
    try {
      const body = await answer(await fetch(apiUrl('/v1/storage/pick'), { method: 'POST' }));
      if (body.picked === true) setPicked(body as unknown as Picked);
    } finally {
      setAsking(false);
    }
  });

  const start = (directory: string | null) => guarded('storageMove', async () => {
    if (startPending.current) return;
    startPending.current = true;
    setStarting(true);
    // Any outstanding read described storage before this operation. Don't
    // let it replace the last confirmed directory while a PUT is pending.
    appliedRead.current = nextRead.current;
    let requested: Move;
    try {
      const body = await answer(await fetch(apiUrl('/v1/storage'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }));
      requested = body.move as Move;
      moveObserved.current = true;
      setPicked(null);
      setMove(requested);
    } finally {
      startPending.current = false;
      setStarting(false);
    }
    if (!requested.running) await load();
  });

  const stop = () => guarded('storageStop', async () => {
    await answer(await fetch(apiUrl('/v1/storage/cancel'), { method: 'POST' }));
  });

  if (!storage && !modelsPage) return null;

  const normalizedPath = (path: string) => path.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const elsewhere = dataDirectory && storage && (/^[a-z]:[\\/]|^\\\\/i.test(dataDirectory)
    ? normalizedPath(dataDirectory).toLowerCase() !== normalizedPath(storage.directory).toLowerCase()
    : normalizedPath(dataDirectory) !== normalizedPath(storage.directory));
  const openFolder = () => guarded('folderPick', async () => {
    await answer(await fetch(apiUrl('/v1/open-data-directory'), { method: 'POST' }));
  });
  const folderName = (name: string) => t(`storageFolder_${name.replace('/', '_')}` as TranslationKey);
  const tight = picked !== null && picked.free_bytes > 0 && picked.copy_bytes > picked.free_bytes;
  const went = move?.moved.filter(folder => !folder.error) ?? [];
  const stayed = move?.moved.filter(folder => folder.error) ?? [];

  return (
    <section aria-label={modelsPage ? settingsTails[language].storage : undefined}
      className={modelsPage ? "space-y-2 text-xs" : "mt-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-white/10"} data-testid="model-storage">
      {!modelsPage && <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-900 dark:text-white"><FolderCog size={15} className="text-pink-500" />{t('storageTitle')}</h3>}
      {storage && <div className={modelsPage ? "flex flex-wrap items-baseline gap-x-2" : undefined}>
        <p className="mt-1 break-all font-mono text-[11px] text-zinc-700 dark:text-zinc-200">{storage.directory}</p>
        <p className="mt-0.5 text-zinc-500">
          {(modelsPage ? modelPageLabels[language].storageUsage : t('storageSpace'))
            .replace('{free}', size(storage.free_bytes)).replace('{total}', size(storage.total_bytes)).replace('{used}', size(storage.used_bytes))}
        </p>
        {!modelsPage && <p className="mt-1.5 leading-5 text-zinc-500">{t('storageHint')}{' '}<Hint text={t('storageHintMore')} /></p>}
      </div>}
      {modelsPage && elsewhere && <p className="break-all font-mono text-zinc-600 dark:text-zinc-300">{dataDirectory}</p>}
      {modelsPage && portable && <p className="text-emerald-700 dark:text-emerald-300">{t('portableFolder')}</p>}

      {running && move && (
        <div className="mt-2">
          <div className="flex items-center justify-between gap-2 text-zinc-700 dark:text-zinc-200">
            <span className="flex min-w-0 items-center gap-1.5">
              <Loader2 size={13} className="shrink-0 animate-spin" />
              <span className="truncate">
                {t('storageMoving').replace('{folder}', move.folder ? folderName(move.folder) : '…').replace('{done}', size(move.done_bytes)).replace('{total}', size(move.total_bytes))}
              </span>
            </span>
            <SecondaryButton onClick={() => void stop()} className="shrink-0">{t('cancel')}</SecondaryButton>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <div className="h-full bg-pink-500 transition-all" style={{ width: `${move.total_bytes > 0 ? Math.round((move.done_bytes / move.total_bytes) * 100) : 0}%` }} />
          </div>
          <p className="mt-1 text-[11px] text-zinc-500">{t('storageMovingNote')}</p>
        </div>
      )}

      {!running && picked && (
        <div className="mt-2 rounded-lg border border-pink-500/30 bg-pink-500/5 p-2">
          <p className="break-all leading-5 text-zinc-700 dark:text-zinc-200">
            {picked.copy_bytes > 0
              ? t('storagePicked').replace('{folder}', picked.directory).replace('{copy}', size(picked.copy_bytes)).replace('{free}', size(picked.free_bytes))
              : t('storagePickedSame').replace('{folder}', picked.directory)}
          </p>
          {tight && <div className="mt-1"><Notice variant="plain" text={t('storageTight')} /></div>}
          <div className="mt-2 flex justify-end gap-2">
            <SecondaryButton disabled={starting} onClick={() => setPicked(null)}><X size={13} />{t('cancel')}</SecondaryButton>
            <PrimaryButton disabled={tight || starting} onClick={() => void start(picked.path)}>{t('storageMove')}</PrimaryButton>
          </div>
        </div>
      )}

      {!running && !picked && (
        <div className="mt-2 flex flex-wrap gap-2">
          {storage && <SecondaryButton disabled={asking || starting} onClick={() => void choose()}>
            {asking ? <Loader2 size={13} className="animate-spin" /> : <FolderCog size={13} />}{translations[language].storageChange}
          </SecondaryButton>}
          {modelsPage && dataDirectory && <SecondaryButton onClick={() => void openFolder()}>{t('openFolder')}</SecondaryButton>}
          {modelsPage && adoptAction}
          {storage?.chosen && <SecondaryButton disabled={starting} onClick={() => void start(null)}><RotateCcw size={13} />{t('storageBack')}</SecondaryButton>}
        </div>
      )}

      {modelsPage && adoptFeedback}
      {!running && went.length > 0 && <p className="mt-2 text-emerald-700 dark:text-emerald-300">{t('storageDone').replace('{folders}', went.map(folder => folderName(folder.name)).join(', '))}</p>}
      {!running && stayed.map(folder => (
        <div key={folder.name} className="mt-1 break-words"><Notice variant="plain" role={null} text={t('storageStayed').replace('{folder}', folderName(folder.name))}>{folder.error && <ReasonDetails text={folder.error} />}</Notice></div>
      ))}
      {!running && move?.error && <div className="mt-1"><FailureNote failure={{ key: 'storageMove', detail: move.error }} /></div>}
      {!running && move?.engine_error && <div className="mt-1"><FailureNote failure={{ key: 'storageRestart', detail: move.engine_error }} /></div>}
      {error && <div className="mt-2"><FailureNote failure={error} onClose={() => setError(null)} /></div>}
    </section>
  );
};
