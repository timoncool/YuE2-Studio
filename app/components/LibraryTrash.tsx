import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { errorNoteStrings } from '../i18n/errorNote';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { trashEraseStrings } from '../i18n/trashErase';
import {
  canEraseSingleSong, deleteTrashedSong, emptyTrash, eraseTrashedSong, listTrash,
  RecycleBinRefusal, restoreTrashedSong, TrashEraseError, type TrashedSong,
} from '../services/nativeLibrary';
import { libraryChanged } from '../services/studioQueries';
import { ConfirmDialog } from './ConfirmDialog';
import { Toast } from './Toast';

type TrashFailureKey = 'trashReadFailed' | 'trashRestoreFailed' | 'trashDeleteFailed' | 'trashEmptyFailed';

/** The library's bin: songs deleted in the last days, to bring back or delete for good. */
export const LibraryTrash: React.FC<{ onToast: (message: string, type?: 'success' | 'error' | 'info') => void }> = ({ onToast }) => {
  const { t, language } = useI18n();
  const [songs, setSongs] = useState<TrashedSong[] | null>(null);
  const [days, setDays] = useState(30);
  const [busy, setBusy] = useState<string | null>(null);
  const inFlight = useRef(false);
  const erase = trashEraseStrings[language];
  const [eligible, setEligible] = useState<TrashedSong | null>(null);
  const [asking, setAsking] = useState<{ kind: 'one' | 'erase'; song: TrashedSong } | { kind: 'all' } | null>(null);
  const [error, setError] = useState<{ key: TrashFailureKey; detail: string } | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const actionsDisabled = busy !== null || loadState !== 'ready';
  const load = useCallback(async (refused?: TrashedSong) => {
    setLoadState('loading');
    setEligible(null);
    try {
      const bin = await listTrash();
      setSongs(bin.songs);
      if (refused && canEraseSingleSong(refused)) {
        const current = bin.songs.find(entry => entry.song.id === refused.song.id);
        if (current && canEraseSingleSong(current) && current.trashedAt.getTime() === refused.trashedAt.getTime()) {
          setEligible(current);
        }
      }
      setDays(bin.days);
      setError(current => current?.key === 'trashReadFailed' ? null : current);
      setLoadState('ready');
    } catch (error) {
      setError({ key: 'trashReadFailed', detail: error instanceof Error ? error.message : String(error) });
      setLoadState('failed');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = async (key: string, work: () => Promise<void>, done: string, failureKey: TrashFailureKey, ordinaryDelete?: TrashedSong) => {
    if (actionsDisabled || inFlight.current) return;
    inFlight.current = true;
    setAsking(null);
    setEligible(null);
    setBusy(key);
    setError(null);
    let refused: TrashedSong | undefined;
    try {
      await work();
      onToast(done, 'success');
      libraryChanged();
    } catch (error) {
      if (error instanceof RecycleBinRefusal) refused = ordinaryDelete;
      const detail = error instanceof TrashEraseError ? erase[error.reason]
        : error instanceof Error ? error.message : String(error);
      setError({ key: failureKey, detail });
    } finally {
      await load(refused);
      inFlight.current = false;
      setBusy(null);
    }
  };

  const date = (at: Date) => at.toLocaleDateString(language, { day: 'numeric', month: 'long' });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-zinc-500 dark:text-zinc-400">{t('trashIntro').replace('{days}', String(days))}</p>
        {songs && songs.length > 0 && (
          <button
            type="button"
            onClick={() => { setEligible(null); setAsking({ kind: 'all' }); }}
            disabled={actionsDisabled}
            className="inline-flex items-center gap-2 rounded-full border border-red-500/40 px-4 py-2 text-sm font-bold text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
          >
            {busy === 'all' ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />} {t('trashEmpty')}
          </button>
        )}
      </div>

      {loadState === 'loading' && <Loader2 size={18} className="animate-spin text-zinc-400" />}
      {loadState === 'failed' && (
        <button type="button" onClick={() => void load()} className="mb-2 text-sm font-semibold underline">
          {errorNoteStrings[language].retry}
        </button>
      )}
      {loadState === 'ready' && songs?.length === 0 && <div className="text-sm text-zinc-500 dark:text-zinc-400">{t('trashNothing')}</div>}

      <ul className="divide-y divide-zinc-200 dark:divide-white/5">
        {songs?.map(entry => (
          <li key={entry.song.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-zinc-200 dark:bg-white/5">
              {entry.song.coverUrl && <img src={entry.song.coverUrl} alt="" className="h-full w-full object-cover opacity-70" />}
            </div>
            <div className="min-w-0 flex-[1_1_14rem] [overflow-wrap:anywhere]">
              <p className="truncate text-sm font-bold text-zinc-900 dark:text-white">{entry.song.title}</p>
              <p className="text-xs text-zinc-500">
                {t('trashDeletedOn').replace('{date}', date(entry.trashedAt))} · {t('trashGoneOn').replace('{date}', date(entry.goneAt))}
                {entry.with > 0 && ` · ${t('trashWith').replace('{count}', String(entry.with))}`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void act(entry.song.id, () => restoreTrashedSong(entry.song.id), t('trashRestored').replace('{title}', entry.song.title), 'trashRestoreFailed')}
              disabled={actionsDisabled}
              className="inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50 dark:bg-white dark:text-black"
            >
              {busy === entry.song.id ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} {t('trashRestore')}
            </button>
            <button
              type="button"
              onClick={() => { setEligible(null); setAsking({ kind: 'one', song: entry }); }}
              disabled={actionsDisabled}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
            >
              <Trash2 size={13} /> {t('trashDeleteForGood')}
            </button>
            {eligible === entry && (
              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => {
                  setError(null);
                  setAsking({ kind: 'erase', song: entry });
                }}
                className="max-w-full rounded-full border border-red-500/40 px-3 py-1.5 text-xs font-bold text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
              >
                {erase.action}
              </button>
            )}
          </li>
        ))}
      </ul>

      {asking?.kind === 'erase' && eligible === asking.song && (
        <div className="[overflow-wrap:anywhere] [&>div>div]:max-h-[90dvh] [&>div>div]:overflow-y-auto">
          <ConfirmDialog
            isOpen={!actionsDisabled}
            danger
            title={erase.action}
            message={erase.message.replace('{title}', () => eligible.song.title)}
            confirmLabel={erase.confirm}
            onCancel={() => setAsking(null)}
            onConfirm={() => void act(eligible.song.id, () => eraseTrashedSong(eligible), t('trashDeletedForGood'), 'trashDeleteFailed')}
          />
        </div>
      )}
      <ConfirmDialog
        isOpen={asking !== null && asking.kind !== 'erase' && !actionsDisabled}
        danger
        title={asking?.kind === 'all' ? t('trashEmpty') : t('trashDeleteForGood')}
        message={asking?.kind === 'one' ? t('trashDeleteForGoodConfirm').replace('{title}', asking.song.song.title) : t('trashEmptyConfirm')}
        confirmLabel={asking?.kind === 'all' ? t('trashEmpty') : t('trashDeleteForGood')}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const chosen = asking;
          setAsking(null);
          if (chosen?.kind === 'one') void act(chosen.song.song.id, () => deleteTrashedSong(chosen.song.song.id), t('trashDeletedForGood'), 'trashDeleteFailed', chosen.song);
          if (chosen?.kind === 'all') void act('all', emptyTrash, t('trashEmptied'), 'trashEmptyFailed');
        }}
      />
      {error && <Toast message={serviceErrorStrings[language][error.key]} detail={error.detail} type="error" isVisible onClose={() => setError(null)} />}
    </div>
  );
};
