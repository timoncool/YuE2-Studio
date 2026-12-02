import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { apiUrl } from '../services/apiBase';
import { formatGigabytes } from '../services/fileSize';
import { queryClient, useCatalogue, type CatalogueModel } from '../services/studioQueries';
import { useI18n } from '../context/I18nContext';
import { nativeMusicSourceStrings } from '../i18n/musicSource';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { createTextStrings } from '../i18n/ruFixCreateText';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { FIELD_CONTROL, FieldLabel } from './kit/FieldLabel';
import { Download } from 'lucide-react';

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
};

type LegacyManagedModel = 'heartmula' | 'stable_audio' | 'stable-audio-3-medium' | 'heartmula-3b-q8_0'
  | 'hotstep-minimax-music3' | 'hotstep-ace-step-1.5' | 'hotstep-yue2-q4-k-m' | 'yue2' | 'ace_step' | 'soulx_singer' | 'soulx_singer_svc';
type ModelInstallTarget =
  | { model: LegacyManagedModel; target?: never }
  | { model: string; target: { catalogue: string; installPath: string; label: string } };

export function AudioCppModelInstall({ model, bytes, licenseUrl, language, onInstalled, target, secondary, compact, fit, offline = false, idleMs, windowRow }: ModelInstallTarget & {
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
  windowRow?: { downloadedLabel: string; model: CatalogueModel; setPendingInstalls: Dispatch<SetStateAction<number>> };
}) {
  const [starting, setStarting] = useState(false);
  const [awaitingStatus, setAwaitingStatus] = useState<{ model: string; url: string; updates: number; cancelled?: true }>();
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
  const queryKey = ['catalogue', url];
  const pending = awaitingStatus?.model === model && awaitingStatus.url === url ? awaitingStatus : undefined;
  const waiting = starting || pending !== undefined;
  const managedByWindow = windowRow !== undefined;
  const setPendingInstalls = windowRow?.setPendingInstalls;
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
    if (pending && updates > pending.updates && statusRow &&
      (statusRow.installing || statusRow.ready || statusRow.download?.done || statusRow.download?.error || pending.cancelled)) {
      setAwaitingStatus(undefined);
    }
  }, [catalogue.dataUpdatedAt, pending, statusRow, updates]);
  const ready = row && row.ready && !row.installing && !waiting;
  const busy = waiting || row?.installing;
  const download = row?.download;
  const canCancel = (pending && !pending.cancelled) || (row?.installing && download && !download.done);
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
    setStarting(true);
    setError(null);
    setDismissedDownload(download);
    try {
      const route = target?.installPath ?? (hotstep ? `/v1/music/native/hotstep/${hotstepYue ? 'yue2' : hotstepAce ? 'ace-step-1.5' : hotstepMinimax ? 'minimax-music3' : hotstepHeart ? 'heartmula' : 'stable-audio-3'}/install` : '/v1/music/audio-cpp/models/install');
      const result = await fetch(apiUrl(route), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      const body = await result.json().catch(() => { throw new Error(`HTTP ${result.status}`); });
      if (!result.ok || (body?.installing !== true && body?.ready !== true)) throw new Error(body?.error || `HTTP ${result.status}`);
      const filter = { queryKey, exact: true };
      await queryClient.cancelQueries(filter);
      setAwaitingStatus({ model, url, updates: queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0 });
      await queryClient.invalidateQueries(filter);
      const state = queryClient.getQueryState<NonNullable<typeof catalogue.data>>(queryKey);
      const latest = state?.status === 'success' ? state.data?.models.find(item => item.id === model) : undefined;
      if (latest?.ready && !latest.installing) notifyReady(true);
    } catch (cause) {
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('audioCppInstall', cause));
    } finally {
      setStarting(false);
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
      setAwaitingStatus(current => current === pending && current ? { ...current, updates, cancelled: true } : current);
      await queryClient.invalidateQueries(filter);
    } catch (cause) {
      if (!offlineNow.current || !(cause instanceof TypeError)) setError(failureOf('componentCancel', cause));
    } finally {
      setCancelling(false);
    }
  }

  const sets = nativeModelSetStrings[language as keyof typeof nativeModelSetStrings] ?? nativeModelSetStrings.en;
  const gb = (value: number) => formatGigabytes(value, language);
  return <div className={`space-y-1 text-xs ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
    {ready ? windowRow && <span className="font-semibold text-emerald-700 dark:text-emerald-300">{windowRow.downloadedLabel}</span> : busy ? (
      <WorkProgress label={`${installing}${progress ? ` · ${sets.of(gb(progress.downloaded_bytes), gb(progress.total_bytes))}` : ''}`} percent={percent} />
    ) : (
      secondary
        ? <SecondaryButton disabled={offline} onClick={() => void start()} aria-label={bytes > 0 ? sets.download(name, gb(bytes)) : install}>
          <Download size={13} aria-hidden />{bytes > 0 ? (compact ? sets.downloadSize(gb(bytes)) : sets.download(name, gb(bytes))) : install}</SecondaryButton>
        : <PrimaryButton className={fit ? '' : 'w-full'} disabled={offline} onClick={() => void start()}><Download size={14} aria-hidden />{bytes > 0 ? sets.download(name, gb(bytes)) : install}</PrimaryButton>
    )}
    {busy && canCancel && <SecondaryButton className="mt-2" disabled={offline || cancelling}
      onClick={() => void cancel()}>{t('cancelDownload')}</SecondaryButton>}
    {!offline && !managedByWindow && catalogue.error && !(catalogue.error instanceof TypeError) && <FailureNote compact failure={failureOf('audioCppModels', catalogue.error)} />}
    {installError && <FailureNote compact failure={installError} onClose={() => {
      if (error) setError(null);
      else setDismissedDownload(download);
    }} />}
    {licenseUrl && <a href={licenseUrl} target="_blank" rel="noreferrer" className="block underline">{(nativeMusicSourceStrings[language as keyof typeof nativeMusicSourceStrings] ?? nativeMusicSourceStrings.en).modelLicense}</a>}
  </div>;
}
