import React, { useEffect, useRef, useState } from 'react';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { CheckCircle2, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { settingsTails } from '../i18n/settingsTails';
import { apiUrl } from '../services/apiBase';
import { poll } from '../services/poll';
import { useStudioConnection } from '../services/studioQueries';
import type { NativeProfile, SetDownload } from '../services/nativeMusicProfiles';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton, CancelWorkButton } from './kit/Buttons';
import { CatalogBadge } from './kit/Catalog';
import { Disclosure } from './kit/Disclosure';
import { FieldLabel } from './kit/FieldLabel';

type Engine = 'acestep-cpp' | 'minimaxmusic-cpp' | 'yue2-cpp';
type PickerProfile = NativeProfile & { requires?: string[]; requires_cuda13?: boolean; install_stage?: 'engine' | 'model' };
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
export function NativeModelSetPicker({ engine, name, profiles, selected, customSet, engineInstalled, onSelect, onChanged, onReady, onRemove, partial, onDiscardPartial, connectionShownByParent = false, settings = false }: {
  engine: Engine;
  name: string;
  profiles: PickerProfile[];
  /** Where the owner of the sets can delete them: a downloaded set, and the files of one left half-way. */
  onRemove?: (id: string) => void;
  partial?: (id: string) => boolean;
  onDiscardPartial?: (id: string) => void;
  selected?: PickerProfile;
  customSet?: { label: string; missingMessage: string | null; onSelect: () => void };
  engineInstalled: boolean;
  connectionShownByParent?: boolean;
  settings?: boolean;
  onSelect: (id: string) => void;
  onChanged: () => void;
  /** The chosen set has every file now: the pair it belongs to can be asked for again. */
  onReady?: () => void;
}) {
  const { language, t } = useI18n();
  const { offline } = useStudioConnection();
  const text = nativeModelSetStrings[language];
  const [showAll, setShowAll] = useState(() => Boolean(selected?.advanced));
  const [phase, setPhase] = useState<Phase>('idle');
  const [starting, setStarting] = useState(false);
  const [runtime, setRuntime] = useState<Runtime>();
  const [download, setDownload] = useState<SetDownload | null>();
  const [error, setError] = useState<Failure | null>(null);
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
    if (selected?.installing) setPhase(current => current === 'idle' ? selected.install_stage ?? 'model' : current);
  }, [selected?.id, selected?.installing, selected?.install_stage]);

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
          const state = await answer(await fetch(runtimeUrl, { signal: abort.signal })) as Runtime;
          if (!canRead()) return;
          setRuntime(state);
          setDownload(state.download);
          if (state.installed) {
            setPhase('model');
            setDownload(undefined);
            changed.current();
          } else if (state.download?.done && state.download.error) {
            if (state.download.error !== 'cancelled') setError(failureOf('nativeSet', state.download.error));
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
        if (!Array.isArray(catalog.profiles)) throw new Error('Invalid native profile response');
        const row = (catalog.profiles as PickerProfile[]).find(profile => profile.id === selected?.id);
        if (!row) throw new Error(`Missing native profile: ${selected?.id}`);
        setDownload(row.download);
        if (row.installing) return;
        if (catalog.engine_installed === true && row.ready) {
          setPhase('idle');
          changed.current();
          readied.current?.();
        } else if (row.download?.done && row.download.error) {
          if (row.download.error !== 'cancelled') setError(failureOf('nativeSet', row.download.error));
          setPhase('idle');
        }
      } catch (problem) {
        if (canRead() && !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      }
    }, 1000);
    return () => { abort.abort(); stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, starting, offline, engine, runtimeUrl, selected?.id]);

  async function begin(profile = selected) {
    if (!profile || busy || starting) return;
    setStarting(true);
    setError(null);
    setDownload(undefined);
    setPhase(setup || engineInstalled ? 'model' : 'engine');
    try {
      const body = await answer(await fetch(setup ? apiUrl('/setup/download') : installUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setup ? { profile_id: profile.id } : { model: profile.id }),
      }));
      if (!setup && body.ready === true) {
        setPhase('idle');
        changed.current();
        readied.current?.();
      } else if (body.install_stage === 'engine' || body.install_stage === 'model') {
        setPhase(body.install_stage);
      }
    } catch (problem) {
      if (!connectionShownByParent || !(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
      setPhase('idle');
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    if (!selected || starting) return;
    setStarting(true);
    try {
      const response = await (setup
        ? fetch(apiUrl('/setup/cancel'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        : fetch(installUrl, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: selected.id }) }));
      if (!response.ok) await answer(response);
      setPhase('idle');
    } catch (problem) {
      if (!(problem instanceof TypeError)) setError(failureOf('nativeSet', problem));
    } finally {
      setStarting(false);
    }
  }

  const main = profiles.filter(profile => !profile.advanced);
  const advanced = profiles.filter(profile => profile.advanced);
  const shown = !settings && showAll ? profiles : main;
  const options = customSet ? [customSet, ...shown] : shown;
  const selectedCustom = selected ? undefined : customSet;
  const ready = engineInstalled && (selected?.ready === true || selectedCustom?.missingMessage === null);
  const engineBytes = engineInstalled ? 0 : runtime?.bytes ?? 0;
  const total = engineBytes + (selected?.ready ? 0 : selected?.missing_bytes ?? selected?.total_bytes ?? 0);
  const percent = download?.total_bytes ? Math.min(100, Math.floor(100 * download.downloaded_bytes / download.total_bytes)) : null;
  const busy = phase !== 'idle';

  const renderOption = (option: (typeof options)[number]) => {
    const profile = 'id' in option ? option : undefined;
    const optionLabel = profile ? label(profile) : option.label;
    const checked = profile ? profile.id === selected?.id : Boolean(selectedCustom);
    const optionReady = 'ready' in option ? option.ready : option.missingMessage === null;
    const hasPartial = profile && !profile.ready && partial?.(profile.id);
    return (
      <div key={profile ? `profile:${profile.id}` : 'custom'} className="flex items-center gap-1">
        <label className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
          checked ? 'border-pink-500 bg-pink-500/5' : 'border-zinc-200 hover:border-pink-300 dark:border-white/10'}`}>
          <input type="radio" name={`${engine}-set`} value={profile?.id ?? 'custom'} className="accent-pink-600" checked={checked}
            disabled={busy} onChange={() => {
              if ('id' in option) onSelect(option.id);
              else option.onSelect();
            }} />
          <span className="min-w-0 flex-1">
            <span className="font-medium">{optionLabel}</span>
            {profile?.vram_gb ? <span className="ml-1.5 text-xs text-zinc-500 dark:text-zinc-400">{text.fromVram(new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(profile.vram_gb))}</span> : null}
            {(profile?.requires?.includes('cuda13') || profile?.requires_cuda13) && (
              <span className="block text-xs text-zinc-500 dark:text-zinc-400">{settingsTails[language].needsCuda13}</span>
            )}
          </span>
          {profile?.recommended && (settings ? <CatalogBadge tone="accent">{text.recommended[0].toLocaleUpperCase(language) + text.recommended.slice(1)}</CatalogBadge> : <span className="shrink-0 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">{text.recommended}</span>)}
          {hasPartial && <span className="shrink-0 text-[10px] font-semibold text-amber-600 dark:text-amber-300">{text.partial}</span>}
          {optionReady && (settings || engineInstalled) && <CheckCircle2 size={14} className="shrink-0 text-emerald-500" role={settings ? 'img' : undefined} aria-label={settings ? t('installed') : undefined} aria-hidden={!settings || undefined} />}
        </label>
        {onRemove && profile?.ready && !busy && (
          <SecondaryButton onClick={() => onRemove(profile.id)} aria-label={text.removeSet(optionLabel)} title={text.removeSet(optionLabel)}>
            <Trash2 size={15} aria-hidden />
          </SecondaryButton>
        )}
        {settings && profile && hasPartial && !busy && (
          <SecondaryButton onClick={() => {
            if (!checked) onSelect(profile.id);
            void begin(profile);
          }}>{t('partialResume')}</SecondaryButton>
        )}
        {onDiscardPartial && profile && hasPartial && !busy && (
          <SecondaryButton onClick={() => onDiscardPartial(profile.id)} aria-label={text.discardPartial} title={text.discardPartial}>
            <Trash2 size={15} aria-hidden />{settings && t('partialDiscard')}
          </SecondaryButton>
        )}
      </div>
    );
  };
  return (
    <fieldset disabled={offline} className={`min-w-0 space-y-2 ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
      {settings ? <legend><FieldLabel>{text.quality}</FieldLabel></legend>
        : <legend className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{text.quality}</legend>}
      <div role="radiogroup" aria-label={text.quality} className="space-y-1">
        {options.map(renderOption)}
        {settings && advanced.length > 0 && <Disclosure title={text.allVariants} open={selected?.advanced ? true : undefined}>
          <div className="space-y-1">{advanced.map(renderOption)}</div>
        </Disclosure>}
      </div>
      {!settings && advanced.length > 0 && !showAll && (
        <button type="button" className="min-h-6 text-xs font-medium text-zinc-500 hover:text-pink-600 dark:text-zinc-400" onClick={() => setShowAll(true)}>
          {text.allVariants}
        </button>
      )}
      {ready ? !settings && (
        <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-300">
          <CheckCircle2 size={14} aria-hidden />{text.ready}
        </p>
      ) : selectedCustom?.missingMessage ? (
        <ErrorNote compact text={selectedCustom.missingMessage} />
      ) : selected && (busy ? (
        <div>
          <WorkProgress label={`${phase === 'engine' ? text.engineStage : text.modelStage}${download?.total_bytes ? ` · ${text.of(gb(download.downloaded_bytes), gb(download.total_bytes))}` : ''}`} percent={percent} />
          <CancelWorkButton className="mt-2" label={text.cancel} showLabel disabled={starting} onClick={() => void cancel()} />
        </div>
      ) : (
        <PrimaryButton className={settings ? undefined : 'w-full'} onClick={() => void begin()}>
          {settings ? text.downloadSize(gb(total)) : text.download(name, gb(total))}
        </PrimaryButton>
      ))}
      {error && <FailureNote compact failure={error} onClose={() => setError(null)} />}
    </fieldset>
  );
}
