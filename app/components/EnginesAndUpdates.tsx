import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { Notice } from './kit/Notice';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Skeleton } from './kit/Skeleton';
import { errorNoteStrings } from '../i18n/errorNote';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { catalogueActions, componentCatalogueStrings, engineCardStrings, enginePageStrings, modelPageLabels } from '../i18n/enginePage';
import { apiUrl } from '../services/apiBase';
import { aceMusicEngineName } from '../services/nativeLibrary';
import type { PairStatus } from '../services/musicPair';
import { queryClient, SELF_READ, useCatalogue, useSetupStatus, useStudioConnection, type CatalogueModel } from '../services/studioQueries';
import { restartOrRecheck } from '../services/studioRestart';
import { isDesktop } from '../services/externalLinks';
import { engineCardText } from '../i18n/engineCards';
import { MUSIC_CATALOGUE_CHANGED, useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { NativeModelSetPicker } from './NativeModelSetPicker';
import { YueModelSetPicker, type YueActiveDownload } from './YueModelSetPicker';
import { ModelRow, CatalogueModelRow, modelInstallPath, type ModelVariant } from './ModelRows';
import { UpdatePlanView, type UpdatePlan, type UpdatePlanHandle } from './UpdateScreen';
import { RvcNativeRuntime } from './RvcNativeRuntime';
import { CatalogBadge, CatalogSegments } from './kit/Catalog';
import { SecondaryButton } from './kit/Buttons';
import { Disclosure } from './kit/Disclosure';
import { Switch } from './kit/Switch';
import { ReasonDetails } from './kit/ReasonDetails';
import { RecipeAttribution } from './MusicRecipeControls';
import { recipeCatalogue, recipeEngineName, recipeKey, type MusicRecipe } from '../services/musicRecipes';
import { ruFixSettings } from '../i18n/ruFixSettings';
import { settingsTails } from '../i18n/settingsTails';

const audioCppCatalogue = '/v1/music/audio-cpp/models';
const hotstepCatalogue = '/v1/music/native/hotstep/profiles';
const aceMusicCatalogue = recipeCatalogue('acemusic-cpp');
const bridgeCatalogue = recipeCatalogue('recipe-v1');
const engineNames = {
  local: 'yue2.cpp',
  'acestep-cpp': 'acestep.cpp',
  'minimaxmusic-cpp': 'minimaxmusic.cpp',
  'audio.cpp': 'audio.cpp',
  hotstep: 'HOT-Step',
  'acemusic-cpp': aceMusicEngineName,
  'recipe-v1': 'Studio Runtime',
  rvc: 'RVC',
};
type EngineId = keyof typeof engineNames;
type PageTab = 'models' | 'engines' | 'storage';

const profileEngines = [
  { id: 'acestep-cpp', name: 'ACE-Step', path: '/v1/music/native/acestep-cpp/profiles' },
  { id: 'minimaxmusic-cpp', name: 'MiniMax Music3', path: '/v1/music/native/minimaxmusic-cpp/profiles' },
] as const;
const heading = 'text-sm font-semibold text-zinc-900 dark:text-white';
const modelGroups = ['vocals', 'instrumental', 'covers'] as const;
type ModelGroup = typeof modelGroups[number];
type Family = { name: string; group: ModelGroup; primary: EngineId; ids: readonly string[] };
type MusicCatalogueModel = CatalogueModel & { recipe?: MusicRecipe; description?: string; task?: string; supported?: boolean; installable?: boolean; profile_id?: string; quantization?: string };

const families: readonly Family[] = [
  { name: 'YuE2', group: 'vocals', primary: 'local', ids: ['yue2', 'hotstep-yue2-q4-k-m'] },
  { name: 'ACE-Step', group: 'vocals', primary: 'acestep-cpp', ids: ['ace_step', 'hotstep-ace-step-1.5'] },
  { name: 'MiniMax Music3', group: 'vocals', primary: 'minimaxmusic-cpp', ids: ['minimax_music3', 'hotstep-minimax-music3'] },
  { name: 'HeartMuLa', group: 'vocals', primary: 'audio.cpp', ids: ['heartmula', 'heartmula-3b-q8_0'] },
  { name: 'Stable Audio 3', group: 'instrumental', primary: 'audio.cpp', ids: ['stable_audio', 'stable-audio-3-medium'] },
  { name: 'Magenta RealTime 2', group: 'instrumental', primary: 'audio.cpp', ids: ['magenta_realtime_2'] },
  { name: 'MiniMax-H3', group: 'instrumental', primary: 'audio.cpp', ids: ['minimax_h3'] },
  { name: 'MiDashengLM-Gen', group: 'instrumental', primary: 'audio.cpp', ids: ['midashenglm_gen'] },
  { name: 'MuLaCover', group: 'covers', primary: 'audio.cpp', ids: ['mulacover', 'heartmula-mulacover'] },
  { name: 'Vevo2', group: 'covers', primary: 'audio.cpp', ids: ['vevo2'] },
  { name: 'SoulX-Singer SVS', group: 'covers', primary: 'audio.cpp', ids: ['soulx_singer', 'soulx_singer_svs'] },
  { name: 'SoulX-Singer SVC', group: 'covers', primary: 'audio.cpp', ids: ['soulx_singer_svc'] },
  { name: 'RVC', group: 'covers', primary: 'rvc', ids: ['rvc'] },
];

function familyOrder(name: string) {
  const index = families.findIndex(family => family.name === name);
  return index === -1 ? families.length : index;
}

function catalogueGroup(task?: string): ModelGroup {
  switch (task?.trim().toLowerCase().replace(/[\s-]+/g, '_')) {
    case 'vocals': case 'vocal': case 'songs_with_vocals': case 'song': case 'song_generation': return 'vocals';
    case 'covers': case 'cover': case 'voice': case 'singing': case 'voice_conversion': case 'svs': case 'svc': case 'tts': return 'covers';
    default: return 'instrumental';
  }
}

function familyOf(model: MusicCatalogueModel, title: string) {
  const id = model.id.toLowerCase().replace(/[_]+/g, '-');
  const name = title.toLowerCase();
  return families.find(family => family.ids.some(alias => alias.replace(/_/g, '-') === id))
    ?? families.find(family => name === family.name.toLowerCase() || name.startsWith(`${family.name.toLowerCase()} `));
}

type ProfileStatus = {
  engine_installed: boolean;
  selected_executable?: { path: string; source: 'local' | 'managed'; revision?: string | null } | null;
  profiles?: CatalogueModel[];
  models?: CatalogueModel[];
};
type RuntimeStatus = { supported: boolean; installed?: boolean; revision?: string; installed_revision?: string | null; reason?: string | null };
type RvcStatus = { installed: boolean; supported: boolean; reason?: string | null };
type EngineStatus = {
  installed?: boolean;
  unsupported?: boolean;
  builtIn?: boolean;
  version?: string | null;
  available?: string;
  executable?: string | null;
  ownBuild?: boolean;
  environment?: boolean;
  backend?: string;
  reason?: string | null;
};
type ComponentsState = { sequence: number; published: string; source: 'built-in' | 'downloaded'; checked_at?: number | null; refresh_error?: string | null;
  pending_sequence?: number | null; pending_changes?: string[]; skipped?: string[];
  refresh_problem?: 'unreachable' | 'not_found' | 'rejected' | null };
type CatalogueRefresh = { problem: ComponentsState['refresh_problem']; detail?: string | null } | 'unreachable';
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

function QualityModelCard({ id, engine, name, about, status, inUse, details, detailsLabel, alternatives, children }: {
  id: EngineId;
  engine?: EngineId;
  name: string;
  about?: string;
  status: ReactNode;
  inUse?: ReactNode;
  details?: ReactNode;
  detailsLabel: string;
  alternatives?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li data-model={id} aria-label={name} className="space-y-3 rounded-2xl border border-zinc-200 p-4 dark:border-white/10">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="mr-1 text-sm font-semibold text-zinc-900 dark:text-white">{name}</h4>
          {engine && <CatalogBadge tone="muted">{engineNames[engine]}</CatalogBadge>}
          {status}
          {inUse}
        </div>
        {about && <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{about}</p>}
      </div>
      {children}
      {alternatives}
      {details && <Disclosure title={detailsLabel}>
        <div className="space-y-2 break-words text-xs text-zinc-600 dark:text-zinc-400">{details}</div>
      </Disclosure>}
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
  return <NativeModelSetPicker engine={engine} name={name} profiles={shown} selected={selected} engineInstalled={previous?.installed ?? installed} settings connectionShownByParent
    onSelect={native.select} onChanged={() => { native.refresh(); onChanged(); }} />;
}

export type ModelsPageHandle = { showModels: () => void };

export function EnginesAndUpdates({ focus = '', ownStatus, ownDetails, storage, extras, modelRevision, yueDownload, ref }: {
  focus?: string; ownStatus?: ReactNode; ownDetails?: ReactNode; storage?: ReactNode; extras?: ReactNode; modelRevision?: string;
  ref?: Ref<ModelsPageHandle>;
  yueDownload?: YueActiveDownload;
}) {
  const { language, t } = useI18n();
  const { offline, failedPolls } = useStudioConnection();
  const desktop = isDesktop();
  const wasOffline = useRef(false);
  const [showUnsupported, setShowUnsupported] = useState(false);
  const [focusTab, focusId, focusModel] = focus.split(':');
  const engineFocus = focusTab === 'engines' ? focusId : undefined;
  const modelFocus = focusTab === 'models' ? focusId : undefined;
  const targetTab = engineFocus && (engineFocus === 'updates' || Object.prototype.hasOwnProperty.call(engineNames, engineFocus)) ? 'engines' : 'models';
  const [tab, setTab] = useState<PageTab>(targetTab);
  useImperativeHandle(ref, () => ({ showModels: () => setTab('models') }), []);
  const [plan, setPlan] = useState<UpdatePlan | null>(null);
  const enginePanel = useRef<HTMLElement>(null);
  const modelPanel = useRef<HTMLElement>(null);
  const rvcModelSlot = useRef<HTMLDivElement>(null);
  const rvcEngineSlot = useRef<HTMLDivElement>(null);
  const [rvcControls] = useState(() => document.createElement('div'));
  useEffect(() => {
    if (focus) setTab(targetTab);
  }, [focus, targetTab]);
  const [title, checking, unavailable] = enginePageStrings[language];
  const catalogueText = componentCatalogueStrings[language];
  const labels = modelPageLabels[language];
  const card = engineCardStrings[language];
  const text = engineCardText[language];
  const setup = useSetupStatus<{ ready?: boolean; engine_ready?: boolean; pending_catalogue?: number | null }>(false);
  const [applyFailed, setApplyFailed] = useState(false);
  const [newCatalogue, applyLabel, downloadsNote, skippedNote, applyError] = catalogueActions[language];
  const [audioCppPending, setAudioCppPending] = useState(0);
  const [hotstepPending, setHotstepPending] = useState(0);
  const [aceMusicPending, setAceMusicPending] = useState(0);
  const [bridgePending, setBridgePending] = useState(0);
  const aceMusic = useCatalogue(aceMusicCatalogue, { idleMs: aceMusicPending > 0 ? 1_000 : 10_000, enabled: !offline });
  const bridge = useCatalogue(bridgeCatalogue, { idleMs: bridgePending > 0 ? 1_000 : 10_000, enabled: !offline });
  const audioCpp = useCatalogue(audioCppCatalogue, { idleMs: audioCppPending > 0 ? 1_000 : 10_000, enabled: !offline });
  const hotstep = useCatalogue(hotstepCatalogue, { idleMs: hotstepPending > 0 ? 1_000 : 10_000, enabled: !offline });
  const pair = useQuery({
    queryKey: ['engine-page-pair'],
    queryFn: ({ signal }) => read<PairStatus>('/v1/music/pair', signal),
    enabled: !offline,
    refetchInterval: tab === 'models' ? 2_000 : false,
  });
  const { refetch: refetchPair } = pair;
  const catalogue = useQuery({
    queryKey: ['engine-page'],
    enabled: !offline,
    queryFn: async ({ client, queryKey, signal }) => {
      const reads = await Promise.allSettled([
        read<{ executable?: string | null; running_executable?: string | null; executable_source?: string; in_effect?: { backend?: string } }>('/engine/options', signal),
        read<RvcStatus>('/v1/rvc/native/runtime', signal),
        read<ProfileStatus>(profileEngines[0].path, signal),
        read<ProfileStatus>(profileEngines[1].path, signal),
        read<RuntimeStatus>('/v1/music/native/acestep-cpp/runtime', signal),
        read<RuntimeStatus>('/v1/music/native/minimaxmusic-cpp/runtime', signal),
        read<ComponentsState>('/v1/components', signal),
      ]);
      const [local, rvc, aceProfile, minimaxProfile, ace, minimax, components] = reads;
      if (local.status === 'rejected' && reads.every(result => result.status === 'rejected' && result.reason instanceof TypeError)) {
        throw local.reason;
      }
      const componentsReadId = components.status === 'fulfilled'
        ? Symbol()
        : client.getQueryData<{ componentsReadId: symbol | undefined }>(queryKey)?.componentsReadId;
      return { local, rvc, profiles: [aceProfile, minimaxProfile] as const, runtimes: [ace, minimax] as const, components, componentsReadId };
    },
    staleTime: 0,
  });
  const data = catalogue.data;
  const local = value(data?.local);
  const rvc = value(data?.rvc);
  const components = value(data?.components);
  const localFailure = engineFailure(data?.local);
  const rvcFailure = engineFailure(data?.rvc);
  const pairFailure = pair.error && !(pair.error instanceof TypeError) ? failureOf('engineStatus', pair.error) : undefined;
  const componentsFailure = engineFailure(data?.components);
  const { refetch } = catalogue;
  const pending = setup.data?.pending_catalogue;
  useEffect(() => {
    if (!offline && pending !== undefined && pending !== components?.pending_sequence && components)
      void refetch({ cancelRefetch: false });
  }, [offline, pending, refetch, components?.pending_sequence]);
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

  async function refreshCatalogue(reloadPlan = false, sequence?: number) {
    setApplyFailed(false);
    setRefreshingCatalogue(true);
    let attempt: { status: number; ok: boolean; body: (Partial<ComponentsState> & { error?: string }) | null } | undefined;
    try {
      const path = sequence === undefined ? 'refresh' : 'apply/' + sequence;
      const response = await fetch(apiUrl('/v1/components/' + path), { method: 'POST', headers: SELF_READ });
      attempt = { status: response.status, ok: response.ok, body: await response.json() };
    } catch (error) {
      if (!(error instanceof TypeError)) console.error('[ERROR] Could not check the component catalogue:', error);
    }
    void setup.refetch();
    if (sequence !== undefined && !attempt?.ok) {
      setApplyFailed(true);
      await refetch();
      setRefreshingCatalogue(false);
      return;
    }
    if (reloadPlan) void updatePlan.current?.reload();
    void refetchPair({ cancelRefetch: false });
    const result = await refetch();
    const next = result.isSuccess ? value(result.data.components) : undefined;
    let outcome: CatalogueRefresh;
    if (attempt?.ok && attempt.body) {
      outcome = { problem: attempt.body.refresh_problem, detail: attempt.body.refresh_error };
      if (!attempt.body.refresh_problem && !attempt.body.pending_sequence) {
        window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED));
      }
    } else if (attempt?.status === 502 && typeof attempt.body?.error === 'string' && next?.refresh_problem && attempt.body.error === next.refresh_error) {
      // The 502 body and catalogue status contain the same error for this attempt.
      outcome = { problem: next.refresh_problem, detail: next.refresh_error };
    } else {
      outcome = 'unreachable';
    }
    // Read the profiles once, after the refreshed snapshot has become active.
    // If the network failed, recheck the local installs against the previous snapshot.
    void queryClient.invalidateQueries({ queryKey: ['catalogue'] });
    setRefreshOutcome({ readId: result.data?.componentsReadId, outcome });
    setRefreshingCatalogue(false);
  }
  const refresh = useCallback(async () => {
    await Promise.all([refetch(), refetchPair({ cancelRefetch: false }), setup.refetch()]);
  }, [refetch, refetchPair, setup.refetch]);
  const busy = catalogue.isFetching || setup.isFetching || refreshingCatalogue;
  const unknownStatus = catalogue.isPending ? checking : unavailable;
  const modelStatus = (ready: boolean | undefined, unsupported = false) =>
    <CatalogBadge tone={ready && !unsupported ? 'good' : 'muted'}>
      {unsupported ? labels.unsupported : ready === undefined ? unknownStatus : ready ? text.ready : labels.needsDownload}
    </CatalogBadge>;
  const inUse = <CatalogBadge tone="accent">{text.inUse}</CatalogBadge>;
  const activePair = pair.data?.active;
  const activeId = activePair?.kind === 'native' ? activePair.engine : activePair?.kind;
  const variants = new Map<string, { name: string; group: ModelGroup; recipe?: MusicRecipe; variants: ModelVariant[] }>();
  const nativeEngines = profileEngines.map((engine, index) => {
    const profileRead = data?.profiles[index];
    const runtimeRead = data?.runtimes[index];
    const profile = value(profileRead);
    const runtime = value(runtimeRead);
    const installed = profile?.engine_installed ?? runtime?.installed;
    const unsupported = runtime?.supported === false && installed !== true;
    const executable = profile?.selected_executable;
    const version = executable ? executable.revision : runtime?.installed_revision ?? (runtime?.installed ? runtime.revision : undefined);
    return {
      ...engine,
      status: { installed, unsupported, version, available: runtime?.revision, executable: executable?.path,
        ownBuild: executable?.source === 'local', reason: runtime?.reason },
      ready: profile && (profile.engine_installed && (profile.profiles ?? profile.models)?.some(model => model.ready)),
      failure: engineFailure(profileRead, runtimeRead),
    };
  });
  let unsupportedCount = nativeEngines.filter(engine => engine.status.unsupported).length + Number(rvc?.supported === false);
  const unsupportedCatalogues = new Set<EngineId>();
  let modelAnchor = focusModel === undefined ? modelFocus : undefined;
  let focusedFamily: string | undefined;

  for (const [engine, engineName, path, result, setPendingInstalls] of [
    ['audio.cpp', engineNames['audio.cpp'], audioCppCatalogue, audioCpp, setAudioCppPending],
    ['hotstep', engineNames.hotstep, hotstepCatalogue, hotstep, setHotstepPending],
    ['acemusic-cpp', engineNames['acemusic-cpp'], aceMusicCatalogue, aceMusic, setAceMusicPending],
    ['recipe-v1', engineNames['recipe-v1'], bridgeCatalogue, bridge, setBridgePending],
  ] as const) {
    if (!result.data) continue;
    const models: MusicCatalogueModel[] = result.data.models;
    let unavailableModels = 0;
    for (const model of models) {
      const [catalogueTitle, ...parts] = (model.label ?? model.name ?? model.id).split(' · ');
      const recipe = model.recipe;
      const family = recipe ? undefined : familyOf(model, catalogueTitle);
      const focused = focusModel !== undefined && engine === modelFocus && (focusModel === model.id || focusModel === model.profile_id);
      const unsupported = model.supported === false || (!model.ready && !model.installing && (model.installable === false || (engine === 'hotstep' && model.install_path === null)));
      if (unsupported) unavailableModels += 1;
      if (unsupported && (family || recipe)) unsupportedCount += 1;
      if (unsupported && !showUnsupported && (family || recipe) && !focused) continue;
      const name = recipe?.title ?? family?.name ?? catalogueTitle;
      const title = model.profile_id?.startsWith('stable_audio_3_small_') && catalogueTitle === name ? `${name} Small` : catalogueTitle;
      const key = recipe ? recipeKey(recipe) : family?.name ?? model.id;
      if (focused) {
        const primary = family?.primary;
        focusedFamily = family?.name;
        modelAnchor = primary === 'local' || profileEngines.some(entry => entry.id === primary) ? primary : key;
      }
      const entry = variants.get(key) ?? { name, recipe, group: family?.group ?? (recipe?.lyrics ? 'vocals' : catalogueGroup(model.task)), variants: [] };
      if (!variants.has(key)) variants.set(key, entry);
      const quant = (parts.filter(part => part !== engineName).join(' · ') || model.quantization || '').replace(/\s*\(experimental\)/i, '')
        .replace(/\b[A-Z][a-z]+\b/g, word => text.words[word] ?? word);
      entry.variants.push({ engine, engineName: recipe ? recipeEngineName(engine, recipe) : engineName,
        catalogue: path, model, familyId: family?.ids[0], title: recipe?.variant ?? title,
        quant: recipe ? '' : quant, unsupported, setPendingInstalls,
        installPath: modelInstallPath(engine, model.install_path ?? (recipe && engine === 'audio.cpp' && model.installable ? '/v1/music/audio-cpp/models/install' : undefined)),
        inUse: (activePair?.kind === 'audio_cpp' && engine === 'audio.cpp' || activePair?.kind === 'native' && activePair.engine === engine)
          && (activePair.model === model.id || activePair.model === model.profile_id),
      });
    }
    if (result.data.engine_installed === false && unavailableModels > 0 && unavailableModels === models.length) {
      unsupportedCatalogues.add(engine);
      unsupportedCount += 1;
    }
  }

  const rows = (name: string, entries: ModelVariant[]) => (
    <ul aria-label={name} className="divide-y divide-zinc-100 dark:divide-white/5">
      {entries.map(variant => <CatalogueModelRow key={`${variant.engine}:${variant.model.id}`} variant={variant}
        onChanged={() => void refresh()} offline={offline} />)}
    </ul>
  );

  const otherEngines = (name: string, open?: boolean) => {
    const entry = variants.get(name);
    return entry && <Disclosure open={focusedFamily === name ? true : open} title={<>{labels.otherEngines}{entry.variants.some(variant => variant.inUse) && inUse}</>}>
      {rows(name, entry.variants)}
    </Disclosure>;
  };
  const manualOutcome = refreshOutcome?.readId === data?.componentsReadId ? refreshOutcome?.outcome : undefined;
  const refreshUnreachable = manualOutcome === 'unreachable';
  const catalogueProblem = refreshUnreachable ? 'unreachable' : manualOutcome ? manualOutcome.problem : components?.refresh_problem;
  const catalogueWarning = catalogueProblem === 'unreachable' ? text.catalogueUnreachable
    : catalogueProblem === 'rejected' ? text.catalogueRejected : null;
  const catalogueDetail = refreshUnreachable ? undefined : manualOutcome ? manualOutcome.detail : components?.refresh_error;
  const updateFinished = () => {
    void refresh();
    void queryClient.invalidateQueries({ queryKey: ['update-plan'], exact: true });
    void queryClient.invalidateQueries({ queryKey: ['catalogue'] });
  };
  const checkUpdates = () => {
    void refreshCatalogue(true);
  };
  // Different quants often share the same executable. Offer it once, only if
  // all model files are already present, and use the normal install/progress UI.
  const runtimeRows = new Map<string, ModelVariant>();
  for (const entry of variants.values()) {
    for (const variant of entry.variants) {
      const { model, engine } = variant;
      if (!model.weights_installed || model.runtime_installed !== false || !model.runtime_files?.length
        || variant.unsupported || !variant.installPath || model.catalogue_sequence !== components?.sequence) continue;
      const key = JSON.stringify([engine, ...model.runtime_files]);
      const prior = runtimeRows.get(key);
      if (!prior || (!prior.model.installing && (model.installing || variant.inUse))) {
        runtimeRows.set(key, { ...variant, title: entry.name });
      }
    }
  }
  const upToDate = !components?.pending_sequence && !runtimeRows.size && plan !== null && plan.updated.length + plan.added.length + plan.retired.length === 0;
  const engineUpdates = plan ? [...plan.updated, ...plan.added].filter(row =>
    row.part === 'native_music_runtime' || row.part === 'engine' || row.part === 'audiocpp').length : 0;
  const localInstalled = local ? Boolean(local.executable || setup.data?.engine_ready) : setup.data?.engine_ready;
  const rvcNeedsInstall = rvc?.supported === true && !rvc.installed;
  useLayoutEffect(() => {
    if (!rvcNeedsInstall) return;
    const slot = tab === 'engines' ? rvcEngineSlot.current : rvcModelSlot.current;
    // The portal target stays mounted when switching between the two entry points.
    slot?.append(rvcControls);
  }, [rvcNeedsInstall, rvcControls, tab]);
  const audioCppFailure = !offline && audioCpp.error && !(audioCpp.error instanceof TypeError) ? failureOf('audioCppModels', audioCpp.error) : undefined;
  const hotstepFailure = !offline && hotstep.error && !(hotstep.error instanceof TypeError) ? failureOf('audioCppModels', hotstep.error) : undefined;
  const managed = new Map<string, { id: EngineId; key: string; title: string; status: EngineStatus }>();
  for (const [id, catalogue] of [['acemusic-cpp', aceMusic], ['recipe-v1', bridge]] as const) {
    for (const model of (catalogue.data?.models ?? []) as (MusicCatalogueModel & { runtime_installed?: boolean })[]) {
      if (!model.recipe) continue;
      const key = id + ':' + (model.recipe.engine_key ?? id);
      const previous = managed.get(key);
      managed.set(key, { id, key, title: recipeEngineName(id, model.recipe), status: {
        installed: Boolean(previous?.status.installed || model.runtime_installed || model.ready),
        unsupported: (previous?.status.unsupported ?? true) && !model.ready && model.installable === false,
      } });
    }
  }
  const engineRows: { id: EngineId; key?: string; title?: string; status: EngineStatus; failure?: Failure }[] = [
    { id: 'local', status: { installed: localInstalled, builtIn: local?.executable_source === 'bundled',
      executable: local?.executable ?? local?.running_executable, ownBuild: local?.executable_source === 'settings' || local?.executable_source === 'environment',
      environment: local?.executable_source === 'environment', backend: local?.in_effect?.backend }, failure: localFailure },
    ...nativeEngines.map(({ id, status, failure }) => ({ id, status, failure })),
    { id: 'audio.cpp', status: { installed: audioCpp.data?.engine_installed, unsupported: unsupportedCatalogues.has('audio.cpp') }, failure: audioCppFailure },
    { id: 'hotstep', status: { installed: hotstep.data?.engine_installed, unsupported: unsupportedCatalogues.has('hotstep') }, failure: hotstepFailure },
    ...managed.values(),
    { id: 'rvc', status: { installed: rvc?.installed, unsupported: rvc?.supported === false, reason: rvc?.reason }, failure: rvcFailure },
  ];
  const storageTitle = settingsTails[language].storage;
  const skeleton = offline && !data;

  useLayoutEffect(() => {
    if (!focus || tab !== targetTab || skeleton) return;
    const anchor = tab === 'engines' ? engineFocus : modelAnchor;
    if (!anchor) return;
    const panel = tab === 'engines' ? enginePanel.current : modelPanel.current;
    const attribute = tab === 'engines' || modelFocus === 'rvc' ? 'data-engine' : 'data-model';
    const target = panel && Array.from(panel.querySelectorAll(`[${attribute}]`)).find(item => item.getAttribute(attribute) === anchor);
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [focus, tab, targetTab, skeleton, engineFocus, modelAnchor, modelFocus]);

  return (
    <section aria-label={title} className="space-y-4">
      {offline && <Notice tone="warn" role="status" title={t('serviceUnavailable')} text={text.modelsWindowOffline}
        action={failedPolls >= 3 ? { label: t(desktop ? 'shellRestartStudio' : 'studioOfflineRetry'), disabled: restarting, run: () => void recheck() } : undefined} />}
      {offline && restartFailure && <FailureNote compact failure={restartFailure} onClose={() => setRestartFailure(null)} />}
      {skeleton ? <Skeleton lines={4} /> :
        <fieldset disabled={offline} className={`min-w-0 space-y-5 ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
          {applyFailed && <Notice role="alert" text={applyError} />}
          {components?.pending_sequence != null && <Notice tone="info" title={newCatalogue + ' · ' + components.pending_sequence}
            text={downloadsNote} action={{ primary: true, label: applyLabel, disabled: refreshingCatalogue,
              run: () => void refreshCatalogue(true, components.pending_sequence!) }}>
            {components.pending_changes?.join(' · ')}
          </Notice>}
          {!!components?.skipped?.length && <Notice text={skippedNote}><details>
            <summary>{labels.details}</summary>{components.skipped.map(item => <div key={item}>{item}</div>)}
          </details></Notice>}
          {!!runtimeRows.size && <Notice tone="info" title={labels.engines} text={labels.needsDownload}>
            {rows(labels.updates, [...runtimeRows.values()])}
          </Notice>}
          <UpdatePlanView ref={updatePlan} connection="window" offline={offline} windowTitle={labels.updates}
            onPlan={setPlan} onDone={updateFinished} />
          <CatalogSegments<PageTab> value={tab} label={title} onChange={setTab} options={[
            { value: 'models', label: labels.shortNav },
            { value: 'engines', label: engineUpdates > 0 ? `${labels.engines} · ${engineUpdates}` : labels.engines },
            { value: 'storage', label: storageTitle },
          ]} />

          {!offline && tab !== 'storage' && ([['acemusic-cpp', aceMusic], ['recipe-v1', bridge]] as const).map(([id, result]) =>
            result.error && !(result.error instanceof TypeError) ? <div key={id}>
              <span className={heading}>{engineNames[id]}</span>
              <FailureNote compact failure={failureOf('engineStatus', result.error)} />
            </div> : null)}
          <section ref={modelPanel} aria-label={labels.shortNav} hidden={tab !== 'models'} className="space-y-5">
            {pairFailure && <FailureNote compact failure={pairFailure} />}
            {modelGroups.map(group => (
              <section key={group} aria-label={labels[group]} className="space-y-2">
                <h3 className={heading}>{labels[group]}</h3>
                <ul className="space-y-2">
                  {group === 'vocals' && <>
                    <QualityModelCard id="local" engine="local" name="YuE2" about={text.about.local} detailsLabel={labels.details}
                      status={modelStatus(localInstalled && setup.data?.ready)}
                      inUse={activeId === 'local' ? inUse : undefined} alternatives={otherEngines('YuE2')} details={ownDetails}>
                      {localFailure && <FailureNote compact failure={localFailure} />}
                      {ownStatus}
                      <YueModelSetPicker manage connectionShownByParent revision={modelRevision} activeDownload={yueDownload} onChanged={() => void refresh()} />
                    </QualityModelCard>
                    {nativeEngines.map(({ id, name, status, ready, failure }) => {
                      const showPrimary = !status.unsupported || showUnsupported || modelFocus === id;
                      if (!showPrimary && !variants.has(name)) return null;
                      return <QualityModelCard key={id} id={id} engine={showPrimary ? id : undefined} name={name} about={text.about[id]} detailsLabel={labels.details}
                        status={showPrimary && modelStatus(ready, status.unsupported)} inUse={activeId === id ? inUse : undefined}
                        alternatives={otherEngines(name, showPrimary ? undefined : true)}>
                        {failure && <FailureNote compact failure={failure} />}
                        {!status.unsupported && <NativeEngineQuality engine={id} name={name} offline={offline} onChanged={() => void refresh()} />}
                      </QualityModelCard>;
                    })}
                  </>}
                  {Array.from(variants.entries()).filter(([key, entry]) => entry.group === group && !families.some(family =>
                    family.name === key && (family.primary === 'local' || profileEngines.some(engine => engine.id === family.primary))))
                    .sort(([a], [b]) => familyOrder(a) - familyOrder(b))
                    .map(([key, entry]) => (
                      <li key={key} data-model={key} className="rounded-xl border border-zinc-200 dark:border-white/10">
                        {(entry.recipe || entry.variants.length > 1) && <h4 className="px-3 pt-2 text-sm font-semibold">{entry.name}</h4>}
                        {entry.recipe?.attribution && <div className="px-3 pt-1"><RecipeAttribution recipe={entry.recipe} /></div>}
                        {rows(entry.name, entry.variants)}
                      </li>
                    ))}
                  {group === 'covers' && (rvc?.supported !== false || showUnsupported || modelFocus === 'rvc') &&
                    <ModelRow engine="rvc" title="RVC" description={text.about.rvc}
                      status={modelStatus(rvc?.installed, rvc?.supported === false)}>
                      {rvcFailure && <FailureNote compact failure={rvcFailure} />}
                      {rvcNeedsInstall && <div ref={rvcModelSlot} />}
                    </ModelRow>}
                </ul>
                {group === 'instrumental' && <>
                  {audioCppFailure && <FailureNote compact failure={audioCppFailure} />}
                  {hotstepFailure && <FailureNote compact failure={hotstepFailure} />}
                </>}
              </section>
            ))}
            {extras && <Disclosure title={t('optionalExtras')} open={modelFocus === 'assistant' || modelFocus === 'karaoke' ? true : undefined}>
              <div className="space-y-2">{extras}</div>
            </Disclosure>}
          </section>

          <section ref={enginePanel} aria-label={labels.engines} hidden={tab !== 'engines'} className="space-y-3">
            <ul className="divide-y divide-zinc-100 rounded-xl border border-zinc-200 px-3 dark:divide-white/10 dark:border-white/10">
              {engineRows.map(({ id, key, title, status, failure }) => {
                if (status.unsupported && !showUnsupported && engineFocus !== id) return null;
                const hasDetails = status.executable || status.backend || status.unsupported || id === 'rvc' && rvcNeedsInstall;
                return <li key={key ?? id} data-engine={id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className={heading}>{title ?? engineNames[id]}</h3>
                    <CatalogBadge tone={status.installed && !status.unsupported ? 'good' : 'muted'}>
                      {status.unsupported ? labels.unsupportedEngine : status.installed === undefined ? unknownStatus : status.installed ? text.ready : text.notInstalled}
                    </CatalogBadge>
                    {status.builtIn && <span className="text-xs text-zinc-500">{labels.builtIn}</span>}
                    {status.version && <span title={status.version} className="text-xs text-zinc-500">{text.facts.version}: {status.version.slice(0, 12)}</span>}
                    {status.available && status.available !== status.version &&
                      <span title={status.available} className="text-xs text-zinc-500">{text.facts.available}: {status.available.slice(0, 12)}</span>}
                  </div>
                  {failure && <FailureNote compact failure={failure} />}
                  <Disclosure title={labels.details}>
                    <div className="space-y-2 break-words text-xs text-zinc-600 dark:text-zinc-400">
                      {status.executable && <p>{status.ownBuild ? text.facts.executable : text.facts.executableFile}: {status.executable}
                        {status.environment && <> · {t('engineBinEnvOverride')}</>}</p>}
                      {status.backend && <p>{text.facts.computesOn}: {status.backend.toUpperCase()}</p>}
                      {status.unsupported && <Notice variant="plain" tone="info" role={null} text={id === 'rvc' ? ruFixSettings[language].rvcUnsupported : text.noBuild}>
                        {status.reason && <ReasonDetails text={status.reason} />}
                      </Notice>}
                      {id === 'rvc' && rvcNeedsInstall && <div ref={rvcEngineSlot} />}
                      {!hasDetails && <p>{labels.noEngineDetails}</p>}
                    </div>
                  </Disclosure>
                </li>;
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              {(upToDate || components) && <p className="text-sm text-zinc-600 dark:text-zinc-400">
                {upToDate && labels.current}
                {components && <>{upToDate && ' · '}{catalogueText.list(components.sequence, new Date(components.published).toLocaleDateString(language))}
                  {components.source === 'built-in' && <> · {catalogueText.builtIn}</>}
                  {components.checked_at && <> · {catalogueText.checked(new Date(components.checked_at * 1000).toLocaleString(language))}</>}
                </>}
              </p>}
              <SecondaryButton className="ml-auto" disabled={offline || busy} onClick={checkUpdates}>
                <RefreshCw size={14} className={busy ? 'animate-spin' : undefined} aria-hidden />{text.checkUpdates}
              </SecondaryButton>
            </div>
            {!offline && catalogueWarning && !(refreshUnreachable && componentsFailure) && (
              <Notice tone="warn" text={catalogueWarning} role="status"
                action={{ label: card.retry, disabled: refreshingCatalogue, run: () => void refreshCatalogue(true) }}>
                {catalogueDetail && <Disclosure title={errorNoteStrings[language].details}>
                  <p className="mono mt-1 select-text break-words">{catalogueDetail}</p>
                </Disclosure>}
              </Notice>
            )}
            {!offline && componentsFailure && <FailureNote compact failure={componentsFailure}
              hint={refreshUnreachable ? text.catalogueUnreachable : undefined}
              action={refreshOutcome ? { label: card.retry, disabled: refreshingCatalogue, run: () => void refreshCatalogue(true) } : undefined} />}
            {unsupportedCount > 0 && <Switch label={`${labels.showUnsupported} (${unsupportedCount})`} checked={showUnsupported} onChange={setShowUnsupported} />}
          </section>
          <div hidden={tab !== 'storage'}>{storage}</div>
          {rvcNeedsInstall && createPortal(<RvcNativeRuntime onInstalled={refresh} disabled={offline} />, rvcControls)}
        </fieldset>}
    </section>
  );
}
