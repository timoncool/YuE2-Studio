import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { apiUrl } from '../services/apiBase';
import { formatGigabytes } from '../services/fileSize';
import { queryClient, useCatalogue, type CatalogueModel } from '../services/studioQueries';
import { useI18n } from '../context/I18nContext';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { createTextStrings } from '../i18n/ruFixCreateText';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton, CancelWorkButton } from './kit/Buttons';
import { FIELD_CONTROL, FieldLabel } from './kit/FieldLabel';
import { Download } from 'lucide-react';
import type { ToolDeviceSavePhase } from './ToolDevice';

export interface HeartMuLaOptions {
  temperature?: number;
  top_k?: number;
  codec_duration_sec?: number;
  codec_guidance_scale?: number;
}

type Setting = keyof HeartMuLaOptions;
export type HeartMuLaDraft = Record<Setting, string>;

export const emptyHeartMuLaDraft: HeartMuLaDraft = {
  temperature: '', top_k: '', codec_duration_sec: '', codec_guidance_scale: '',
};

const fields: readonly {name: Setting; placeholder: string; step: string}[] = [
  {name: 'temperature', placeholder: '1', step: 'any'},
  {name: 'top_k', placeholder: '50', step: '1'},
  {name: 'codec_duration_sec', placeholder: '29.76', step: 'any'},
  {name: 'codec_guidance_scale', placeholder: '1.25', step: 'any'},
];

const labels: Record<string, readonly string[]> = {
  en: ['Temperature', createTextStrings.en.createTopK, 'Codec chunk length (s)', 'Codec guidance'],
  ru: ['Температура', createTextStrings.ru.createTopK, 'Длина сегмента кодека (с)', 'CFG кодека'],
  zh: ['温度', createTextStrings.zh.createTopK, '编解码分段时长（秒）', '编解码引导强度'],
  ja: ['温度', createTextStrings.ja.createTopK, 'コーデックの区間長（秒）', 'コーデックのガイダンス'],
  ko: ['온도', createTextStrings.ko.createTopK, '코덱 구간 길이(초)', '코덱 가이던스'],
  pt: ['Temperatura', createTextStrings.pt.createTopK, 'Duração do trecho do codec (s)', 'Orientação do codec'],
  hu: ['Hőmérséklet', createTextStrings.hu.createTopK, 'Kodekrész hossza (mp)', 'Kodekirányítás'],
  de: ['Temperatur', 'Top-k', 'Codec-Blocklänge (s)', 'Codec-Guidance'],
  sl: ['Temperatura', 'Top-k', 'Dolžina bloka kodeka (s)', 'Vodenje kodeka'],
};

export function heartMuLaOptions(draft: HeartMuLaDraft): HeartMuLaOptions | undefined {
  const settings: HeartMuLaOptions = {};
  for (const {name} of fields) {
    const value = draft[name].trim();
    if (value) settings[name] = Number(value);
  }
  return Object.keys(settings).length ? settings : undefined;
}

export function heartMuLaDraft(options?: HeartMuLaOptions): HeartMuLaDraft {
  const draft = {...emptyHeartMuLaDraft};
  for (const {name} of fields) {
    if (options?.[name] !== undefined) draft[name] = String(options[name]);
  }
  return draft;
}

