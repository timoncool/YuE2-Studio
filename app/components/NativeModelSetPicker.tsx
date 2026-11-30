import React, { useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { CheckCircle2, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { settingsTails } from '../i18n/settingsTails';
import { apiUrl } from '../services/apiBase';
import { poll } from '../services/poll';
import { useStudioConnection } from '../services/studioQueries';
import type { NativeProfile, SetDownload } from '../services/nativeMusicProfiles';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';

type Engine = 'acestep-cpp' | 'minimaxmusic-cpp' | 'yue2-cpp';
type PickerProfile = NativeProfile & { requires?: string[]; requires_cuda13?: boolean };
/** YuE2's own setup download: one job, the set's files by component id. */
type SetupJob = { profile_id: string | null; status: 'downloading' | 'completed' | 'cancelled' | 'failed'; downloaded_bytes: number; total_bytes: number; error?: string | null };
type Runtime = { supported: boolean; installed?: boolean; bytes?: number; download?: SetDownload | null };
type Phase = 'idle' | 'engine' | 'model';

async function answer(response: Response): Promise<Record<string, unknown>> {
  const body = (await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); })) as Record<string, unknown> | null;
  if (!response.ok) throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`);
  if (!body) throw new Error(`HTTP ${response.status}: invalid download state`);
  return body;
}

/**
 * The quality of a native model and the one button that brings it: the engine first when it is missing, then the
 * set's weights, with one bar for both. The main sets are offered with the one this card holds best marked; the
 * variants for particular cards wait under "all variants".
 */
export function NativeModelSetPicker({ engine, name, profiles, selected, engineInstalled, onSelect, onChanged, onReady, onRemove, partial, onDiscardPartial, connectionShownByParent = false }: {
  engine: Engine;
  name: string;
  profiles: PickerProfile[];
  /** Where the owner of the sets can delete them: a downloaded set, and the files of one left half-way. */
  onRemove?: (id: string) => void;
  partial?: (id: string) => boolean;
  onDiscardPartial?: (id: string) => void;
  selected?: NativeProfile;
  engineInstalled: boolean;
  connectionShownByParent?: boolean;
  onSelect: (id: string) => void;
  onChanged: () => void;
  /** The chosen set has every file now: the pair it belongs to can be asked for again. */
  onReady?: () => void;
}) {
  const { language } = useI18n();
  const { offline } = useStudioConnection();
  const text = nativeModelSetStrings[language];
  const [showAll, setShowAll] = useState(() => Boolean(selected?.advanced));
  const [phase, setPhase] = useState<Phase>('idle');
  const [starting, setStarting] = useState(false);
  const [runtime, setRuntime] = useState<Runtime>();
  const [download, setDownload] = useState<SetDownload | null>();
  const [error, setError] = useState<Failure | null>(null);
  const runtimeCancellation = useRef({ pending: false });
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; }, [onChanged]);
  const readied = useRef(onReady);
  useEffect(() => { readied.current = onReady; }, [onReady]);
  // YuE2 ships its engine with the studio and downloads its sets through the studio's setup
  const setup = engine === 'yue2-cpp';
  const runtimeUrl = apiUrl(`/v1/music/native/${engine}/runtime`);
  const installUrl = apiUrl(`/v1/music/native/${engine}/profiles/install`);
  const gb = (bytes: number) => new Intl.NumberFormat(language, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(bytes / 2 ** 30);
  const label = (profile: NativeProfile) => profile.labels?.[language] ?? profile.labels?.en ?? profile.label;

  useEffect(() => {
    if (selected?.installing) setPhase(current => current === 'idle' ? 'model' : current);
  }, [selected?.id, selected?.installing]);

  useEffect(() => {
    if (engineInstalled || setup || offline) return;
    const abort = new AbortController();
    void fetch(runtimeUrl, { signal: abort.signal }).then(answer).then(body => {
      if (!abort.signal.aborted) setRuntime(body as Runtime);
    }).catch(problem => {
      if (!abort.signal.aborted && !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
    });
    return () => abort.abort();
  }, [engineInstalled, offline, runtimeUrl, setup]);

  useEffect(() => {
    if (phase === 'idle' || starting || offline) return;
    const abort = new AbortController();
    const canRead = () => !abort.signal.aborted;
    const stop = poll(async () => {
      try {
        if (phase === 'engine') {
          const cancellation = runtimeCancellation.current;
          if (cancellation.pending) return;
          const state = await answer(await fetch(runtimeUrl, { signal: abort.signal })) as Runtime;
          if (!canRead() || cancellation !== runtimeCancellation.current) return;
          setRuntime(state);
          setDownload(state.download);
          if (state.installed) {
            setStarting(true);
            setPhase('model');
            setDownload(undefined);
            changed.current();
            try {
              await startWeights();
            } catch (problem) {
              if (!connectionShownByParent || !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
              setPhase('idle');
            } finally {
              setStarting(false);
            }
          } else if (state.download?.done && state.download.error) {
            setError(failureOf('nativeSet', state.download.error));
            setPhase('idle');
          }
          return;
        }
        if (setup) {
          const status = await answer(await fetch(apiUrl('/setup/status'), { signal: abort.signal }));
          if (!canRead()) return;
          const active = status.active as SetupJob | null | undefined;
          const job = active?.profile_id === selected?.id ? active : undefined;
          const installed = new Set((status.installed_components as string[] | undefined) ?? []);
          setDownload(job ? { downloaded_bytes: job.downloaded_bytes, total_bytes: job.total_bytes, done: job.status !== 'downloading', error: job.error } : undefined);
          if (selected?.components?.every(id => installed.has(id))) {
            setPhase('idle');
            changed.current();
            readied.current?.();
          } else if (!job || job.status === 'failed' || job.status === 'cancelled') {
            if (job?.status === 'failed') setError(failureOf('nativeSet', job.error));
            setPhase('idle');
          }
          return;
        }
        const catalog = await answer(await fetch(apiUrl(`/v1/music/native/${engine}/profiles`), { signal: abort.signal }));
        if (!canRead()) return;
        const row = (catalog.profiles as NativeProfile[] | undefined)?.find(profile => profile.id === selected?.id);
        setDownload(row?.download);
        if (row?.ready) {
          setPhase('idle');
          changed.current();
          readied.current?.();
        } else if (row?.download?.done && row.download.error) {
          setError(failureOf('nativeSet', row.download.error));
          setPhase('idle');
        }
      } catch (problem) {
        if (canRead() && !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      }
    }, 1000);
    return () => { abort.abort(); stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, starting, offline, engine, runtimeUrl, selected?.id, connectionShownByParent]);

  async function startWeights() {
    if (!selected) return;
    if (setup) {
      await answer(await fetch(apiUrl('/setup/download'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ profile_id: selected.id }),
      }));
      return;
    }
    const body = await answer(await fetch(installUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: selected.id }),
    }));
    if (body.ready === true) {
      setPhase('idle');
      changed.current();
      readied.current?.();
    }
  }

  async function begin() {
    setStarting(true);
    setError(null);
    setDownload(undefined);
    try {
      if (!engineInstalled) {
        runtimeCancellation.current = { pending: false };
        setPhase('engine');
        const body = await answer(await fetch(runtimeUrl, { method: 'POST' }));
        if (body.started !== true && body.installed !== true) throw new Error(typeof body.error === 'string' ? body.error : text.failed);
        return;
      }
      setPhase('model');
      await startWeights();
    } catch (problem) {
      if (!connectionShownByParent || !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      setPhase('idle');
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    const cancellingRuntime = phase === 'engine';
    if (cancellingRuntime) {
      if (runtimeCancellation.current.pending) return;
      runtimeCancellation.current = { pending: true };
      setStarting(true);
    }
    const cancellation = runtimeCancellation.current;
    try {
      const response = await (setup
        ? fetch(apiUrl('/setup/cancel'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        : cancellingRuntime
        ? fetch(runtimeUrl, { method: 'DELETE' })
        : fetch(installUrl, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: selected?.id }) }));
      if (!response.ok) await answer(response);
      setPhase('idle');
    } catch (problem) {
      if (!(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      return;
    } finally {
      if (cancellingRuntime) {
        cancellation.pending = false;
        setStarting(false);
      }
    }
    if (cancellingRuntime) {
      try {
        const state = await answer(await fetch(runtimeUrl)) as Runtime;
        if (cancellation === runtimeCancellation.current) setRuntime(state);
      } catch (problem) {
        if (cancellation === runtimeCancellation.current && !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      }
    }
  }

  const main = profiles.filter(profile => !profile.advanced);
  const advanced = profiles.filter(profile => profile.advanced);
  const shown = showAll ? profiles : main;
  const ready = engineInstalled && selected?.ready === true;
  const engineBytes = engineInstalled ? 0 : runtime?.bytes ?? 0;
  const total = engineBytes + (selected?.ready ? 0 : selected?.missing_bytes ?? selected?.total_bytes ?? 0);
  const percent = download?.total_bytes ? Math.min(100, Math.floor(100 * download.downloaded_bytes / download.total_bytes)) : null;
  const busy = phase !== 'idle';

  return (
    <fieldset disabled={offline} className={`min-w-0 space-y-2 ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
      <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{text.quality}</legend>
      <div role="radiogroup" aria-label={text.quality} className="space-y-1">
        {shown.map(profile => (
          <div key={profile.id} className="flex items-center gap-1">
          <label className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
            profile.id === selected?.id ? 'border-pink-500 bg-pink-500/5' : 'border-zinc-200 hover:border-pink-300 dark:border-white/10'}`}>
            <input type="radio" name={`${engine}-set`} value={profile.id} className="accent-pink-600" checked={profile.id === selected?.id}
              disabled={busy} onChange={() => onSelect(profile.id)} />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{label(profile)}</span>
              {profile.vram_gb ? <span className="ml-1.5 text-xs text-zinc-500 dark:text-zinc-400">{text.fromVram(new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(profile.vram_gb))}</span> : null}
              {(profile.requires?.includes('cuda13') || profile.requires_cuda13) && (
                <span className="block text-xs text-zinc-500 dark:text-zinc-400">{settingsTails[language].needsCuda13}</span>
              )}
            </span>
            {profile.recommended && <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">{text.recommended}</span>}
            {!profile.ready && partial?.(profile.id) && <span className="shrink-0 text-[10px] font-semibold text-amber-600 dark:text-amber-300">{text.partial}</span>}
            {profile.ready && engineInstalled && <CheckCircle2 size={14} className="shrink-0 text-emerald-500" aria-hidden />}
          </label>
          {onRemove && profile.ready && !busy && (
            <button type="button" onClick={() => onRemove(profile.id)} aria-label={text.removeSet(label(profile))} title={text.removeSet(label(profile))}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-rose-500/10 hover:text-rose-600 dark:text-zinc-400">
              <Trash2 size={15} aria-hidden />
            </button>
          )}
          {onDiscardPartial && !profile.ready && partial?.(profile.id) && !busy && (
            <button type="button" onClick={() => onDiscardPartial(profile.id)} aria-label={text.discardPartial} title={text.discardPartial}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-rose-500/10 hover:text-rose-600 dark:text-zinc-400">
              <Trash2 size={15} aria-hidden />
            </button>
          )}
          </div>
        ))}
      </div>
      {advanced.length > 0 && !showAll && (
        <button type="button" className="min-h-6 text-xs font-medium text-zinc-500 hover:text-pink-600 dark:text-zinc-400" onClick={() => setShowAll(true)}>
          {text.allVariants}
        </button>
      )}
      {selected && (ready ? (
        <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-300">
          <CheckCircle2 size={14} aria-hidden />{text.ready}
        </p>
      ) : busy ? (
        <div>
          <WorkProgress label={`${phase === 'engine' ? text.engineStage : text.modelStage}${download?.total_bytes ? ` · ${text.of(gb(download.downloaded_bytes), gb(download.total_bytes))}` : ''}`} percent={percent} />
          <SecondaryButton className="mt-2" disabled={starting} onClick={() => void cancel()}>{text.cancel}</SecondaryButton>
        </div>
      ) : (
        <PrimaryButton className="w-full" onClick={() => void begin()}>
          {text.download(name, gb(total))}
        </PrimaryButton>
      ))}
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </fieldset>
  );
}
