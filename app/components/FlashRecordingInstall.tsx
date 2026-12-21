import { useLayoutEffect, useRef, useState } from 'react';
import { flashRecordingWords } from '../i18n/flashRecordingWords';
import type { Language } from '../i18n/translations';
import { formatSize } from '../services/fileSize';
import {
  cancelFlashRecordings, installFlashRecordings, type FlashRecordingTarget, type TrainingState,
} from '../services/training';

export function FlashRecordingInstall({ state, target, language, busy, primary, onRefresh, onError }: {
  state: TrainingState;
  target: FlashRecordingTarget;
  language: Language;
  busy: boolean;
  primary: string;
  onRefresh: () => void | Promise<void>;
  onError: (message: string) => void;
}) {
  const words = flashRecordingWords[language];
  const tools = state.flash_limits?.recordings?.[target];
  const download = state.flash_recording_download;
  const active = download && !download.done;
  const action = active ? 'cancel' : target;
  const pending = useRef(new Set<FlashRecordingTarget | 'cancel'>());
  const currentView = useRef<{ action: typeof action } | null>(null);
  const [sending, setSending] = useState(false);

  useLayoutEffect(() => {
    currentView.current = { action };
    setSending(pending.current.has(action));
    return () => { currentView.current = null; };
  }, [action, target]);

  const perform = async () => {
    if (pending.current.has(action) || (!active && busy)) return;
    const view = currentView.current;
    pending.current.add(action);
    setSending(true);
    try {
      if (active) await cancelFlashRecordings();
      else await installFlashRecordings(target);
      if (currentView.current === view) await onRefresh();
    } catch (error) {
      if (currentView.current === view) onError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current.delete(action);
      if (currentView.current?.action === action) setSending(false);
    }
  };

  if (active) return <div className="flex flex-wrap items-center gap-2 text-sm">
    <span role="status">{words.downloading} · {formatSize(download.downloaded_bytes, language)}
      {download.total_bytes > 0 && <> / {formatSize(download.total_bytes, language)}</>}
    </span>
    <button type="button" className="underline" disabled={sending} onClick={perform}>{words.cancel}</button>
  </div>;
  if (!tools) return <p role="status" className="text-sm">{words.missing}</p>;
  if (tools.ready) return null;
  return <div className="space-y-2">
    {download?.error && download.error !== 'cancelled' && <p role="alert" className="text-sm text-red-500">{download.error}</p>}
    <button type="button" className={primary} disabled={busy || sending} onClick={perform}>
      {words.install} · {target === 'lm' ? 'LM' : 'DiT'} · {formatSize(tools.missing_bytes, language)}
    </button>
  </div>;
}
