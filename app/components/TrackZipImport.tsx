import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { trackZipImportStrings } from '../i18n/trackZipImport';
import { apiUrl } from '../services/apiBase';
import { formatSize } from '../services/fileSize';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';

type Track = {
  index: number;
  title: string;
  caption: string;
  lyrics: string;
  extension: string;
  bytes: number;
  song_id: string;
};
type Preview = { sha256: string; items: Track[] };
type Archive = Preview & { file: File; usedIds: ReadonlySet<string> };

function isPreview(value: unknown): value is Preview {
  if (!value || typeof value !== 'object') return false;
  const { sha256, items } = value as Partial<Preview>;
  return typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256)
    && Array.isArray(items) && items.every((item, index) =>
      item && item.index === index && typeof item.title === 'string'
      && typeof item.caption === 'string' && typeof item.lyrics === 'string'
      && typeof item.extension === 'string' && !!item.extension.trim()
      && Number.isSafeInteger(item.bytes) && item.bytes > 0
      && typeof item.song_id === 'string' && !!item.song_id.trim());
}

function readResults(value: unknown, indices: number[], usedIds: ReadonlySet<string>) {
  if (!value || typeof value !== 'object' || !('results' in value)
    || !Array.isArray(value.results) || value.results.length !== indices.length) return null;
  const failures = new Map<number, string>();
  const ids = new Set(usedIds);
  for (const [position, result] of value.results.entries()) {
    if (!result || result.index !== indices[position]) return null;
    if ('error' in result) {
      if ('id' in result || typeof result.error !== 'string' || !result.error.trim()) return null;
      failures.set(result.index, result.error);
    } else {
      if (typeof result.id !== 'string' || !result.id.trim() || ids.has(result.id)) return null;
      ids.add(result.id);
    }
  }
  return { errors: failures, usedIds: ids };
}

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pink-500';

