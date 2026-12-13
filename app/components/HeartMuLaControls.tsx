import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { apiUrl } from '../services/apiBase';
import { formatGigabytes } from '../services/fileSize';
import { queryClient, useCatalogue, type CatalogueModel } from '../services/studioQueries';
import { useI18n } from '../context/I18nContext';
import { nativeMusicSourceStrings } from '../i18n/musicSource';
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
};

type LegacyManagedModel = 'heartmula' | 'stable_audio' | 'stable-audio-3-medium' | 'heartmula-3b-q8_0'
  | 'hotstep-minimax-music3' | 'hotstep-ace-step-1.5' | 'hotstep-yue2-q4-k-m' | 'yue2' | 'ace_step' | 'soulx_singer' | 'soulx_singer_svc';
type ModelInstallTarget =
  | { model: LegacyManagedModel; target?: never }
  | { model: string; target: { catalogue: string; installPath: string; label: string } };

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

export type AudioInstallAttempt = { model: string; url: string } & (
  { phase: 'starting' } | { phase: 'pending'; updates: number; cancelled?: true }
);

export function AudioCppModelInstall({ model, bytes, licenseUrl, language, onInstalled, target, secondary, compact, fit, offline = false, idleMs, windowRow, canInstall = true, installDisabled = false }: ModelInstallTarget & {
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
}) {
  const [localAttempt, setLocalAttempt] = useState<AudioInstallAttempt | null>(null);
  const shared = windowRow && 'attempt' in windowRow ? windowRow : undefined;
  const attempt = shared ? shared.attempt : localAttempt;
  const setAttempt = shared ? shared.setAttempt : setLocalAttempt;
  const [error, setError] = useState<Failure | null>(null);
  const [dismissedDownload, setDismissedDownload] = useState<CatalogueModel['download']>();
  const [cancelling, setCancelling] = useState(false);
  const flash = model.startsWith('ace_music_flash');
  const flashGguf = flash && model !== 'ace_music_flash';
  const [flashLicenseAccepted, setFlashLicenseAccepted] = useState(false);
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
  const name = target?.label ?? (flash ? 'ACE Music V1 Flash' : undefined) ?? soulx ?? (model === 'ace_step' ? 'ACE-Step 1.5 Turbo (audio.cpp)' : model === 'yue2' ? 'YuE2 (audio.cpp)' : hotstepYue ? 'YuE2 (HOT-Step)' : hotstepAce ? 'ACE-Step 1.5 Turbo (HOT-Step)' : hotstepMinimax ? 'MiniMax Music3 (HOT-Step)' : hotstepHeart ? 'HeartMuLa 3B (HOT-Step)' : hotstep ? 'Stable Audio 3 Medium (HOT-Step)' : model === 'stable_audio' ? 'Stable Audio 3' : 'HeartMuLa');
  const [install, installing] = (installLabels[language] ?? installLabels.en).map(label => label.replace('HeartMuLa', name));
  const url = target?.catalogue ?? (hotstep ? '/v1/music/native/hotstep/profiles' : '/v1/music/audio-cpp/models');
  const queryKey = ['catalogue', url];
  const currentAttempt = attempt?.model === model && attempt.url === url ? attempt : undefined;
  const pending = currentAttempt?.phase === 'pending' ? currentAttempt : undefined;
  const waiting = currentAttempt !== undefined;
  const managedByWindow = windowRow !== undefined;
  const setPendingInstalls = windowRow && 'setPendingInstalls' in windowRow ? windowRow.setPendingInstalls : undefined;
  useEffect(() => {
    if (!waiting || !setPendingInstalls) return;
    setPendingInstalls(count => count + 1);
    return () => setPendingInstalls(count => count - 1);
  }, [waiting, setPendingInstalls]);
  const catalogue = useCatalogue(url, {
    // The sound-effects tool relies on its single-model status to notice installs started elsewhere.
    idleMs: waiting || url === '/v1/tools/sound-effects/model' ? 1_000 : idleMs,
    enabled: !offline && !managedByWindow,
  });
  const statusRow = catalogue.data?.models.find(item => item.id === model);
  const row = windowRow ? windowRow.model : statusRow;
  const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  useEffect(() => {
    if (!pending) return;
    const latest = queryClient.getQueryState<NonNullable<typeof catalogue.data>>(['catalogue', pending.url]);
    if (latest?.status !== 'success' || latest.dataUpdateCount <= pending.updates) return;
    const confirmed = latest.data?.models.find(item => item.id === pending.model);
    if (confirmed && (confirmed.installing || confirmed.ready || confirmed.download?.done || confirmed.download?.error ||
      pending.cancelled || (managedByWindow && !confirmed.download))) {
      setAttempt(current => current === pending ? null : current);
    }
  }, [catalogue.isSuccess, managedByWindow, pending, setAttempt, statusRow, updates]);
  const ready = row && row.ready && !row.installing && !waiting;
  const busy = waiting || row?.installing;
  const download = row?.download;
  const canCancel = (pending && !pending.cancelled) || (row?.installing && !download?.done);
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

  useEffect(() => { notifyReady(ready); }, [notifyReady, ready]);

  async function start() {
    if (!canInstall || installDisabled || verifyingDevices.has(url) || offline || busy || (flash && !flashLicenseAccepted)) return;
    const starting: AudioInstallAttempt = { model, url, phase: 'starting' };
    setAttempt(starting);
    setError(null);
    setDismissedDownload(download);
    try {
      const route = target?.installPath ?? (hotstep ? `/v1/music/native/hotstep/${hotstepYue ? 'yue2' : hotstepAce ? 'ace-step-1.5' : hotstepMinimax ? 'minimax-music3' : hotstepHeart ? 'heartmula' : 'stable-audio-3'}/install` : '/v1/music/audio-cpp/models/install');
      const result = await fetch(apiUrl(route), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, ...(flash ? { accept_license: flashLicenseAccepted } : {}) }),
      });
      const body = await result.json().catch(() => { throw new Error(`HTTP ${result.status}`); });
      if (!result.ok || (body?.installing !== true && body?.ready !== true)) throw new Error(body?.error || `HTTP ${result.status}`);
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      setAttempt(current => current === starting ? { model, url, phase: 'pending', updates } : current);
      if (shared) await shared.refreshCatalogue();
      else await queryClient.invalidateQueries(filter);
      const state = queryClient.getQueryState<NonNullable<typeof catalogue.data>>(queryKey);
      const latest = state?.status === 'success' ? state.data?.models.find(item => item.id === model) : undefined;
      if (latest?.ready && !latest.installing) notifyReady(true);
    } catch (cause) {
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('audioCppInstall', cause));
      setAttempt(current => current === starting ? null : current);
    }
  }

  async function cancel() {
    setCancelling(true);
    try {
      const needsHotstep = target ? target.catalogue === '/v1/music/native/hotstep/profiles' : hotstep;
      const route = needsHotstep ? '/v1/music/native/hotstep/install' : target?.installPath ?? '/v1/music/audio-cpp/models/install';
      const response = await fetch(apiUrl(route), {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      setAttempt(current => current === pending && current ? { ...current, updates, cancelled: true } : current);
      if (shared) await shared.refreshCatalogue();
      else await queryClient.invalidateQueries(filter);
    } catch (cause) {
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('componentCancel', cause));
    } finally {
      setCancelling(false);
    }
  }

  const sets = nativeModelSetStrings[language as keyof typeof nativeModelSetStrings] ?? nativeModelSetStrings.en;
  const gb = (value: number) => formatGigabytes(value, language);
  const flashStageLabels: Record<string, string> = {
    archive: 'Downloading official Flash launcher',
    verify_archive: 'Verifying and extracting launcher',
    runtime_setup: flashGguf ? 'Compiling private audio.cpp CUDA runtime' : 'Preparing GPU inference environment',
    model_download: 'Downloading Flash model weights',
    verify_models: 'Checking model files',
  };
  const flashStage = flash && download?.stage ? flashStageLabels[download.stage] : undefined;
  const flashElapsed = download?.elapsed_seconds;
  const flashElapsedLabel = typeof flashElapsed === 'number'
    ? `${Math.floor(flashElapsed / 60)}m ${flashElapsed % 60}s` : undefined;
  return <div className={`space-y-1 text-xs ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
    {flash && !ready && <p className="text-zinc-500 dark:text-zinc-400">{flashGguf ? 'The first GGUF install compiles a private audio.cpp CUDA runtime. Requires Git on PATH, CMake, Visual Studio C++ Build Tools and NVIDIA CUDA Toolkit. Later variants reuse the runtime. Build logs are in ace-music-flash/gguf in Studio data.' : 'Official installer downloads the model weights (about 13 GB) and its GPU-specific inference environment. Setup can take a while; details are in ace-music-flash/v0.1.1/setup.log and download.log in Studio data.'}</p>}
    {flash && !ready && !busy && <label className="flex items-start gap-2 py-1"><input type="checkbox" checked={flashLicenseAccepted} onChange={event => setFlashLicenseAccepted(event.target.checked)} /><span>I accept the <a href={flashGguf ? 'https://huggingface.co/audio-cpp/ACE-Music-V1-Flash-GGUF/blob/main/LICENSE' : 'https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE'} target="_blank" rel="noreferrer" className="underline">ACE Music V1 Flash Community License</a>. Local use only; hosted music-generation services require separate licensing.</span></label>}
    {ready ? windowRow && <span className="font-semibold text-emerald-700 dark:text-emerald-300">{windowRow.downloadedLabel}</span> : busy ? (
      <div className="space-y-1">
        <WorkProgress label={flashStage ? `${flashStage}${progress ? ` · ${(progress.downloaded_bytes / 1_000_000).toFixed(1)} / ${(progress.total_bytes / 1_000_000).toFixed(1)} MB` : ''}` : `${installing}${progress ? ` · ${sets.of(gb(progress.downloaded_bytes), gb(progress.total_bytes))}` : ''}`} percent={percent} />
        {flash && download && <div className="space-y-1 text-zinc-500 dark:text-zinc-400" role="status">
          {flashElapsedLabel && <div>Elapsed: {flashElapsedLabel}</div>}
          {typeof download.model_bytes_on_disk === 'number' && <div>Model files on disk: {(download.model_bytes_on_disk / 1_000_000_000).toFixed(2)} GB (includes existing files)</div>}
          {typeof download.log_age_seconds === 'number' && <div>Last installer log update: {download.log_age_seconds}s ago</div>}
          {!flashGguf && download.stage === 'model_download' && <div>Exact model download total is not reported by the installer; disk usage is not a transfer percentage.</div>}
        </div>}
      </div>
    ) : canInstall && (
      secondary
        ? <SecondaryButton disabled={offline || installDisabled || (flash && !flashLicenseAccepted)} onClick={() => void start()} aria-label={bytes > 0 ? sets.download(name, gb(bytes)) : install}>
          <Download size={13} aria-hidden />{bytes > 0 ? (compact ? sets.downloadSize(gb(bytes)) : sets.download(name, gb(bytes))) : install}</SecondaryButton>
        : <PrimaryButton className={fit ? '' : 'w-full'} disabled={offline || installDisabled || (flash && !flashLicenseAccepted)} onClick={() => void start()}><Download size={14} aria-hidden />{bytes > 0 ? sets.download(name, gb(bytes)) : install}</PrimaryButton>
    )}
    {busy && canCancel && <CancelWorkButton className="mt-2" label={t('cancelDownload')} showLabel disabled={offline || cancelling}
      onClick={() => void cancel()} />}
    {!offline && !managedByWindow && catalogue.error && !(catalogue.error instanceof TypeError) && <FailureNote compact failure={failureOf('audioCppModels', catalogue.error)} />}
    {installError && <FailureNote compact failure={installError} onClose={() => {
      if (error) setError(null);
      else setDismissedDownload(download);
    }} />}
    {licenseUrl && <a href={licenseUrl} target="_blank" rel="noreferrer" className="block underline">{(nativeMusicSourceStrings[language as keyof typeof nativeMusicSourceStrings] ?? nativeMusicSourceStrings.en).modelLicense}</a>}
  </div>;
}
