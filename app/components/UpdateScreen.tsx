import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { SecondaryButton } from './kit/Buttons';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { apiUrl } from '../services/apiBase';
import { formatSize } from '../services/fileSize';
import { ArrowRight, Check, Download, Loader2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { ManualRuntimeArchive, type RuntimeArchive } from './ManualDownloads';
import { poll } from '../services/poll';
import { nativeEngines } from '../services/nativeMusicProfiles';
import { useQuery } from '@tanstack/react-query';
import { queryClient, SELF_READ } from '../services/studioQueries';
import { errorNoteStrings } from '../i18n/errorNote';
import { updateHintStrings, updateRuntimeLabel } from '../i18n/updateHints';
import { ruFixSettings } from '../i18n/ruFixSettings';
import type { TranslationKey } from '../i18n/translations';

type Row = { id: string; part: string; ids: string[]; name: string; from: string | null; to: string; bytes: number; download: number; reason_code: string; reason: string };
type Gone = { what: string; name: string; paths: string[]; size: number; reason_code: string; reason: string };
export type UpdatePlan = { version: string; updated: Row[]; added: Row[]; retired: Gone[]; download: number; freed: number; show: boolean };
type UpdateJob = {
  status: 'running' | 'done' | 'failed'; error: string | null; manual_archive?: RuntimeArchive | null;
  active_native_runtime?: { engine: string } | null; updated: Row[]; added: Row[];
};
type UpdateAnswer = { plan: UpdatePlan; job: UpdateJob | null; restart_to_apply?: boolean };
type ActionFailure = Failure & { conflictedPlan?: UpdatePlan };
export type UpdatePlanHandle = { reload: () => Promise<void> };

/** The window's words for the reasons of the release's table of changes, by their codes. */
const WHY: Record<string, TranslationKey> = {
  'crisperwhisper': 'updateWhyCrisperwhisper',
  'transcribe-avx2': 'updateWhyTranscribeAvx2',
  'llama': 'updateWhyLlama',
  'hotstep': 'updateWhyHotstep',
  'cublas-wheel': 'updateWhyCublasWheel',
  'faster-whisper-gone': 'updateWhyFasterWhisperGone',
  'parakeet-onnx-gone': 'updateWhyParakeetOnnxGone',
  'ort-cpu': 'updateWhyOrtCpu',
  'ort-gpu-gone': 'updateWhyOrtGpuGone',
  'demucs-audiocpp': 'updateWhyDemucsAudiocpp',
  'audiocpp-server': 'updateWhyAudiocppServer',
  'audiocpp-cuda': 'updateWhyAudiocppCuda',
  'htdemucs-onnx-gone': 'updateWhyHtdemucsOnnxGone',
  'midi-audiocpp': 'updateWhyMidiAudiocpp',
  'vae-rs-decoder': 'updateWhyVaeRsDecoder',
  'newer': 'updateWhyNewer',
  'unused': 'updateWhyUnused',
};


async function answer(response: Response): Promise<UpdateAnswer> {
  const body = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body as UpdateAnswer;
}

export const readUpdatePlan = () => fetch('/setup/update', { headers: SELF_READ }).then(answer);

/** How many parts the update would download or replace: the number on the sidebar's Models and engines. */
export function useUpdateCount(): number {
  const plan = useQuery({ queryKey: ['update-plan'], queryFn: readUpdatePlan, refetchInterval: 10 * 60_000 }, queryClient).data?.plan;
  return plan ? plan.updated.length + plan.added.length : 0;
}

/** The update screen's plan: three groups, the totals and one button that downloads it all and then removes what is
 * no longer needed. `onDone` follows a finished update; `onLater` is given where the screen can be put off. */
export const UpdatePlanView: React.FC<{
  onDone?: () => void; onLater?: () => void; quietWhenEmpty?: boolean; connection?: 'own' | 'window'; ref?: React.Ref<UpdatePlanHandle>;
}> = ({ onDone, onLater, quietWhenEmpty = false, connection = 'own', ref }) => {
  const { t, language } = useI18n();
  const bytes = (value: number) => formatSize(value, language);
  const [state, setState] = useState<UpdateAnswer | null>(null);
  const [planError, setPlanError] = useState<Failure | null>(null);
  const [actionError, setActionError] = useState<ActionFailure | null>(null);
  const [starting, setStarting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const windowConnection = connection === 'window';
  const plan = state?.plan ?? null;
  const readGeneration = useRef(0);
  const pendingRead = useRef<{ generation: number; request: Promise<UpdateAnswer> } | null>(null);
  const pendingApply = useRef<Promise<void> | null>(null);
  const read = useCallback((accept: (next: UpdateAnswer) => void, fresh = false) => {
    if (fresh) readGeneration.current += 1;
    const generation = readGeneration.current;
    if (pendingRead.current?.generation !== generation) {
      const request = readUpdatePlan().finally(() => {
        if (pendingRead.current?.generation === generation) pendingRead.current = null;
      });
      pendingRead.current = { generation, request };
    }
    return pendingRead.current.request.then(next => {
      if (generation !== readGeneration.current) return;
      const job = next.job;
      if (job?.status === 'done') {
        setActionError(failure => {
          const requested = failure?.conflictedPlan;
          if (!requested || requested.version !== next.plan.version) return failure;
          // The server can restore an earlier job when planning fails.
          const completedRows = [...job.updated, ...job.added];
          const pendingRows = [...next.plan.updated, ...next.plan.added];
          const downloadsFinished = [...requested.updated, ...requested.added].every(wanted => {
            const matches = (row: Row) => row.part === wanted.part && row.id === wanted.id && row.to === wanted.to;
            return completedRows.some(row => matches(row) && wanted.ids.every(id => row.ids.includes(id)))
              && !pendingRows.some(matches);
          });
          const retirementsPending = next.plan.retired.some(row => requested.retired.some(wanted => wanted.what === row.what));
          return downloadsFinished && !retirementsPending ? null : failure;
        });
      }
      accept(next);
    }, problem => {
      if (generation === readGeneration.current && (!windowConnection || !(problem instanceof TypeError))) {
        setPlanError(failureOf('updatePlan', problem));
      }
    });
  }, [windowConnection]);
  const load = useCallback((fresh = false) => read(next => {
    setState(next);
    setPlanError(null);
  }, fresh), [read]);
  useImperativeHandle(ref, () => ({
    reload: async () => {
      if (pendingApply.current) await pendingApply.current;
      await load(true);
    },
  }), [load]);
  useEffect(() => { if (!windowConnection) void load(); }, [load, windowConnection]);
  useEffect(() => {
    if (windowConnection && !plan && !planError) return poll(load, 5_000);
  }, [load, windowConnection, plan, planError]);

  const running = state?.job?.status === 'running';
  // a parent that renders every second hands a new onDone each time; the poll must not restart with it
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  useEffect(() => {
    if (!running) return;
    return poll(() => read(next => {
      setState(next);
      if (next.job?.status === 'done') onDoneRef.current?.();
    }), 1000);
  }, [read, running]);

  const apply = () => {
    if (!plan || pendingApply.current) return;
    setPlanError(null);
    setActionError(null);
    setStarting(true);
    let conflicted = false;
    pendingApply.current = fetch('/setup/update/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(response => {
        conflicted = response.status === 409;
        return answer(response);
      })
      .then(next => {
        readGeneration.current += 1;
        setState(next);
        if (next.job?.status === 'done') onDone?.();
      })
      .catch(problem => {
        if (!windowConnection || !(problem instanceof TypeError)) {
          const failure = failureOf('appUpdate', problem);
          setActionError(conflicted ? { ...failure, conflictedPlan: plan } : failure);
        }
      })
      .finally(() => {
        pendingApply.current = null;
        setStarting(false);
      });
  };
  const later = () => {
    void fetch('/setup/update/seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then((response) => (response.ok ? onLater?.() : response.json().then((body) => setActionError(failureOf('updateLater', body?.error ?? `HTTP ${response.status}`)))))
      .catch((problem: unknown) => setActionError(failureOf('updateLater', problem)));
  };
  const cancelRuntime = async (engine: string) => {
    setActionError(null);
    setCancelling(true);
    try {
      const response = await fetch(apiUrl(`/v1/music/native/${engine}/runtime`), { method: 'DELETE' });
      const body = await response.json();
      if (!response.ok || typeof body?.cancelled !== 'boolean') {
        throw new Error(body?.error ?? `HTTP ${response.status}`);
      }
    } catch (problem) {
      setActionError(failureOf('componentCancel', problem));
    } finally {
      setCancelling(false);
    }
  };

  const job = state?.job ?? null;
  const reason = (code: string) => (WHY[code] ? t(WHY[code]) : ruFixSettings[language].updateWhyUnknown);
  const progress = (row: Row): number | null => (running && row.bytes > 0 && row.download > 0 && row.download < row.bytes
    ? ((row.bytes - row.download) / row.bytes) * 100 : null);
  const size = (row: Row) => (row.download === 0 ? t('updateRowDone')
    : running && row.download === row.bytes ? `${t('updateRowQueued')} · ${bytes(row.download)}` : bytes(row.download));
  // while the download runs, its rows stay on screen as they were when it began
  const updated = running && job ? job.updated : plan?.updated ?? [];
  const added = running && job ? job.added : plan?.added ?? [];
  const empty = plan != null && !running && plan.updated.length + plan.added.length + plan.retired.length === 0;
  const showApply = plan && !empty;
  const busy = running || starting;

  const group = (label: string, rows: React.ReactNode[]) => rows.length > 0 && (
    <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-white/10 dark:bg-suno-card">
      <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</p>
      <div className="space-y-2.5">{rows}</div>
    </div>
  );
  const line = (key: string, name: string, version: React.ReactNode, size: string, why: string, done: number | null, cancelEngine?: string) => (
    <div key={key}>
      <div className="flex items-center gap-2">
        <span className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{name}</span>
        {version}
        <span className="ml-auto shrink-0 text-xs tabular-nums text-zinc-500">{size}</span>
        {cancelEngine && (
          <SecondaryButton className="shrink-0" onClick={() => void cancelRuntime(cancelEngine)} disabled={cancelling}>
            {t('cancelDownload')}
          </SecondaryButton>
        )}
      </div>
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{why}</p>
      {done != null && (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10"><div className="h-full bg-pink-500" style={{ width: `${done}%` }} /></div>
      )}
    </div>
  );
  const version = (from: string | null, to: string, revision = false) => (
    <span title={revision ? (from ? `${from} → ${to}` : to) : undefined}
      className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[10.5px] text-zinc-500">
      {from && <>{revision ? from.slice(0, 8) : from}<ArrowRight size={11} className="shrink-0" /></>}{revision ? to.slice(0, 8) : to}
    </span>
  );
  const name = (row: Row) => row.part === 'native_music_runtime' && (row.id === 'acestep-cpp' || row.id === 'minimaxmusic-cpp')
    ? updateRuntimeLabel[language].replace('{engine}', nativeEngines[row.id]) : row.name;
  const cancelEngine = (row: Row) => running && row.part === 'native_music_runtime' && row.id === job?.active_native_runtime?.engine
    ? row.id : undefined;

  return (
    <div className="space-y-3">
      {actionError && <FailureNote compact={windowConnection} failure={actionError} onClose={() => setActionError(null)} />}
      {planError && (
        <FailureNote
          compact={windowConnection}
          failure={planError}
          onClose={plan ? () => setPlanError(null) : undefined}
          action={!plan ? { label: errorNoteStrings[language].retry, disabled: reloading, run: () => { setReloading(true); void load().finally(() => setReloading(false)); } } : undefined}
        />
      )}
      {job?.status === 'failed' && (
        <div className="space-y-2">
          <FailureNote compact={windowConnection} failure={failureOf('appUpdate', job.error)} hint={showApply ? updateHintStrings[language].resume : undefined} />
          <ManualRuntimeArchive archive={job.manual_archive} retryLabel={t('updateApply')} />
        </div>
      )}
      {job?.status === 'done' && empty && (
        <div className="flex gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          <Check size={16} className="mt-0.5 shrink-0" />{t('updateDone')}
        </div>
      )}
      {state?.restart_to_apply && (
        <Notice text={t('updateRestartToApply')} />
      )}
      {!plan && !planError && !quietWhenEmpty && <Loader2 size={18} className="animate-spin text-zinc-400" />}
      {empty && job?.status !== 'done' && !quietWhenEmpty && <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('updateNothing')}</p>}
      {group(t('updateUpdated'), updated.map((row) => line(`${row.part}-${row.id}`, name(row), version(row.from, row.to, row.part === 'native_music_runtime'), size(row), reason(row.reason_code), progress(row), cancelEngine(row))))}
      {group(t('updateAdded'), added.map((row) => line(`${row.part}-${row.id}`, row.name, version(null, row.to), size(row), reason(row.reason_code), progress(row), cancelEngine(row))))}
      {plan && group(t('updateRetired'), plan.retired.map((gone) => line(gone.what, gone.name, null, gone.size > 0 ? `−${bytes(gone.size)}` : '', reason(gone.reason_code), null)))}
      {showApply && (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={apply}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-pink-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-pink-500 disabled:opacity-40"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : plan.download > 0 ? <Download size={16} /> : <Check size={16} />}
            {t('updateApply')}
          </button>
          <span className="text-xs tabular-nums text-zinc-500">
            {[plan.download > 0 ? t('updateDownload').replace('{size}', bytes(plan.download)) : '', plan.freed > 0 ? t('updateFreed').replace('{size}', bytes(plan.freed)) : ''].filter(Boolean).join(' · ')}
          </span>
          {onLater && !busy && (
            <button type="button" onClick={later} className="ml-auto rounded-lg border border-zinc-300 px-3 py-2.5 text-sm text-zinc-600 hover:border-pink-400 hover:text-pink-600 dark:border-white/15 dark:text-zinc-300">
              {t('updateLater')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/** The screen at the first start of a release whose plan is not empty, built like the setup screen. */
export const UpdateScreen: React.FC<{ onLeave: () => void }> = ({ onLeave }) => {
  const { t, language } = useI18n();
  const bytes = (value: number) => formatSize(value, language);
  return (
    <div className="flex h-full w-full justify-center overflow-y-auto bg-white px-5 py-10 dark:bg-suno">
      <div className="w-full max-w-2xl">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-pink-500">
          <span className="h-2 w-2 rounded-full bg-pink-500 shadow-[0_0_10px_rgba(236,72,153,0.75)]" />
          {t('updateKicker')}
        </div>
        <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-zinc-900 dark:text-white">{t('updateTitle')}</h1>
        <p className="mb-5 mt-3 max-w-xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">{t('updateSubtitle')}</p>
        <UpdatePlanView onDone={onLeave} onLater={onLeave} />
      </div>
    </div>
  );
};
