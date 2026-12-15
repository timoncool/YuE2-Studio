import { SecondaryButton, SECONDARY_BUTTON } from './kit/Buttons';
import { FieldLabel } from './kit/FieldLabel';
import React, { useCallback, useEffect, useState } from 'react';
import { Hint } from './kit/Hint';
import { formatSize } from '../services/fileSize';
import { ExternalLink, FolderOpen, Loader2, Play, RotateCw, Square, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { poll } from '../services/poll';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import { Select } from './kit/Select';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import type { FailureKey } from '../i18n/failures';

export type CommunityModel = {
  id: string;
  name: Record<string, string>;
  author: string;
  page: string;
  license: string;
  files: { quant: string; file: string; bytes: number; installed: boolean; partial_bytes?: number }[];
};

export type OwnModelStatus = {
  folder: string;
  files: { name: string; bytes: number }[];
  selected: string | null;
  missing: boolean;
  community?: CommunityModel[];
  card_quant?: string | null;
  download?: { asset_id: string; downloaded_bytes: number; total_bytes: number; done: boolean; error: string | null } | null;
};

/** A choice of the list: an own file by name, or a community model's quantisation. */
const COMMUNITY = 'community:';

async function answer(response: Response): Promise<OwnModelStatus> {
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `${response.status} ${response.statusText}`);
  }
  return response.json() as Promise<OwnModelStatus>;
}

/** The value of the list for a selected file: the community entry it came from, when it is one. */
export function choiceOf(status: OwnModelStatus | null): string {
  const selected = status?.selected;
  if (!selected) return '';
  for (const model of status?.community ?? []) {
    const file = model.files.find((entry) => entry.file === selected);
    if (file) return `${COMMUNITY}${model.id}:${file.quant}`;
  }
  return selected;
}