export function TrackZipImport({ onImported }: { onImported?: (count: number) => void }) {
  const { language } = useI18n();
  const text = trackZipImportStrings[language];
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [reading, setReading] = useState(false);
  const [working, setWorking] = useState(false);
  const [archive, setArchive] = useState<Archive | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [failures, setFailures] = useState(new Map<number, string>());
  const [imported, setImported] = useState(0);
  const [problem, setProblem] = useState<{ key: 'size' | 'unsupported' | 'failed' | 'unknown'; detail?: string } | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function reset() {
    pending.current?.abort();
    setReading(false);
    setProblem(null);
    setArchive(null);
    setSelected(new Set());
    setFailures(new Map());
    setImported(0);
  }

  async function preview(file: File) {
    if (submitting.current) return;
    reset();
    if (!/\.zip$/i.test(file.name) || !file.size || file.size > 1024 ** 3) {
      setProblem({ key: 'size' });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setReading(true);
    try {
      const body = new FormData();
      body.append('archive', file);
      const response = await fetch(apiUrl('/v1/imports/tracks/preview'), { method: 'POST', body, signal });
      const data = await response.json();
      if (signal.aborted) return;
      if (response.status !== 200 || !isPreview(data)) {
        setProblem({ key: 'unsupported', detail: typeof data?.error === 'string' ? data.error : undefined });
        return;
      }
      setArchive({ file, sha256: data.sha256, items: data.items, usedIds: new Set(data.items.map(item => item.song_id)) });
      setSelected(new Set(data.items.map(item => item.index)));
    } catch (error) {
      if (!signal.aborted) setProblem({ key: 'unsupported', detail: String(error) });
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }

  async function apply() {
    if (!archive || submitting.current || !selected.size || problem?.key === 'unknown') return;
    submitting.current = true;
    setWorking(true);
    setProblem(null);
    const indices = archive.items.filter(item => selected.has(item.index)).map(item => item.index);
    let count = 0;
    try {
      const body = new FormData();
      body.append('archive', archive.file);
      body.append('selection', JSON.stringify({ sha256: archive.sha256, indices }));
      const response = await fetch(apiUrl('/v1/imports/tracks'), { method: 'POST', body });
      const data = await response.json();
      if (!response.ok && typeof data?.error === 'string' && data.error.trim()) {
        setProblem({ key: 'failed', detail: data.error });
        return;
      }
      const result = response.status === 200 ? readResults(data, indices, archive.usedIds) : null;
      if (!result) {
        setProblem({ key: 'unknown' });
        return;
      }
      const { errors, usedIds } = result;
      count = indices.length - errors.size;
      const remaining = new Map(failures);
      for (const index of indices) {
        if (errors.has(index)) remaining.set(index, errors.get(index)!);
        else remaining.delete(index);
      }
      setFailures(remaining);
      setSelected(new Set(errors.keys()));
      setImported(total => total + count);
      setArchive({ ...archive, usedIds, items: archive.items.filter(item => !selected.has(item.index) || errors.has(item.index)) });
    } catch (error) {
      setProblem({ key: 'unknown', detail: String(error) });
    } finally {
      submitting.current = false;
      setWorking(false);
    }
    if (count) onImported?.(count);
  }

  const locked = working || problem?.key === 'unknown';
  const retry = selected.size > 0 && [...selected].every(index => failures.has(index));
  return <section aria-label={text.title} className="min-w-0 space-y-3 rounded-lg border border-zinc-200 p-4 text-sm text-zinc-900 dark:border-white/10 dark:text-zinc-100">
    <h3 className="font-semibold">{text.title}</h3>
    <p className="text-xs text-zinc-600 dark:text-zinc-400">{text.hint}</p>
    <input hidden type="file" accept=".zip" aria-label={text.choose} ref={input} disabled={working}
      onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void preview(file);
      }} />
    <div className="flex flex-wrap gap-2">
      <SecondaryButton className={focus} disabled={working} onClick={() => input.current?.click()}>{text.choose}</SecondaryButton>
      {(reading || archive) && <SecondaryButton className={focus} disabled={working} onClick={reset}>{text.cancel}</SecondaryButton>}
    </div>
    {archive && <p className="break-all text-xs">{archive.file.name}</p>}
    <div role="status">
      {reading && text.preview}
      {working && text.working}
      {archive && !archive.items.length && !imported && text.empty}
      {imported > 0 && <p>{text.imported}: {imported}</p>}
      {failures.size > 0 && <p>{text.failed}: {failures.size}</p>}
    </div>
    {problem && <p role="alert" className="break-words text-red-700 dark:text-red-300">{text[problem.key]} {problem.detail}</p>}
    {archive && archive.items.length > 0 && <>
      <div className="flex flex-wrap gap-2">
        <SecondaryButton className={focus} disabled={locked} onClick={() => setSelected(new Set(archive.items.map(item => item.index)))}>{text.all}</SecondaryButton>
        <SecondaryButton className={focus} disabled={locked} onClick={() => setSelected(new Set())}>{text.clear}</SecondaryButton>
      </div>
      <ul className="max-h-64 overflow-y-auto divide-y divide-zinc-200 dark:divide-white/10">
        {archive.items.map(item => <li key={item.index}>
          <label className="flex items-start gap-3 p-2">
            <input type="checkbox" className={`mt-1 shrink-0 accent-pink-600 ${focus}`} disabled={locked}
              checked={selected.has(item.index)} onChange={event => {
                const next = new Set(selected);
                if (event.target.checked) next.add(item.index);
                else next.delete(item.index);
                setSelected(next);
              }} />
            <span className="min-w-0 flex-1 break-words">
              <span className="font-semibold">{item.title.trim() ? item.title : text.untitled}</span>
              <span className="block text-xs">{formatSize(item.bytes, language)}</span>
              <span className="line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">{item.caption}</span>
              {failures.has(item.index) && <span className="block text-xs text-red-700 dark:text-red-300">{failures.get(item.index)}</span>}
            </span>
          </label>
        </li>)}
      </ul>
      <PrimaryButton className={focus} disabled={locked || !selected.size} onClick={() => void apply()}>
        {retry ? text.retry : text.apply} ({selected.size})
      </PrimaryButton>
    </>}
  </section>;
}
