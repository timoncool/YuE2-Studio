import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Notice } from './kit/Notice';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Skeleton } from './kit/Skeleton';
import { errorNoteStrings } from '../i18n/errorNote';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { componentCatalogueStrings, engineCardStrings, enginePageStrings, showUnsupportedEngines } from '../i18n/enginePage';
import { apiUrl } from '../services/apiBase';
import type { PairStatus } from '../services/musicPair';
import { queryClient, SELF_READ, useCatalogue, useSetupStatus, useStudioConnection, type CatalogueModel } from '../services/studioQueries';
import { restartOrRecheck } from '../services/studioRestart';
import { isDesktop } from '../services/externalLinks';
import { engineCardText } from '../i18n/engineCards';
import { musicSourceStrings, nativeMusicSourceStrings } from '../i18n/musicSource';
import { useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { NativeModelSetPicker } from './NativeModelSetPicker';
import { YueModelSetPicker } from './YueModelSetPicker';
import { NativeMusicRuntimeInstall } from './NativeMusicRuntimeInstall';
import { AudioCppModelInstall } from './HeartMuLaControls';
import { UpdatePlanView, type UpdatePlanHandle } from './UpdateScreen';
import { RvcNativeRuntime } from './RvcNativeRuntime';
import { CatalogBadge } from './kit/Catalog';
import { SecondaryButton } from './kit/Buttons';
import { FieldHint, FieldLabel } from './kit/FieldLabel';
import { Switch } from './kit/Switch';
import { ReasonDetails } from './kit/ReasonDetails';
import { ruFixSettings } from '../i18n/ruFixSettings';

const audioCppCatalogue = '/v1/music/audio-cpp/models';
const hotstepCatalogue = '/v1/music/native/hotstep/profiles';
const profileEngines = [
  { id: 'acestep-cpp', name: 'ACE-Step', path: '/v1/music/native/acestep-cpp/profiles' },
  { id: 'minimaxmusic-cpp', name: 'MiniMax Music3', path: '/v1/music/native/minimaxmusic-cpp/profiles' },
] as const;
const native = [
  ...profileEngines,
  { id: 'audio.cpp', name: 'audio.cpp', path: audioCppCatalogue },
  { id: 'hotstep', name: 'HOT-Step', path: hotstepCatalogue },
] as const;
type ProfileStatus = {
  engine_installed: boolean;
  adapter_runtime_update?: boolean;
  runtime_update_available?: boolean;
  selected_executable?: { path: string; source: 'local' | 'managed' } | null;
  profiles?: CatalogueModel[];
  models?: CatalogueModel[];
};
type RuntimeStatus = { supported: boolean; installed?: boolean; revision?: string; installed_revision?: string | null };
type RvcStatus = { installed: boolean; supported: boolean; reason?: string | null };
type ComponentsState = { sequence: number; published: string; source: 'built-in' | 'downloaded'; checked_at?: number | null; refresh_error?: string | null;
  refresh_problem?: 'unreachable' | 'not_found' | 'rejected' | null };
type CatalogueRefresh = { problem: ComponentsState['refresh_problem']; detail?: string | null } | 'unreachable';
function modelInstallPath(engine: string, path?: string | null) {
  if (engine === 'audio.cpp' && path === '/v1/music/audio-cpp/models/install') return path;
  if (engine === 'hotstep' && path && /^\/v1\/music\/native\/hotstep\/(?:[a-z0-9-]+\/)?install$/.test(path)) return path;
  if ((engine === 'acestep-cpp' || engine === 'minimaxmusic-cpp') && path === `/v1/music/native/${engine}/profiles/install`) return path;
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(apiUrl(path), { signal, headers: SELF_READ });
  const body = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body as T;
}

function value<T>(result?: PromiseSettledResult<T>): T | undefined {
  return result?.status === 'fulfilled' ? result.value : undefined;
}

function engineFailure(...results: (PromiseSettledResult<unknown> | undefined)[]): Failure | undefined {
  for (const result of results) {
    if (result?.status === 'rejected' && !(result.reason instanceof TypeError)) {
      return failureOf('engineStatus', result.reason);
    }
  }
}

/** One engine: its name and state at a glance, what it takes next, and the technical facts folded away. */
function EngineCard({ id, name, about, focused, status, inUse, details, detailsLabel, children }: {
  id: string;
  name: string;
  about?: string;
  focused: boolean;
  status: ReactNode;
  inUse?: ReactNode;
  details?: ReactNode;
  detailsLabel: string;
  children?: ReactNode;
}) {
  return (
    <li data-engine={id} aria-label={name} className={`space-y-3 rounded-2xl border p-4 ${focused ? 'border-pink-500' : 'border-zinc-200 dark:border-white/10'}`}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="mr-1 text-sm font-semibold text-zinc-900 dark:text-white">{name}</h4>
          {status}
          {inUse}
        </div>
        {about && <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{about}</p>}
      </div>
      {children}
      {details && (
        <details className="text-xs text-zinc-500 dark:text-zinc-400">
          <summary className="min-h-6 cursor-pointer select-none hover:text-pink-600">{detailsLabel}</summary>
          <div className="mt-1.5 space-y-1 break-all">{details}</div>
        </details>
      )}
    </li>
  );
}


/** ACE-Step and MiniMax: the same quality choice as in the create form, so the words, sizes and downloads match. */
function NativeEngineQuality({ engine, name, offline, onChanged }: { engine: 'acestep-cpp' | 'minimaxmusic-cpp'; name: string; offline: boolean; onChanged: () => void }) {
  const native = useNativeMusicProfiles(engine);
  const { profiles, profile, installed, loading, error } = native;
  const [lastProfiles, setLastProfiles] = useState<{ profiles: typeof profiles; installed: boolean }>();
  useEffect(() => {
    if (!loading && !error) setLastProfiles({ profiles, installed });
  }, [loading, error, profiles, installed]);
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) native.refresh();
    wasOffline.current = offline;
  }, [offline, native.refresh]);
  const previous = loading || error ? lastProfiles : undefined;
  const shown = previous?.profiles ?? profiles;
  const selected = previous ? shown.find(entry => native.selectedId ? entry.id === native.selectedId : entry.recommended) : profile;
  if (!shown.length) return null;
  return <NativeModelSetPicker engine={engine} name={name} profiles={shown} selected={selected} engineInstalled={previous?.installed ?? installed} connectionShownByParent
    onSelect={native.select} onChanged={() => { native.refresh(); onChanged(); }} />;
}

