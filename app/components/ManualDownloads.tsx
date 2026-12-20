import React, { useState } from 'react';
import { Disclosure } from './kit/Disclosure';
import { SecondaryButton } from './kit/Buttons';
import { Hint } from './kit/Hint';
import { Check, Copy } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { manualModel } from '../i18n/manualModel';

export type RuntimeArchive = { url: string; path: string } & (
  | { kind?: never }
  | { kind: 'model'; sha256: string; bytes: number }
);

function isAbsoluteFilePath(path: string): boolean {
  if (/[\x00-\x1f]/.test(path)) return false;
  const normalized = path.replace(/\\/g, '/');
  const drive = /^(?:\/\/\?\/)?[a-z]:\//i.exec(normalized);
  const unc = /^(?:\/\/\?\/UNC\/|\/\/(?!\?\/))/i.exec(normalized);
  let parts: string[];
  if (drive) {
    parts = normalized.slice(drive[0].length).split('/');
  } else if (unc) {
    parts = normalized.slice(unc[0].length).split('/');
    if (parts.length < 3) return false; // Server, share and at least a filename.
  } else if (path.startsWith('/')) {
    parts = normalized.slice(1).split('/');
  } else {
    return false;
  }
  return parts.every(part => part.trim() !== '' && part !== '.' && part !== '..');
}