export function HeartMuLaControls({values, onChange, language = 'en'}: {
  values: HeartMuLaDraft;
  onChange: (values: HeartMuLaDraft) => void;
  language?: string;
}) {
  const names = labels[language] ?? labels.en;
  return (
    <div className="grid grid-cols-2 gap-2">
      {fields.map(({name, placeholder, step}, index) => (
        <label className="flex min-w-0 flex-col" key={name}>
          <FieldLabel>{names[index]}</FieldLabel>
          <input
            className={FIELD_CONTROL}
            type="number"
            min={name === 'top_k' ? 1 : 0}
            step={step}
            placeholder={placeholder}
            value={values[name]}
            onChange={event => onChange({...values, [name]: event.target.value})}
          />
        </label>
      ))}
    </div>
  );
}
const installLabels: Record<string, readonly [string, string]> = {
  en: ['Install HeartMuLa', 'Installing HeartMuLa…'],
  ru: ['Установить HeartMuLa', 'Установка HeartMuLa…'],
  zh: ['安装 HeartMuLa', '正在安装 HeartMuLa…'],
  ja: ['HeartMuLa をインストール', 'HeartMuLa をインストール中…'],
  ko: ['HeartMuLa 설치', 'HeartMuLa 설치 중…'],
  pt: ['Instalar HeartMuLa', 'Instalando HeartMuLa…'],
  hu: ['HeartMuLa telepítése', 'HeartMuLa telepítése…'],
  de: ['HeartMuLa installieren', 'HeartMuLa wird installiert …'],
  sl: ['Namesti HeartMuLa', 'Nameščam HeartMuLa …'],
};

type LegacyManagedModel = 'heartmula' | 'stable_audio' | 'stable-audio-3-medium' | 'heartmula-3b-q8_0'
  | 'hotstep-minimax-music3' | 'hotstep-ace-step-1.5' | 'hotstep-yue2-q4-k-m' | 'yue2' | 'ace_step' | 'soulx_singer' | 'soulx_singer_svc';
type ModelInstallTarget =
  | { model: LegacyManagedModel; target?: never }
  | { model: string; target: { catalogue: string; installPath: string; label: string; hissyfilter?: true; extra?: 'hoppou_v3' | 'tokenizer' } };

// A save and its catalogue verification can outlive the tool pane that started them.
const verifyingDevices = new Map<string, { stopWatching?: () => void }>();
const verificationListeners = new Set<() => void>();

function subscribeToDeviceVerification(notify: () => void) {
  verificationListeners.add(notify);
  return () => { verificationListeners.delete(notify); };
}

export function useAudioInstallDevice(url: string, refreshCatalogue?: () => Promise<unknown>) {
  const isVerifying = useCallback(() => verifyingDevices.has(url), [url]);
  const installDisabled = useSyncExternalStore(subscribeToDeviceVerification, isVerifying);

  function onDeviceSavePhase(phase: ToolDeviceSavePhase, deviceConfirmed?: boolean) {
    const current = verifyingDevices.get(url);
    const filter = { queryKey: ['catalogue', url], exact: true };
    if (phase === 'start') {
      current?.stopWatching?.();
      verifyingDevices.set(url, {});
      verificationListeners.forEach(notify => notify());
      void queryClient.cancelQueries(filter);
      return;
    }
    if (!current || (phase === 'failure' && !deviceConfirmed)) return;

    void (async () => {
      await queryClient.cancelQueries(filter);
      if (verifyingDevices.get(url) !== current) return;
      const cache = queryClient.getQueryCache();
      current.stopWatching = cache.subscribe(event => {
        if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual ||
          event.query !== cache.find(filter) || verifyingDevices.get(url) !== current) return;
        current.stopWatching?.();
        verifyingDevices.delete(url);
        verificationListeners.forEach(notify => notify());
      });
      if (refreshCatalogue) await refreshCatalogue();
      else await queryClient.invalidateQueries({ ...filter, refetchType: 'all' });
    })();
  }

  return { installDisabled, onDeviceSavePhase };
}

export type AudioInstallAttempt = { model: string; url: string; extraRequest?: AbortController } & (
  { phase: 'starting' } | { phase: 'pending'; updates: number; cancelled?: true }
);

type ModelInstallProps = ModelInstallTarget & {
  bytes: number;
  licenseUrl?: string;
  language: string;
  onInstalled: () => void;
  /** The card has its own main action, so the download is not drawn as one. */
  secondary?: true;
  /** The model's name stands beside the button, so the button says only the size. */
  compact?: true;
  /** The main action of a tool card: as wide as its words, like the action it stands in for. */
  fit?: true;
  offline?: boolean;
  idleMs?: number;
  canInstall?: boolean;
  installDisabled?: boolean;
  windowRow?: { downloadedLabel: string; model: CatalogueModel } & (
    { setPendingInstalls: Dispatch<SetStateAction<number>> } |
    { attempt: AudioInstallAttempt | null; setAttempt: Dispatch<SetStateAction<AudioInstallAttempt | null>>; refreshCatalogue: () => Promise<unknown> }
  );
};