/** Settings - Models: a YuE2 fine-tune of the person's own, or of the community, run in place of the set's backbone. */
export const OwnModelPanel: React.FC = () => {
  const { t, language } = useI18n();
  const gigabytes = (value: number) => formatSize(value, language);
  const tt = t as unknown as (key: string) => string;
  const [status, setStatus] = useState<OwnModelStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  const readId = React.useRef(0);
  const load = useCallback(async () => {
    const id = ++readId.current;
    try {
      const result = await answer(await fetch('/setup/own-model'));
      if (id !== readId.current) return;
      setStatus(result);
      setError(null);
    } catch (reason) {
      if (id !== readId.current) return;
      setError(failureOf('ownModels', reason));
    }
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(MUSIC_CATALOGUE_CHANGED, load);
    return () => window.removeEventListener(MUSIC_CATALOGUE_CHANGED, load);
  }, [load]);
  // a download the choice started: the service answers before it is under way, so the panel asks until it shows
  const [started, setStarted] = useState<string | null>(null);
  const downloading = Boolean(status?.download && !status.download.done);
  useEffect(() => {
    if (started && (status?.download?.asset_id === started || status?.selected === started)) setStarted(null);
  }, [started, status]);
  useEffect(() => {
    if (busy || (!downloading && !started)) return;
    return poll(load, 1000);
  }, [busy, downloading, started, load]);

  const send = async (url: string, method: string, key: FailureKey, body?: unknown) => {
    ++readId.current;
    setBusy(true);
    try {
      const result = await answer(await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }));
      ++readId.current;
      setStatus(result);
      setError(null);
    } catch (reason) {
      ++readId.current;
      setStarted(null);
      setError(failureOf(key, reason));
    } finally {
      setBusy(false);
    }
  };

  const choose = (value: string) => {
    if (value.startsWith(COMMUNITY)) {
      const [id, quant] = value.slice(COMMUNITY.length).split(':');
      const file = status?.community.find((model) => model.id === id)?.files.find((entry) => entry.quant === quant);
      if (file && !file.installed) setStarted(file.file);
      return send('/setup/own-model', 'PUT', 'componentSave', { community: id, quant });
    }
    return send('/setup/own-model', 'PUT', 'componentSave', { file: value });
  };

  const cancel = async () => {
    try {
      await fetch('/setup/own-model/cancel', { method: 'POST' });
      await load();
    } catch (reason) {
      setError(failureOf('componentCancel', reason));
    }
  };

  const reveal = async () => {
    try {
      const response = await fetch('/setup/own-model/reveal', { method: 'POST' });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(failureOf('folderOpen', body?.error || response.statusText, { code: 'httpStatus', status: response.status }));
      }
    } catch (reason) {
      setError(failureOf('folderOpen', reason));
    }
  };

  const communityFiles = new Set((status?.community ?? []).flatMap((model) => model.files.map((file) => file.file)));
  const ownFiles = (status?.files ?? []).filter((file) => !communityFiles.has(file.name));
  const percent = status?.download && status.download.total_bytes> 0 ? Math.floor((status.download.downloaded_bytes / status.download.total_bytes) * 100) : 0;
  const removable = status?.files.find((file) => file.name === status.selected);
  // what stopped downloads left in the folder: each resumes, or goes
  const unfinished = (status?.community ?? []).flatMap((model) =>
    model.files.filter((file) => !file.installed && (file.partial_bytes ?? 0)> 0).map((file) => ({ model, file })));

  return (
    <div className="mt-4 rounded-lg border border-zinc-200 p-3 dark:border-white/10">
      <FieldLabel>{tt('ownModelTitle')}</FieldLabel>
      <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{tt('ownModelHint')}{' '}<Hint text={tt('ownModelHintMore')} /></p>
      <Select<string>
        value={choiceOf(status)}
        onChange={(next) => { if (next !== choiceOf(status)) void choose(next); }}
        disabled={busy || downloading || !status}
        label={tt('ownModelTitle')}
        className="mt-2"
        options={[
          { value: '', label: tt('ownModelNone') },
          ...(status?.missing && status.selected && !communityFiles.has(status.selected) ? [{ value: status.selected, label: status.selected }] : []),
          ...ownFiles.map((file) => ({ value: file.name, label: `${file.name} — ${gigabytes(file.bytes)}`, group: tt('ownModelFilesGroup') })),
          ...(status?.community ?? []).flatMap((model) => model.files.map((file) => ({
            value: `${COMMUNITY}${model.id}:${file.quant}`,
            label: `${model.name[language] ?? model.name.en} · ${file.quant} — ${gigabytes(file.bytes)}${file.installed ? '' : ` · ${tt('ownModelToDownload')}`}`,
            group: tt('ownModelCommunityGroup'),
          }))),
        ]}
      />
      {downloading && status?.download && (
        <div className="mt-2">
          <div className="flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-300">
            <span className="flex items-center gap-1"><Loader2 size={12} className="animate-spin text-pink-500" />{tt('ownModelDownloading').replace('{file}', status.download.asset_id)}</span>
            <span className="tabular-nums">{percent}%</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-black/30" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="h-full bg-linear-to-r from-orange-500 to-pink-500 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <SecondaryButton type="button" onClick={() => void cancel()} className="mt-2">
            <Square size={12} />{t('cancelDownload')}
          </SecondaryButton>
        </div>
      )}
      {status?.download?.error && !downloading && <div className="mt-1"><FailureNote failure={{ key: 'modelDownload', detail: status.download.error }} /></div>}
      {!downloading && unfinished.map(({ model, file }) => (
        <div key={file.file} className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
          <span className="min-w-0 flex-1">
            {(model.name[language] ?? model.name.en) + ` · ${file.quant} · `}
            {tt('partialOnDisk').replace('{done}', gigabytes(file.partial_bytes ?? 0)).replace('{total}', gigabytes(file.bytes))}
          </span>
          <SecondaryButton type="button" onClick={() => void choose(`${COMMUNITY}${model.id}:${file.quant}`)} disabled={busy}>
            <Play size={12} />{tt('partialResume')}
          </SecondaryButton>
          <SecondaryButton type="button" onClick={() => void send('/setup/own-model/discard', 'POST', 'partialDiscard', { community: model.id, quant: file.quant })} disabled={busy} title={tt('partialDiscardHint')}>
            <Trash2 size={12} />{tt('partialDiscard')}
          </SecondaryButton>
        </div>
      ))}
      {status && status.files.length === 0 && <p className="mt-1 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{tt('ownModelEmpty')}</p>}
      {status?.missing && status.selected && (
        <div className="mt-1"><Notice text={tt('ownModelMissing').replace('{file}', status.selected)} /></div>
      )}
      {status?.folder && <p className="mt-1 break-all font-mono text-[11px] text-zinc-600 dark:text-zinc-300">{status.folder}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <SecondaryButton
          type="button"
          onClick={() => void reveal()}
>
          <FolderOpen size={13} />
          {t('openFolder')}
        </SecondaryButton>
        <SecondaryButton
          type="button"
          onClick={() => void load()}
          disabled={busy}
>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <RotateCw size={13} />}
          {tt('ownModelRefresh')}
        </SecondaryButton>
        {removable && (
          <SecondaryButton
            type="button"
            onClick={() => void send('/setup/own-model/remove', 'POST', 'modelRemove', { file: removable.name })}
            disabled={busy || downloading}
>
            <Trash2 size={13} />
            {t('remove')}
          </SecondaryButton>
        )}
        {(status?.community?.length ?? 0)> 0 && (
          <a
            href={status!.community![0].page}
            target="_blank"
            rel="noopener noreferrer"
            className={SECONDARY_BUTTON}
>
            <ExternalLink size={13} />
            {tt('ownModelCommunityCard')}
          </a>
        )}
      </div>
      {error && <div className="mt-2"><FailureNote failure={error} onClose={() => setError(null)} /></div>}
    </div>
  );
};