export const ManualRuntimeArchive: React.FC<{ archive?: RuntimeArchive | null; retryLabel?: string; kit?: boolean }> = ({ archive, retryLabel, kit }) => {
  const { t, language } = useI18n();
  if (!archive || typeof archive.path !== 'string' || !archive.path.trim()) return null;
  if (archive.kind !== undefined && archive.kind !== 'model') return null;
  if (archive.kind === 'model' && (
    !isAbsoluteFilePath(archive.path) ||
    !Number.isSafeInteger(archive.bytes) || archive.bytes <= 0 ||
    typeof archive.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(archive.sha256)
  )) return null;

  if (typeof archive.url !== 'string' || !/^https:\/\/[^/\\?#]/i.test(archive.url) || /[\s\\]/.test(archive.url)) return null;
  let url: URL;
  try {
    url = new URL(archive.url);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;

  const model = manualModel[language];
  const hint = archive.kind === 'model' ? model.hint : t('manualRuntimeHint');
  const instructions = hint.replace('{retry}', () => retryLabel ?? t('download'));
  if (archive.kind === 'model') {
    return (
      <div className="min-w-0 space-y-3 rounded-lg border border-zinc-200 p-3 text-xs leading-5 text-zinc-700 [overflow-wrap:anywhere] dark:border-white/10 dark:text-zinc-200">
        <p>{instructions}</p>
        <ModelDetail kit={kit} label={url.hostname} copyLabel={model.copyUrl} value={archive.url}>
          <a href={archive.url} className="block break-all font-mono text-pink-700 hover:underline dark:text-pink-400">{archive.url}</a>
        </ModelDetail>
        <ModelDetail kit={kit} label={model.path} copyLabel={model.copyPath} value={archive.path}>
          <code className="block whitespace-pre-wrap break-all">{archive.path}</code>
        </ModelDetail>
        <ModelDetail kit={kit} label={t('manualSize').replace('{bytes}', archive.bytes.toLocaleString())} copyLabel={model.copySize} value={String(archive.bytes)} />
        <ModelDetail kit={kit} label="SHA-256" copyLabel={model.copyHash} value={archive.sha256}>
          <code className="block break-all">{archive.sha256}</code>
        </ModelDetail>
      </div>
    );
  }
  return (
    <div className="space-y-1 rounded-lg border border-zinc-200 p-3 text-[11px] leading-5 dark:border-white/10">
      <p className="text-zinc-700 dark:text-zinc-200">{instructions}</p>
      <Address kit={kit} label={url.hostname} url={archive.url} />
      <div className="flex items-start gap-2">
        <span className="w-24 shrink-0 text-zinc-500 dark:text-zinc-400">{t('manualFolder')}</span>
        <code className="min-w-0 flex-1 break-all">{archive.path}</code>
        <CopyButton kit={kit} value={archive.path} />
      </div>
    </div>
  );
};

/** One model file as the catalogue names it, with its pinned addresses. */
export type ManualFile = { id: string; filename: string; bytes: number; url?: string; mirror_url?: string };

const ModelDetail: React.FC<{
  label: string;
  copyLabel: string;
  value: string;
  kit?: boolean;
  children?: React.ReactNode;
}> = ({ label, copyLabel, value, kit, children }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between gap-2 [&>button]:max-w-[60%]">
      <span className="min-w-0 font-semibold">{label}</span>
      <CopyButton kit={kit} value={value} copyLabel={copyLabel} />
    </div>
    {children}
  </div>
);

const CopyButton: React.FC<{ value: string; kit?: boolean; copyLabel?: string }> = ({ value, kit, copyLabel }) => {
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setOutcome('copied');
    } catch (error) {
      console.error('[ERROR] copy failed:', error);
      setOutcome('failed');
    }
    window.setTimeout(() => setOutcome(null), 2500);
  };
  const Button = kit ? SecondaryButton : 'button';
  const text = outcome === 'copied' ? t('agentCopied') : outcome === 'failed' ? t('manualCopyFailed') : t('agentCopy');
  return (
    <Button
      type="button"
      aria-label={copyLabel}
      onClick={() => void copy()}
      className={kit ? 'shrink-0' : `inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition-colors hover:border-pink-400 hover:text-pink-600 dark:border-white/10 ${outcome === 'failed' ? 'border-rose-300 text-rose-600 dark:text-rose-300' : 'border-zinc-200 text-zinc-600 dark:text-zinc-300'}`}
    >
      {outcome === 'copied' ? <Check size={11} /> : <Copy size={11} />}
      {copyLabel ? <span className="min-w-0" aria-live="polite">{text}</span> : text}
    </Button>
  );
};

const Address: React.FC<{ label: string; url: string; kit?: boolean }> = ({ label, url, kit }) => (
  <div className="flex items-start gap-2">
    <span className="w-24 shrink-0 text-zinc-500 dark:text-zinc-400">{label}</span>
    <a href={url} className="min-w-0 flex-1 break-all font-mono text-pink-600 hover:underline dark:text-pink-400">{url}</a>
    <CopyButton kit={kit} value={url} />
  </div>
);

/**
 * The files of the chosen set that are not on disk, each with its exact name, size and pinned address, and the
 * folder they go into: for a network the studio's own download does not get through, and for anyone who fetched
 * a file from the repository's latest revision, which can be another build under the same name.
 */
export const ManualDownloads: React.FC<{ files: ManualFile[]; folder?: string | null; mirror: boolean; kit?: boolean }> = ({ files, folder, mirror, kit }) => {
  const { t } = useI18n();
  if (files.length === 0) return null;
  const title = t('manualTitle').replace('{count}', String(files.length));
  const content = <>
      <p className="mt-2 text-zinc-500 dark:text-zinc-400">{t('manualHint')}{' '}<Hint text={t('manualHintMore')} /></p>
      <div className="mt-2 space-y-3">
        {files.map((file) => (
          <div key={file.id} className="space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="break-all font-mono font-semibold text-zinc-700 dark:text-zinc-200">{file.filename}</span>
              <span className="text-zinc-500 dark:text-zinc-400">{t('manualSize').replace('{bytes}', file.bytes.toLocaleString())}</span>
            </div>
            {file.url && <Address kit={kit} label="Hugging Face" url={file.url} />}
            {mirror && file.mirror_url && <Address kit={kit} label="HF-Mirror" url={file.mirror_url} />}
          </div>
        ))}
        {folder && (
          <div className="flex items-start gap-2 border-t border-zinc-200 pt-2 dark:border-white/10">
            <span className="w-24 shrink-0 text-zinc-500 dark:text-zinc-400">{t('manualFolder')}</span>
            <span className="min-w-0 flex-1 break-all font-mono text-zinc-700 dark:text-zinc-200">{folder}</span>
            <CopyButton kit={kit} value={folder} />
          </div>
        )}
      </div>
  </>;
  if (kit) return <Disclosure title={title}>{content}</Disclosure>;
  return (
    <details className="mt-2 rounded-lg border border-zinc-200 p-3 text-[11px] leading-5 dark:border-white/10">
      <summary className="cursor-pointer font-semibold text-zinc-700 dark:text-zinc-200">{title}</summary>
      {content}
    </details>
  );
};