const flashInstallPaths = {
  hoppou_v3: '/v1/music/recipes/audio.cpp/install',
  tokenizer: '/v1/music/recipes/acemusic-cpp/install',
} as const;

export function AudioCppModelInstall(props: ModelInstallProps) {
  const { target, model } = props;
  const extra = target?.extra;
  if (target && extra !== undefined) {
    const validRoute = extra === 'hoppou_v3'
      ? target.catalogue === '/v1/music/audio-cpp/models' && target.installPath === flashInstallPaths.hoppou_v3
      : extra === 'tokenizer' && target.catalogue === '/v1/music/recipes/acemusic-cpp/profiles' &&
        target.installPath === flashInstallPaths.tokenizer;
    if (!validRoute || target.hissyfilter || typeof model !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(model)) return null;
  }
  return <ModelInstall key={extra === undefined ? undefined : `${extra}:${model}`} {...props} />;
}

function ModelInstall({ model, bytes: modelBytes, language, onInstalled, target, secondary, compact, fit, offline = false, idleMs, windowRow, canInstall = true, installDisabled = false }: ModelInstallProps) {
  const [localAttempt, setLocalAttempt] = useState<AudioInstallAttempt | null>(null);
  const shared = windowRow && 'attempt' in windowRow ? windowRow : undefined;
  const attempt = shared ? shared.attempt : localAttempt;
  const setAttempt = shared ? shared.setAttempt : setLocalAttempt;
  const [error, setError] = useState<Failure | null>(null);
  const [dismissedDownload, setDismissedDownload] = useState<CatalogueModel['download']>();
  const [cancelling, setCancelling] = useState(false);
  const installed = useRef(onInstalled);
  installed.current = onInstalled;
  const offlineNow = useRef(offline);
  offlineNow.current = offline;
  const previous = useRef<{ model: string; url: string; ready: boolean | undefined } | undefined>(undefined);
  const { t } = useI18n();
  const hotstepHeart = model === 'heartmula-3b-q8_0';
  const hotstepMinimax = model === 'hotstep-minimax-music3';
  const hotstepAce = model === 'hotstep-ace-step-1.5';
  const hotstepYue = model === 'hotstep-yue2-q4-k-m';
  const hotstep = model === 'stable-audio-3-medium' || hotstepHeart || hotstepMinimax || hotstepAce || hotstepYue;
  const soulx = model === 'soulx_singer' ? 'SoulX-Singer SVS' : model === 'soulx_singer_svc' ? 'SoulX-Singer SVC' : undefined;
  const name = target?.label ?? soulx ?? (model === 'ace_step' ? 'ACE-Step 1.5 Turbo (audio.cpp)' : model === 'yue2' ? 'YuE2 (audio.cpp)' : hotstepYue ? 'YuE2 (HOT-Step)' : hotstepAce ? 'ACE-Step 1.5 Turbo (HOT-Step)' : hotstepMinimax ? 'MiniMax Music3 (HOT-Step)' : hotstepHeart ? 'HeartMuLa 3B (HOT-Step)' : hotstep ? 'Stable Audio 3 Medium (HOT-Step)' : model === 'stable_audio' ? 'Stable Audio 3' : 'HeartMuLa');
  const [install, installing] = (installLabels[language] ?? installLabels.en).map(label => label.replace('HeartMuLa', name));
  const url = target?.catalogue ?? (hotstep ? '/v1/music/native/hotstep/profiles' : '/v1/music/audio-cpp/models');
  const filterOnly = target?.hissyfilter === true;
  const extra = target?.extra;
  const managedByWindow = windowRow !== undefined;
  const flashId = url === '/v1/music/audio-cpp/models' ? 'hoppou_v3'
    : url === '/v1/music/recipes/acemusic-cpp/profiles' ? 'tokenizer' : undefined;
  const addonOnly = filterOnly || extra !== undefined;
  const validFilterRoute = url === '/v1/music/native/hotstep/profiles' &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(model) &&
    target?.installPath === `/v1/music/native/hotstep/${model}/install`;
  const installRow = useCallback((profile: CatalogueModel | undefined) => {
    if (!profile) return undefined;
    const flash = profile.flash_extra;
    if ((extra || (flashId && flash?.installing !== undefined)) &&
      profile.installing !== undefined && typeof profile.installing !== 'boolean') return undefined;
    if (flashId && flash?.installing !== undefined) {
      if (flash.id !== flashId || typeof flash.installing !== 'boolean') return undefined;
      // Models has only one row for both jobs; Create has a separate extra installer.
      if (!extra && flash.installing) return managedByWindow ? { ...profile, installing: true } : undefined;
      if (extra && !flash.installing && (!profile.ready || profile.installing)) return undefined;
    }
    if (!addonOnly) return profile;
    const installing = extra && flash?.installing !== undefined ? flash.installing : profile.installing;
    if (profile.id !== model || typeof profile.ready !== 'boolean' || (!profile.ready && installing !== true)) return undefined;
    if (filterOnly ? !validFilterRoute : profile.flash_extra?.id !== extra) return undefined;
    const addon = filterOnly ? profile.hissyfilter : profile.flash_extra;
    if (typeof addon?.ready !== 'boolean' || !Number.isSafeInteger(addon.missing_bytes) || addon.missing_bytes < 0) return undefined;
    // The shared profile can lose base readiness while the add-on downloads.
    return { ...profile, ready: profile.ready && addon.ready, installing };
  }, [addonOnly, extra, filterOnly, flashId, managedByWindow, model, validFilterRoute]);
  const queryKey = ['catalogue', url];
  const currentAttempt = attempt?.model === model && attempt.url === url ? attempt : undefined;
  const pending = currentAttempt?.phase === 'pending' ? currentAttempt : undefined;
  const waiting = currentAttempt !== undefined;
  const setPendingInstalls = windowRow && 'setPendingInstalls' in windowRow ? windowRow.setPendingInstalls : undefined;
  useEffect(() => {
    if (!waiting || !setPendingInstalls) return;
    setPendingInstalls(count => count + 1);
    return () => setPendingInstalls(count => count - 1);
  }, [waiting, setPendingInstalls]);
  const verifyWindowExtra = !!extra && !!windowRow && !!installRow(windowRow.model);
  const catalogue = useCatalogue(url, {
    // The sound-effects tool relies on its single-model status to notice installs started elsewhere.
    idleMs: waiting || url === '/v1/tools/sound-effects/model' ? 1_000 : idleMs,
    enabled: !offline && (!managedByWindow || verifyWindowExtra),
  });
  const statusRow = catalogue.data?.models.find(item => item.id === model);
  const sourceRow = windowRow && !extra ? windowRow.model : statusRow;
  const flashRow = flashId ? sourceRow?.flash_extra : undefined;
  const scopedFlash = flashRow?.installing !== undefined;
  const verifyFlash = !!extra || (!!flashRow && !managedByWindow);
  const verified = !verifyFlash || ((!managedByWindow || verifyWindowExtra) &&
    catalogue.isFetchedAfterMount && catalogue.isSuccess);
  const refreshingFlash = verifyFlash && catalogue.isFetching;
  const row = verified ? installRow(sourceRow) : undefined;
  const pendingReadAt = addonOnly && pending ? catalogue.dataUpdatedAt : undefined;
  const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  useEffect(() => {
    if (!pending) return;
    const latest = queryClient.getQueryState<NonNullable<typeof catalogue.data>>(['catalogue', pending.url]);
    if (latest?.status !== 'success' || latest.dataUpdateCount <= pending.updates) return;
    const confirmed = installRow(latest.data?.models.find(item => item.id === pending.model));
    const download = confirmed?.download;
    // The immediate refresh can still describe the previous attempt. An identical
    // failure on the next poll can share its object with that earlier download.
    const staleRetry = addonOnly && download === dismissedDownload && latest.dataUpdateCount === pending.updates + 1;
    const terminal = !staleRetry && (download?.done || download?.error);
    const settled = confirmed
      ? confirmed.installing || confirmed.ready || terminal || pending.cancelled || (!addonOnly && managedByWindow && !download)
      : addonOnly || scopedFlash;
    if (settled) {
      if (addonOnly && terminal && !pending.cancelled) setDismissedDownload(undefined);
      setAttempt(current => current === pending ? null : current);
    }
  }, [addonOnly, catalogue.isSuccess, dismissedDownload, installRow, managedByWindow, pending, pendingReadAt, scopedFlash, setAttempt, statusRow, updates]);
  const ready = row && row.ready && !row.installing && !waiting;
  const available = (!addonOnly && !flashRow) || !!row;
  const busy = available && (waiting || row?.installing);
  const download = row?.download;
  const showingWindowExtra = managedByWindow && !extra && flashRow?.installing === true;
  const windowExtra = showingWindowExtra && row && row.id === model && typeof model === 'string' &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(model) && !filterOnly ? flashId : undefined;
  const canCancel = showingWindowExtra ? !!windowExtra && !download?.done
    : (pending && !pending.cancelled && !scopedFlash) || (row?.installing && !download?.done);
  const progress = row?.installing && download && download.total_bytes > 0 && !download.done ? download : null;
  const percent = progress ? Math.min(100, Math.floor(100 * progress.downloaded_bytes / progress.total_bytes)) : null;
  const downloadError = !busy && download?.error && download.error !== 'cancelled' && download !== dismissedDownload
    ? failureOf('audioCppInstall', download.error) : null;
  const installError = error || downloadError;

  const notifyReady = useCallback((isReady: boolean | undefined) => {
    if (offline) return;
    const prior = previous.current;
    const wasReady = prior?.model === model && prior.url === url ? prior.ready : undefined;
    previous.current = { model, url, ready: isReady };
    if (isReady && (wasReady === false || (!managedByWindow && wasReady === undefined))) installed.current();
  }, [managedByWindow, model, offline, url]);

  useEffect(() => {
    if (verified) notifyReady(ready);
  }, [notifyReady, ready, verified]);

  async function start() {
    if (!canInstall || installDisabled || verifyingDevices.has(url) || offline || refreshingFlash || busy || !available) return;
    const extraRequest = extra ? new AbortController() : undefined;
    const starting: AudioInstallAttempt = { model, url, phase: 'starting', ...(extraRequest && { extraRequest }) };
    setAttempt(starting);
    setError(null);
    setDismissedDownload(download);
    try {
      const route = target?.installPath ?? (hotstep ? `/v1/music/native/hotstep/${hotstepYue ? 'yue2' : hotstepAce ? 'ace-step-1.5' : hotstepMinimax ? 'minimax-music3' : hotstepHeart ? 'heartmula' : 'stable-audio-3'}/install` : '/v1/music/audio-cpp/models/install');
      const suffix = extra ? `?extra=${extra}` : filterOnly ? '?hissyfilter=true' : '';
      const result = await fetch(apiUrl(route + suffix), {
        method: 'POST',
        ...(extraRequest && { signal: extraRequest.signal }),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      const body = await result.json().catch(() => { throw new Error(`HTTP ${result.status}`); });
      if (extraRequest?.signal.aborted) return;
      if (!result.ok || (body?.installing !== true && body?.ready !== true)) throw new Error(body?.error || `HTTP ${result.status}`);
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      if (extraRequest?.signal.aborted) return;
      setAttempt(current => current === starting ? { ...starting, phase: 'pending', updates } : current);
      if (shared) await shared.refreshCatalogue();
      else await queryClient.invalidateQueries(filter);
      const state = queryClient.getQueryState<NonNullable<typeof catalogue.data>>(queryKey);
      const latest = state?.status === 'success' ? installRow(state.data?.models.find(item => item.id === model)) : undefined;
      if (!extra && latest?.ready && !latest.installing) notifyReady(true);
    } catch (cause) {
      if (extraRequest?.signal.aborted) return;
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('audioCppInstall', cause));
      setAttempt(current => current === starting ? null : current);
    }
  }

  async function cancel() {
    if (!verified || refreshingFlash || cancelling || !canCancel) return;
    setCancelling(true);
    try {
      const needsHotstep = target ? target.catalogue === '/v1/music/native/hotstep/profiles' : hotstep;
      const route = needsHotstep ? '/v1/music/native/hotstep/install' : target?.installPath ?? '/v1/music/audio-cpp/models/install';
      const cancelExtra = windowExtra ?? extra;
      const cancelPath = cancelExtra ? `${flashInstallPaths[cancelExtra]}?extra=${cancelExtra}` : route;
      const response = await fetch(apiUrl(cancelPath), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      const extraRequest = extra ? currentAttempt?.extraRequest : undefined;
      extraRequest?.abort();
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      // A scoped DELETE can miss a finished extra. Never mark the window's base attempt cancelled.
      if (!windowExtra) {
        const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
        setAttempt(current => {
          if (!current) return current;
          const sameRequest = extraRequest && current.extraRequest === extraRequest;
          if (current !== pending && !sameRequest) return current;
          return { ...current, phase: 'pending', updates, cancelled: true };
        });
      }
      if (shared) await shared.refreshCatalogue();
      else await queryClient.invalidateQueries(filter);
    } catch (cause) {
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('componentCancel', cause));
    } finally {
      setCancelling(false);
    }
  }

  const catalogueError = !offline && (!managedByWindow || verifyWindowExtra) && catalogue.error && !(catalogue.error instanceof TypeError);
  if (!busy && !(ready ? windowRow : canInstall && available) && !catalogueError && !installError) return null;

  const sets = nativeModelSetStrings[language as keyof typeof nativeModelSetStrings] ?? nativeModelSetStrings.en;
  const gb = (value: number) => formatGigabytes(value, language);
  const bytes = extra && row?.flash_extra ? row.flash_extra.missing_bytes : modelBytes;
  return <div className={`space-y-1 text-xs ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
    {ready ? windowRow && <span className="font-semibold text-emerald-700 dark:text-emerald-300">{windowRow.downloadedLabel}</span> : busy ? (
      <WorkProgress label={`${installing}${progress ? ` · ${sets.of(gb(progress.downloaded_bytes), gb(progress.total_bytes))}` : ''}`} percent={percent} />
    ) : canInstall && available && (
      secondary
        ? <SecondaryButton disabled={offline || installDisabled || refreshingFlash} onClick={() => void start()} aria-label={bytes > 0 ? sets.download(name, gb(bytes)) : install}>
          <Download size={13} aria-hidden />{bytes > 0 ? (compact ? sets.downloadSize(gb(bytes)) : sets.download(name, gb(bytes))) : install}</SecondaryButton>
        : <PrimaryButton className={fit ? '' : 'w-full'} disabled={offline || installDisabled || refreshingFlash} onClick={() => void start()}><Download size={14} aria-hidden />{bytes > 0 ? sets.download(name, gb(bytes)) : install}</PrimaryButton>
    )}
    {busy && canCancel && <CancelWorkButton className="mt-2" label={t('cancelDownload')} showLabel disabled={offline || cancelling || refreshingFlash}
      onClick={() => void cancel()} />}
    {catalogueError && <FailureNote compact failure={failureOf('audioCppModels', catalogue.error)} />}
    {installError && <FailureNote compact failure={installError} onClose={() => {
      if (error) setError(null);
      else setDismissedDownload(download);
    }} />}
  </div>;
}
