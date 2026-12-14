import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { failureStrings } from '../i18n/failures';
import { formatSize } from '../services/fileSize';
import { createPortal } from 'react-dom';
import { Check, FolderDown, FolderOpen, Loader2, Minimize2, Move, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { onSaving, revealSaved, type SavingFile } from '../services/saveFile';
import { dockSlot, useFloatable } from '../services/useFloatable';
import { Toast } from './Toast';

/**
 * The files saved this session, from Dub Studio's files panel: a chip in the
 * sidebar, or a panel dragged anywhere over the window. Each save shows its
 * progress while it is written and a way to it in Explorer once it is.
 */

export const FilesPanel: React.FC = () => {
  const { t, language } = useI18n();
  const size = (bytes?: number | null) => (bytes && bytes > 0 ? formatSize(bytes, language) : '');
  const [files, setFiles] = useState<SavingFile[]>([]);
  const [error, setError] = useState<{ name?: string; detail: string }>();
  const [, redraw] = useState(0);
  const panel = useFloatable('files', { x: window.innerWidth - 360, y: 64 });
  const shown = useRef(0);
  const opener = useRef<HTMLButtonElement | null>(null);
  const expiration = useRef(new Map<string, number>());

  const focusMinimizeButton = useCallback((button: HTMLButtonElement | null) => {
    if (button && opener.current) button.focus();
  }, []);

  const restoreDockFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !opener.current) return;
    // The original dock button unmounts while the panel is floating.
    opener.current = null;
    button.focus();
  }, []);

  useEffect(() => {
    const stop = onSaving((change) => {
    if (change.state === 'saving' || change.state === 'error') {
      const previous = expiration.current.get(change.id);
      if (previous !== undefined) window.clearTimeout(previous);
      expiration.current.delete(change.id);
    }
    if (change.state === 'error' && change.error) {
      setError({ name: change.name, detail: change.error });
    }
    setFiles((current) => {
      const known = current.find((file) => file.id === change.id);
      if (!known) return change.name ? [{ state: 'saving', ...change } as SavingFile, ...current] : current;
      if (known.state !== 'saving' && change.state !== 'done' && change.state !== 'error') return current;
      return current.map((file) => (file.id === change.id ? { ...file, ...change } : file));
    });
    if (change.state === 'done' && !expiration.current.has(change.id)) {
      const timer = window.setTimeout(() => {
        expiration.current.delete(change.id);
        setFiles(current => current.filter(file => file.id !== change.id || file.state !== 'done'));
      }, 2000);
      expiration.current.set(change.id, timer);
    }
    });
    return () => {
      stop();
      expiration.current.forEach(timer => window.clearTimeout(timer));
      expiration.current.clear();
    };
  }, []);

  // the sidebar's slot exists once the sidebar has drawn
  useEffect(() => { redraw((n) => n + 1); }, []);

  // the first save opens the panel, so the user sees where it went
  useEffect(() => {
    if (shown.current === 0 && files.length > 0 && !panel.floating) panel.pop();
    shown.current = files.length;
  }, [files.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (files.length === 0 && panel.floating) panel.dock();
  }, [files.length, panel.floating]); // eslint-disable-line react-hooks/exhaustive-deps

  const dismiss = () => {
    expiration.current.forEach(timer => window.clearTimeout(timer));
    expiration.current.clear();
    setFiles(current => current.filter(file => file.state === 'saving'));
    setError(undefined);
    panel.dock();
  };

  if (!files.length) return null;
  const notice = error && createPortal(
    <Toast message={error.name ? `${error.name}: ${failureStrings[language].fileSave}` : failureStrings[language].fileSave} detail={error.detail} type="error" isVisible onClose={() => setError(undefined)} />,
    document.body,
  );
  const busy = files.filter((file) => file.state === 'saving').length;

  if (!panel.floating) {
    const slot = dockSlot();
    return <>{notice}{slot && createPortal(
      <button
        type="button"
        ref={restoreDockFocus}
        onClick={(event) => {
          opener.current = event.currentTarget;
          panel.pop();
        }}
        title={t('filesTitle')}
        className="flex w-full items-center gap-2 rounded-xl border border-zinc-200 px-3 py-2 text-left text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 dark:border-white/10 dark:text-zinc-300"
      >
        {busy ? <Loader2 size={15} className="shrink-0 animate-spin text-pink-500" /> : <FolderDown size={15} className="shrink-0 text-pink-500" />}
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{t('filesTitle')}</span>
        <span className="text-[11px] tabular-nums text-zinc-400">{files.length}</span>
      </button>,
      slot,
    )}</>;
  }

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const { target, currentTarget } = event;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    const dialog = target.closest('dialog[open], [role="dialog"], [role="alertdialog"]');
    if (dialog && currentTarget.contains(dialog)) return;
    event.preventDefault();
    event.stopPropagation();
    panel.dock();
  };

  return (
    <>{notice}
    <div onKeyDown={onPanelKeyDown} className="fixed z-45 w-[min(calc(var(--vw)*90),340px)]" style={{ left: panel.pos.x, top: panel.pos.y }}>
      <div className="w-full overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-white/10 dark:bg-suno-card">
        <div
          onPointerDown={panel.onDragStart}
          className={`flex items-center justify-between border-b border-zinc-200 px-3 py-2 dark:border-white/10 ${panel.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        >
          <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
            <Move size={12} />
            {t('filesTitle')}
          </span>
          <div className="flex items-center gap-2">
          <button type="button" ref={focusMinimizeButton} onClick={panel.dock} title={t('filesDock')} className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white">
            <Minimize2 size={14} />
          </button>
          <button type="button" onClick={dismiss} title={t('close')} aria-label={t('close')} className="text-zinc-400 hover:text-zinc-900 dark:hover:text-white"><X size={16} /></button>
          </div>
        </div>
        <div className="max-h-[calc(var(--vh)*52)] space-y-1.5 overflow-y-auto p-2">
          {files.map((file) => {
            const percent = file.total ? Math.min(100, Math.round(((file.written ?? 0) / file.total) * 100)) : null;
            return (
              <div key={file.id} className="rounded-lg bg-zinc-50 p-2.5 dark:bg-white/5">
                <div className="flex items-center gap-2">
                  {file.state === 'saving' ? (
                    <Loader2 size={14} className="shrink-0 animate-spin text-pink-500" />
                  ) : file.state === 'error' ? (
                    <X size={14} className="shrink-0 text-rose-500" />
                  ) : (
                    <Check size={14} className="shrink-0 text-emerald-500" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-800 dark:text-zinc-100" title={file.path ?? file.name}>{file.name}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">{size(file.state === 'done' ? file.written : file.total)}</span>
                </div>
                {file.state === 'saving' && (
                  <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
                    <div
                      className={`h-full rounded-full bg-linear-to-r from-orange-500 to-pink-500 ${percent === null ? 'w-1/3 animate-pulse' : 'transition-[width]'}`}
                      style={percent === null ? undefined : { width: `${Math.max(2, percent)}%` }}
                    />
                  </div>
                )}
                {file.path && <div className="mt-1 truncate text-[10px] text-zinc-500" title={file.path}>{file.path}</div>}
                {file.state === 'done' && file.path && (
                  <button
                    type="button"
                    onClick={() => void revealSaved(file.path as string)}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1 text-[12px] text-zinc-600 hover:border-pink-400 hover:text-pink-600 dark:border-white/15 dark:text-zinc-300"
                  >
                    <FolderOpen size={13} /> {t('filesShowInFolder')}
                  </button>
                )}
                {file.state === 'error' && file.error && <div className="mt-1"><FailureNote compact failure={failureOf('fileSave', file.error)} /></div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
    </>
  );
};