/** audio.cpp and HOT-Step: every model as a row with what it does, its state and its own download. */
function ModelRows({ engine, catalogue, models, onChanged, offline, setPendingInstalls }: {
  engine: string; catalogue: string; models: CatalogueModel[]; onChanged: () => void; offline: boolean;
  setPendingInstalls: Dispatch<SetStateAction<number>>;
}) {
  const { language } = useI18n();
  const text = engineCardText[language];
  const hints = musicSourceStrings[language].hintModels as Record<string, string>;
  return (
    <div className="space-y-1.5">
      <FieldLabel>{text.models}</FieldLabel>
      <FieldHint>{text.modelsHint}</FieldHint>
      <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 dark:divide-white/5 dark:border-white/10">
        {models.filter(model => model.ready || modelInstallPath(engine, model.install_path)).map(model => {
          const [title, ...rest] = (model.label ?? model.name ?? model.id).split(' · ');
          const installPath = modelInstallPath(engine, model.install_path);
          const quant = rest.filter(part => part !== 'HOT-Step').join(' · ').replace(/\s*\(experimental\)/i, '')
            .replace(/\b[A-Z][a-z]+\b/g, word => text.words[word] ?? word);
          const meta = [hints[model.id], quant, model.status === 'experimental' ? nativeMusicSourceStrings[language].experimental : ''].filter(Boolean).join(' · ');
          return (
            <li key={model.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-zinc-900 dark:text-white">{title}</span>
                {meta && <span className="block text-xs text-zinc-500 dark:text-zinc-400">{meta}</span>}
              </span>
              {installPath ? <AudioCppModelInstall secondary compact model={model.id} bytes={model.missing_bytes ?? 0} language={language} onInstalled={onChanged}
                offline={offline} windowRow={{ model, setPendingInstalls, downloadedLabel: text.downloaded }} target={{ catalogue, installPath, label: title }} />
                : <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{text.downloaded}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function EnginesAndUpdates({ focus }: { focus?: string }) {
  const { language, t } = useI18n();
  const { offline, failedPolls } = useStudioConnection();
  const desktop = isDesktop();
  const wasOffline = useRef(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const target = [...(list.current?.children ?? [])].find(item => item.getAttribute('data-engine') === focus);
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [focus, offline]);
  const [title, checking, unavailable] = enginePageStrings[language];
  const catalogueText = componentCatalogueStrings[language];
  const card = engineCardStrings[language];
  const text = engineCardText[language];
  const setup = useSetupStatus<{ ready?: boolean; engine_ready?: boolean }>(false);
  const [audioCppPending, setAudioCppPending] = useState(0);
  const [hotstepPending, setHotstepPending] = useState(0);
  const audioCpp = useCatalogue(audioCppCatalogue, { idleMs: audioCppPending > 0 ? 1_000 : 10_000, enabled: !offline });
  const hotstep = useCatalogue(hotstepCatalogue, { idleMs: hotstepPending > 0 ? 1_000 : 10_000, enabled: !offline });
  const catalogue = useQuery({
    queryKey: ['engine-page'],
    enabled: !offline,
    queryFn: async ({ client, queryKey, signal }) => {
      const reads = await Promise.allSettled([
        read<PairStatus>('/v1/music/pair', signal),
        read<{ executable?: string | null; executable_source?: string; in_effect?: { backend?: string } }>('/engine/options', signal),
        read<RvcStatus>('/v1/rvc/native/runtime', signal),
        read<ProfileStatus>(profileEngines[0].path, signal),
        read<ProfileStatus>(profileEngines[1].path, signal),
        read<RuntimeStatus>('/v1/music/native/acestep-cpp/runtime', signal),
        read<RuntimeStatus>('/v1/music/native/minimaxmusic-cpp/runtime', signal),
        read<ComponentsState>('/v1/components', signal),
      ]);
      const [pair, local, rvc, aceProfile, minimaxProfile, ace, minimax, components] = reads;
      if (local.status === 'rejected' && reads.every(result => result.status === 'rejected' && result.reason instanceof TypeError)) {
        throw local.reason;
      }
      const componentsReadId = components.status === 'fulfilled'
        ? Symbol()
        : client.getQueryData<{ componentsReadId: symbol | undefined }>(queryKey)?.componentsReadId;
      return { pair, local, rvc, profiles: [aceProfile, minimaxProfile], ace, minimax, components, componentsReadId };
    },
    staleTime: 0,
  });
  const data = catalogue.data;
  const local = value(data?.local);
  const rvc = value(data?.rvc);
  const ace = value(data?.ace);
  const minimax = value(data?.minimax);
  const components = value(data?.components);
  const localFailure = engineFailure(data?.local);
  const rvcFailure = engineFailure(data?.rvc);
  const pairFailure = engineFailure(data?.pair);
  const componentsFailure = engineFailure(data?.components);
  const { refetch } = catalogue;
  useEffect(() => {
    if (wasOffline.current && !offline) {
      void refetch({ cancelRefetch: false });
      void queryClient.invalidateQueries({ queryKey: ['catalogue'] }, { cancelRefetch: false });
    }
    wasOffline.current = offline;
  }, [offline, refetch]);

  const [restarting, setRestarting] = useState(false);
  const [restartFailure, setRestartFailure] = useState<Failure | null>(null);
  const [refreshingCatalogue, setRefreshingCatalogue] = useState(false);
  const [refreshOutcome, setRefreshOutcome] = useState<{ readId: symbol | undefined; outcome: CatalogueRefresh }>();
  const updatePlan = useRef<UpdatePlanHandle>(null);
  async function recheck() {
    setRestarting(true);
    setRestartFailure(null);
    try {
      await restartOrRecheck();
    } catch (error) {
      setRestartFailure(failureOf(desktop ? 'studioRestart' : 'studioRecheck', error));
    } finally {
      setRestarting(false);
    }
  }

  async function refreshCatalogue(reloadPlan = false) {
    setRefreshingCatalogue(true);
    let attempt: { status: number; ok: boolean; body: (Partial<ComponentsState> & { error?: string }) | null } | undefined;
    try {
      const response = await fetch(apiUrl('/v1/components/refresh'), { method: 'POST', headers: SELF_READ });
      attempt = { status: response.status, ok: response.ok, body: await response.json() };
    } catch (error) {
      if (!(error instanceof TypeError)) console.error('[ERROR] Could not check the component catalogue:', error);
    }
    if (reloadPlan) void updatePlan.current?.reload();
    const result = await refetch();
    const next = result.isSuccess ? value(result.data.components) : undefined;
    let outcome: CatalogueRefresh;
    if (attempt?.ok && attempt.body) {
      outcome = { problem: attempt.body.refresh_problem, detail: attempt.body.refresh_error };
    } else if (attempt?.status === 502 && typeof attempt.body?.error === 'string' && next?.refresh_problem && attempt.body.error === next.refresh_error) {
      // The 502 body and catalogue status contain the same error for this attempt.
      outcome = { problem: next.refresh_problem, detail: next.refresh_error };
    } else {
      outcome = 'unreachable';
    }
    setRefreshOutcome({ readId: result.data?.componentsReadId, outcome });
    setRefreshingCatalogue(false);
  }
  const hasUnsupported = rvc?.supported === false
    || (ace?.supported === false && value(data?.profiles[0])?.engine_installed === false)
    || (minimax?.supported === false && value(data?.profiles[1])?.engine_installed === false);
  const refresh = async () => { await Promise.all([catalogue.refetch(), setup.refetch()]); };
  const busy = catalogue.isFetching || setup.isFetching || refreshingCatalogue;
  // one state in words: what the engine can do now, not three badges to add up
  const state = (installed: boolean | undefined, ready: boolean | undefined, unsupported = false) => unsupported
    ? <CatalogBadge tone="muted">{card.unsupported}</CatalogBadge>
    : installed === undefined ? <CatalogBadge tone="muted">{catalogue.isPending ? checking : unavailable}</CatalogBadge>
    : !installed ? <CatalogBadge tone="muted">{text.notInstalled}</CatalogBadge>
    : ready === false ? <CatalogBadge tone="muted">{text.noModel}</CatalogBadge>
    : <CatalogBadge tone="good">{text.ready}</CatalogBadge>;
  const inUse = <CatalogBadge>{text.inUse}</CatalogBadge>;
  const activePair = value(data?.pair)?.active;
  const activeId = activePair?.kind === 'native' ? activePair.engine : activePair?.kind === 'audio_cpp' ? 'audio.cpp' : activePair?.kind;
  const manualOutcome = refreshOutcome?.readId === data?.componentsReadId ? refreshOutcome?.outcome : undefined;
  const refreshUnreachable = manualOutcome === 'unreachable';
  const catalogueProblem = refreshUnreachable ? 'unreachable' : manualOutcome ? manualOutcome.problem : components?.refresh_problem;
  const catalogueWarning = catalogueProblem === 'unreachable' ? text.catalogueUnreachable
    : catalogueProblem === 'rejected' ? text.catalogueRejected : null;
  const catalogueDetail = refreshUnreachable ? undefined : manualOutcome ? manualOutcome.detail : components?.refresh_error;
  return (
    <section aria-label={title} className="space-y-4">
      {offline && <Notice tone="warn" role="status" title={t('serviceUnavailable')} text={text.modelsWindowOffline}
        action={failedPolls >= 3 ? { label: t(desktop ? 'shellRestartStudio' : 'studioOfflineRetry'), disabled: restarting, run: () => void recheck() } : undefined} />}
      {offline && restartFailure && <FailureNote compact failure={restartFailure} onClose={() => setRestartFailure(null)} />}
      {!offline && <UpdatePlanView ref={updatePlan} quietWhenEmpty connection="window" />}
      {pairFailure && <FailureNote compact failure={pairFailure} />}
      <div className="flex flex-wrap items-center gap-3">
        <SecondaryButton disabled={offline || busy} onClick={() => {
          void refreshCatalogue(true);
          void setup.refetch();
          void queryClient.invalidateQueries({ queryKey: ['catalogue', audioCppCatalogue], exact: true });
          void queryClient.invalidateQueries({ queryKey: ['catalogue', hotstepCatalogue], exact: true });
        }}><RefreshCw size={14} className={`mr-1.5 inline ${!offline && busy ? 'animate-spin' : ''}`} aria-hidden />{text.checkUpdates}</SecondaryButton>
        {hasUnsupported && <Switch label={showUnsupportedEngines[language]} checked={showUnsupported} onChange={setShowUnsupported} />}
      </div>
      {!offline && catalogueWarning && !(refreshUnreachable && componentsFailure) && (
        <Notice tone="warn" text={catalogueWarning} role="status"
          action={{ label: card.retry, disabled: refreshingCatalogue, run: () => void refreshCatalogue() }}>
          {catalogueDetail && <details className="text-[12px] text-[var(--color-muted)]">
            <summary className="cursor-pointer">{(errorNoteStrings[language as keyof typeof errorNoteStrings] ?? errorNoteStrings.en).details}</summary>
            <p className="mono mt-1 select-text break-words">{catalogueDetail}</p>
          </details>}
        </Notice>
      )}
      {offline && !data ? <Skeleton lines={4} /> :
      <fieldset disabled={offline} className={`min-w-0 ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
      <ul ref={list} className="grid gap-3" aria-label={title}>
        <EngineCard id="local" name="YuE2" about={text.about.local} focused={focus === 'local'} detailsLabel={text.versionAndFiles}
          status={state(local ? Boolean(local.executable || setup.data?.engine_ready) : undefined, setup.data?.ready)}
          inUse={activeId === 'local' ? inUse : undefined}
          details={local?.executable ? <>
            <p>{local.executable_source === 'settings' || local.executable_source === 'environment' ? text.facts.executable : text.facts.executableFile}: {local.executable}{local.executable_source === 'environment' && <> · {t('engineBinEnvOverride')}</>}</p>
            {local.in_effect?.backend && <p>{text.facts.computesOn}: {local.in_effect.backend.toUpperCase()}</p>}
          </> : undefined}>
          {localFailure && <FailureNote compact failure={localFailure} />}
          <YueModelSetPicker manage connectionShownByParent onChanged={() => void refresh()} />
        </EngineCard>
        {native.map((engine, index) => {
          const modelCatalogue = engine.id === 'audio.cpp' ? audioCpp : engine.id === 'hotstep' ? hotstep : null;
          const profileRead = data?.profiles[index];
          const profile = value(profileRead);
          const models = modelCatalogue ? modelCatalogue.data?.models : profile?.profiles ?? profile?.models;
          const modelReadError = modelCatalogue?.error;
          const ready = models ? models.some(model => model.ready) : undefined;
          const runtimeRead = engine.id === 'acestep-cpp' ? data?.ace : engine.id === 'minimaxmusic-cpp' ? data?.minimax : undefined;
          const runtime = value(runtimeRead);
          const statusFailure = engineFailure(profileRead, runtimeRead);
          const installedRevision = runtime?.installed_revision ?? (runtime?.installed ? runtime.revision : undefined);
          const unsupported = runtime?.supported === false && profile?.engine_installed === false;
          if (unsupported && !showUnsupported && focus !== engine.id) return null;
          const local = profile?.selected_executable?.source === 'local' ? profile.selected_executable.path : null;
          const sets = engine.id === 'acestep-cpp' || engine.id === 'minimaxmusic-cpp';
          return <EngineCard key={engine.id} id={engine.id} name={engine.name} about={text.about[engine.id]} focused={focus === engine.id} detailsLabel={text.versionAndFiles}
            status={state(modelCatalogue ? modelCatalogue.data?.engine_installed : profile?.engine_installed, ready, unsupported)} inUse={activeId === engine.id ? inUse : undefined}
            details={local || installedRevision || (runtime?.revision && runtime.revision !== installedRevision) ? <>
              {local && <p>{text.facts.executable}: {local}</p>}
              {installedRevision && <p>{text.facts.version}: {installedRevision.slice(0, 12)}</p>}
              {runtime?.revision && runtime.revision !== installedRevision && <p>{text.facts.available}: {runtime.revision.slice(0, 12)}</p>}
            </> : undefined}>
            {unsupported && <p className="text-xs text-zinc-500 dark:text-zinc-400">{text.noBuild}</p>}
            {sets && runtime?.supported && (profile?.runtime_update_available || (profile?.engine_installed && profile.adapter_runtime_update)) &&
              <div className="space-y-2">
                <p className="text-xs text-zinc-500 dark:text-zinc-400">{text.runtimeUpdateAvailable}</p>
                <NativeMusicRuntimeInstall engine={engine.id} update onInstalled={() => {
                  void refresh();
                  void updatePlan.current?.reload();
                  void queryClient.invalidateQueries({ queryKey: ['update-plan'] });
                }} />
              </div>}
            {statusFailure && <FailureNote compact failure={statusFailure} />}
            {sets && !unsupported && <NativeEngineQuality engine={engine.id} name={engine.name} offline={offline} onChanged={() => void refresh()} />}
            {modelCatalogue?.data && modelCatalogue.data.models.length > 0 && <ModelRows engine={engine.id} catalogue={engine.path}
              models={modelCatalogue.data.models} onChanged={() => void refresh()} offline={offline}
              setPendingInstalls={engine.id === 'audio.cpp' ? setAudioCppPending : setHotstepPending} />}
            {!offline && modelReadError && !(modelReadError instanceof TypeError) &&
              <FailureNote compact failure={failureOf('audioCppModels', modelReadError)} />}
          </EngineCard>;
        })}
        {(rvc?.supported !== false || showUnsupported || focus === 'rvc') &&
          <EngineCard id="rvc" name="RVC" about={text.about.rvc} focused={focus === 'rvc'} detailsLabel={text.versionAndFiles}
            status={state(rvc?.installed, undefined, rvc?.supported === false)}>
            {rvcFailure && <FailureNote compact failure={rvcFailure} />}
            {rvc?.supported === false && rvc.reason && <Notice variant="plain" tone="info" role={null} text={ruFixSettings[language].rvcUnsupported}>
              <ReasonDetails text={rvc.reason} />
            </Notice>}
            {rvc?.supported && !rvc.installed && <RvcNativeRuntime onInstalled={refresh} disabled={offline} />}
          </EngineCard>}
      </ul>
      </fieldset>}
      {!offline && componentsFailure && <FailureNote compact failure={componentsFailure}
        hint={refreshUnreachable ? text.catalogueUnreachable : undefined}
        action={refreshOutcome ? { label: card.retry, disabled: refreshingCatalogue, run: () => void refreshCatalogue() } : undefined} />}
      {components && <p className="text-xs text-zinc-500 dark:text-zinc-400">
        {text.catalogue}: {catalogueText.list(components.sequence, new Date(components.published).toLocaleDateString(language))}
        {components.source === 'built-in' && <> · {catalogueText.builtIn}</>}
        {components.checked_at && <> · {catalogueText.checked(new Date(components.checked_at * 1000).toLocaleString(language))}</>}
      </p>}
    </section>
  );
}
