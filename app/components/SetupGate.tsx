import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { formatSize } from '../services/fileSize';
import { SELF_READ, assistantStatusChanged, queryClient, useStudioConnection } from '../services/studioQueries';
import { saveOpenRouterKey } from '../services/openRouterKey';
import { Check, ChevronDown, Download, FolderDown, FolderOpen, Loader2, Play, Trash2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { settingsTails } from '../i18n/settingsTails';
import { trainingAssetLabel } from '../i18n/trainingAssets';
import { poll } from '../services/poll';
import { DevicePicker, type Device } from './DevicePicker';
import { ManualDownloads, ManualRuntimeArchive, type RuntimeArchive } from './ManualDownloads';
import { ModelPreset } from './ModelPreset';
import { MirrorOffer } from './MirrorOffer';
import { AssistantExtras } from './AssistantSettings';
import { AssistantRules } from './AssistantRules';
import { KaraokeExtras } from './KaraokeSettings';
import { HubTelemetryPreview } from './HubTelemetryPreview';
import { useCatalogueRevision } from '../services/nativeMusicProfiles';
import { OwnModelPanel } from './OwnModelPanel';
import { ModelStorageCard } from './ModelStorageCard';
import { PrimaryButton, SecondaryButton, CancelWorkButton } from './kit/Buttons';
import { CatalogBadge } from './kit/Catalog';
import { FieldLabel } from './kit/FieldLabel';
import { modelPageLabels } from '../i18n/enginePage';
import { WorkProgress } from './WorkProgress';
import type { YueActiveDownload } from './YueModelSetPicker';
import { Disclosure } from './kit/Disclosure';
import { Select } from './kit/Select';
import { ErrorNote, failureOf } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { ReasonDetails } from './kit/ReasonDetails';
import { failureStrings, type FailureKey } from '../i18n/failures';
import { setTelemetry } from '../services/studioHub';
import { programName } from '../services/programs';
import {
  componentKindLabel,
  componentPrecision,
  componentsByKind,
  completeCustomComponentIds,
  partialOnDisk,
  profileLabel,
  selectedComponentBytes,
  type ModelComponent,
} from '../services/modelCatalog';

/**
 * First run.
 *
 * The engine needs a backbone and a VAE (SheetSage2 optional), so the page
 * is built around that: one row per role, one quantisation chosen inside each,
 * everything preselected for the detected card and marked installed or
 * missing. The optional extras - a writing assistant, karaoke timings - are
 * listed underneath, plainly marked optional and never preselected, because
 * the studio makes music without either of them.
 */

type DownloadJob = {
  id: string;
  profile_id: string | null;
  component_ids: string[];
  status: 'downloading' | 'completed' | 'cancelled' | 'failed';
  downloaded_bytes: number;
  total_bytes: number;
  error: string | null;
};

type SetupStatus = {
  ready: boolean;
  selected_profile_id?: string | null;
  selected_component_ids?: string[] | null;
  /** Active community backbone + decoder pair, not just the requested download. */
  preset?: string | null;
  preset_quant?: string | null;
  ftw_quants?: { quant: string; bytes: number }[];
  ftw_v2_quants?: { quant: string; bytes: number }[];
  hardware?: { gpuName?: string; totalVramGb?: number; totalRamGb?: number; vulkan?: boolean; onProcessor?: boolean; shortOfSmallestSet?: number | null; recommended?: string; reason?: string };
  engine_ready: boolean;
  engine_id: string;
  first_run: boolean;
  download_pending: number;
  recommended_profile_id: string;
  active: DownloadJob | null;
  installed_components: string[];
  data_directory?: string | null;
  /** Where the model files go. */
  model_root?: string | null;
  /** Whether downloads take Hugging Face files from HF-Mirror. */
  huggingface_mirror?: boolean;
  portable?: boolean;
  /** Models taken from another program of timoncool's in this run instead of being downloaded, by id. */
  taken_from?: Record<string, { app: string; file: string }>;
};

type Profile = {
  id: string;
  label: string;
  backend: string;
  installable: boolean;
  recommended: boolean;
  components: string[];
  total_bytes: number;
  ram_needed_gb: number;
  /** The video memory the set takes, from the component catalogue. */
  vram_gb?: number;
};

type Catalog = { engine_id: string; recommended_profile_id: string; profiles: Profile[]; components: ModelComponent[] };

// variant_bytes: what choosing this model downloads with it (a Parakeet's one file, a Whisper folder).
type OptionalAsset = { id: string; label: string; bytes: number; note: string; installed: boolean; kind: 'model' | 'runtime'; vram_gb?: number | null; variant_bytes?: number; taken_from?: string | null };
// with_model: the chosen model's files are already in bytes, as the karaoke set counts them.
type SetProgress = { bytes: number; installed_bytes: number; ready: boolean; files: number; with_model?: boolean };
type OptionalStatus = {
  assets: OptionalAsset[];
  settings?: { engine: string; runtime: Device; stems?: string[]; overlap_seconds?: number; num_overlap?: number };
  engines?: Record<string, { ready: boolean; stems: string[] }>;
  /// What the chosen engine is made of, as the server counts it: the panel
  /// used to add up every file in the group and show whichever download the
  /// shared counter happened to hold.
  set?: SetProgress;
  active_download?: { asset_id: string; downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null; manual_archive?: RuntimeArchive } | null;
};


/** A model file "use models I already have" left in the chosen folder, and why. */
interface AdoptRefusal {
  file: string;
  kind: 'size' | 'unknown' | 'copy';
  size?: number;
  needs?: number;
  source?: string;
  error?: string;
}

const errorMessage = async (response: Response) => {
  const body = await response.json().catch(() => null);
  return body?.error || `Request failed (${response.status})`;
};

/** A recogniser or backend: which one, what it runs on, and one button. */
/** byAddress: requires an existing URL before switching; otherwise the address field saves the switch. */
/** devicePicker false: downloaded and run here, on whatever the machine has - nothing to choose. */
type EngineChoice = { id: string; label: string; device?: boolean; byAddress?: boolean; devicePicker?: boolean };

const assistantProviderChoice = { current: 0 };
const QWEN_ASR_ID = 'qwen3-asr-06b-q8';
let assistantProviderWrite = Promise.resolve<Response | undefined>(undefined);

/**
 * One optional capability.
 *
 * A capability is a choice of engine and a choice of what it runs on - not a
 * list of files. Parakeet is a model and an engine build, Whisper is two, and
 * which two depends on the card; nobody should have to work that out from file
 * names. `engines` turns the group into that choice, and the whole set is
 * installed and removed by one button.
 */
export const OptionalGroup: React.FC<{
  libraryRevision?: number;
  title: string;
  purpose: string;
  statusUrl: string;
  installUrl: string;
  removeUrl?: string;
  engines?: EngineChoice[];
  /** Where the chosen engine and device are saved, when they are a setting. */
  settingsUrl?: string;
  /** Whether one of the engines is a server the user runs themselves. */
  serverField?: boolean;
  /** Where to stop a running download. Without it the only way was to quit. */
  cancelUrl?: string;
  /**
   * On a settings page this is the page, so it drops its own heading and stays
   * open. Wrapping it in a second collapsible titled the same thing is how one
   * capability ended up with two rows of tabs and two ideas of what was
   * installed.
   */
  embedded?: boolean;
  modelPage?: boolean;
  /**
   * Anything only this page has: a path to a file, a button to unload. Given
   * the chosen engine, because a field that belongs to OpenRouter has no
   * business appearing under llama.cpp.
   */
  children?: React.ReactNode | ((engine: string) => React.ReactNode);
  /** Opened and scrolled to: the page was asked for this capability. */
  focused?: boolean;
  /** Why the page was sent here, shown on top when it was. */
  focusNote?: string;
}> = ({ libraryRevision = 0, title, purpose, statusUrl, installUrl, removeUrl, engines: configuredEngines, settingsUrl, serverField, cancelUrl, embedded, modelPage, children, focused, focusNote }) => {
  const { t, language } = useI18n();
  const bytes = (value: number) => formatSize(value, language);
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<OptionalStatus | null>(null);
  const separation = settingsUrl?.endsWith('/separation/settings') === true;
  const qwenAsr = status?.assets?.find(asset => asset.kind === 'model' && asset.id === QWEN_ASR_ID);
  const qwenAligner = status?.assets?.find(asset => asset.kind === 'model' && asset.id === 'qwen3-align-06b-q8');
  const qwen = qwenAsr && qwenAligner && Number(qwenAsr.variant_bytes) > 0
    ? { ...qwenAsr, label: 'Qwen3-ASR + ForcedAligner', installed: qwenAsr.installed && qwenAligner.installed }
    : null;
  const supportsQwen = Boolean(qwen);
  const engineChoices = useMemo(() => supportsQwen ? configuredEngines?.map(choice =>
    choice.id === 'whisper' ? { ...choice, label: choice.label + ' / Qwen3-ASR' } : choice
  ) : configuredEngines, [configuredEngines, supportsQwen]);
  const engines = separation ? SEPARATION_ENGINES.filter(choice =>
    choice.id === 'htdemucs' || choice.id === 'roformer' || status?.engines?.[choice.id]
  ) : engineChoices;
  const writingSeparator = useRef(false);
  const [savingSeparator, setSavingSeparator] = useState(false);
  const [separatorConfirmed, setSeparatorConfirmed] = useState(false);
  const [open, setOpen] = useState(Boolean(embedded || focused));
  const loaded = status !== null;
  const hasCloudProvider = engines?.some(choice => choice.id === 'open_router');
  // Scrolled to once its own state is in: before that the page above it is
  // still growing, and the group ends up below the fold again.
  useEffect(() => {
    if (!focused || !loaded) return;
    setOpen(true);
    const disclosure = modelPage && !hasCloudProvider ? box.current?.querySelector('details') : undefined;
    if (disclosure) disclosure.open = true;
    const frame = window.requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
    return () => window.cancelAnimationFrame(frame);
  }, [focused, loaded, modelPage, hasCloudProvider]);
  // A download starts in the background, so the server's progress cell appears
  // a moment after the request is answered. Until it does the row showed
  // nothing at all, which read as a button that does not work.
  const [starting, setStarting] = useState(false);
  // A refused download used to be silent: the request failed, the reply was
  // thrown away, and the button simply did nothing twice in a row.
  const [failed, setFailedNote] = useState<{ key: FailureKey; detail: string } | null>(null);
  const setFailed = (detail: string | null, key: FailureKey = 'component') => setFailedNote(detail === null ? null : { key, detail });
  const [engine, setEngine] = useState<string>(separation ? '' : engines?.[0]?.id ?? '');
  const [device, setDevice] = useState<Device>('cuda');
  const [model, setModel] = useState('');
  const [savingModel, setSavingModel] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyStored, setKeyStored] = useState(false);

  // The saved choice is read once: every later status is about downloads, and
  // taking its provider again undid a choice the user had just made.
  const choiceRead = useRef(false);
  const groupProviderChoice = useRef(0);
  const modelRead = useRef(false);
  const statusGeneration = useRef(0);
  const assistant = settingsUrl?.endsWith('/assistant/status');
  const providerChoice = assistant ? assistantProviderChoice : groupProviderChoice;
  // the engines by their ids: a list made anew by the page with the same engines does not start the reads again
  const cancelDownload = async () => {
    if (!cancelUrl) return;
    setFailed(null);
    try {
      const response = await fetch(cancelUrl, { method: 'POST' });
      if (!response.ok) throw new Error(await errorMessage(response));
      setStarting(false);
      await load();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error), 'componentCancel');
    }
  };
  const engineIds = (configuredEngines ?? []).map((choice) => choice.id).join('\n');
  const load = useCallback(async (confirmSeparator = false) => {
    if (writingSeparator.current && !confirmSeparator) return;
    const generation = separation ? ++statusGeneration.current : statusGeneration.current;
    const response = await fetch(statusUrl, { headers: SELF_READ });
    if (response.ok) {
      const body = await response.json();
      if (generation !== statusGeneration.current) return;
      if (separation) {
        const next: OptionalStatus = body;
        const saved = next.settings;
        if (!saved) throw new Error('Missing separation settings');
        setEngine(saved.engine);
        setDevice(saved.runtime);
        setSeparatorConfirmed(true);
        setFailedNote(current => current?.key === 'componentStatus' ? null : current);
        setStatus(next);
        return next;
      }
      setStatus(body);
      const savedEngine = body.provider ?? body.settings?.engine;
      if (!choiceRead.current && savedEngine && engineIds.split('\n').includes(savedEngine)) {
        choiceRead.current = true;
        setEngine(savedEngine);
      }
      if (body.runtime) setDevice(body.runtime);
      if (body.whisper_model) setModel(body.whisper_model);
      else if (engineIds.split('\n').includes('whisper')) {
        setModel(current => current === QWEN_ASR_ID ? '' : current);
      }
      // read once like the provider: the polls of a running download put the pick back to what is installed
      if (!modelRead.current && body.chosen_model) {
        modelRead.current = true;
        setModel(body.chosen_model);
      }
      if (body.settings?.runtime) setDevice(body.settings.runtime);
      return body;
    }
    throw new Error(await errorMessage(response));
  }, [statusUrl, engineIds, separation]);

  const separatorSelected = !separation || (separatorConfirmed && status?.settings?.engine === engine
    && status.settings.runtime === device && engines?.some(choice => choice.id === engine));

  /// The engine and the device are a setting before they are a download: they
  /// decide which files the one button fetches.
  const remember = async (next: { engine?: string; device?: Device }) => {
    if (separation && settingsUrl) {
      if (!separatorConfirmed || !status?.settings || writingSeparator.current || (!next.engine && !separatorSelected)) return;
      let saved = status.settings;
      const target = next.engine ?? saved.engine;
      if (separatorSelected && target === saved.engine && (!next.device || next.device === saved.runtime)) return;
      writingSeparator.current = true;
      setSavingSeparator(true);
      setFailed(null);
      statusGeneration.current++;
      let written = false;
      try {
        if (!saved.stems || saved.overlap_seconds === undefined || saved.num_overlap === undefined) {
          const response = await fetch(settingsUrl, { headers: SELF_READ });
          if (!response.ok) throw new Error(await errorMessage(response));
          const full: OptionalStatus['settings'] = await response.json();
          if (full && full.engine !== saved.engine) {
            // Another window changed the engine. Its runtime set must be read before any action.
            setSeparatorConfirmed(false);
            return;
          }
          if (!full || !Array.isArray(full.stems)) {
            throw new Error('Invalid separation settings');
          }
          saved = full;
        }
        // Older servers expand an empty selection to the engine's full stem list.
        const description = status.engines?.[target];
        const stems = target === saved.engine ? saved.stems : description ? description.stems : [];
        const response = await fetch(settingsUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...saved, engine: target, runtime: next.device ?? saved.runtime, stems }),
        });
        if (!response.ok) throw new Error(await errorMessage(response));
        written = true;
        if (!await load(true)) throw new Error('Missing separation status');
      } catch (error) {
        if (written) setSeparatorConfirmed(false);
        setFailed(error instanceof Error ? error.message : String(error), written ? 'componentStatus' : 'componentSave');
      } finally {
        writingSeparator.current = false;
        setSavingSeparator(false);
      }
      return;
    }
    const choice = next.engine === undefined ? providerChoice.current : ++providerChoice.current;
    if (next.engine !== undefined) {
      choiceRead.current = true;
      if (next.engine !== engine) statusGeneration.current++;
      setEngine(next.engine);
    }
    if (next.device !== undefined) setDevice(next.device);
    if (!settingsUrl) return;
    const write = async () => {
      if (choice !== providerChoice.current) return;
      return fetch(settingsUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          assistant
            ? { provider: next.engine ?? engine }
            : { provider: next.engine ?? engine, runtime: next.device ?? device },
        ),
      });
    };
    try {
      if (engines?.find((option) => option.id === next.engine)?.byAddress) {
        const response = await fetch(settingsUrl, { headers: SELF_READ });
        if (!response.ok) throw new Error(await errorMessage(response));
        const { local_base_url }: { local_base_url?: string | null } = await response.json();
        if (choice !== providerChoice.current || !local_base_url?.trim()) return;
      }
      const pending = assistant ? assistantProviderWrite.then(write, write) : write();
      if (assistant) assistantProviderWrite = pending;
      const response = await pending;
      if (!response) return;
      const failure = response.ok ? null : await errorMessage(response);
      if (choice !== providerChoice.current) return;
      if (failure !== null) setFailed(failure, 'componentSave');
      else if (assistant) assistantStatusChanged();
      if (next.engine !== undefined) statusGeneration.current++;
      await load();
    } catch (error) {
      if (choice === providerChoice.current) setFailed(error instanceof Error ? error.message : String(error), 'componentSave');
    }
  };

  useEffect(() => {
    if (writingSeparator.current) return;
    statusGeneration.current++;
    void load().catch(() => undefined);
  }, [load, libraryRevision]);

  useEffect(() => {
    const reload = async () => {
      const generation = ++statusGeneration.current;
      try {
        await load();
        return generation === statusGeneration.current;
      } catch (reason) {
        if (generation === statusGeneration.current) {
          const detail = reason instanceof Error ? reason.message : String(reason);
          setFailedNote(current => current ?? { key: 'componentStatus', detail });
        }
        return false;
      }
    };
    if (engine === 'open_router') {
      window.addEventListener('yue:settings-changed', reload);
      return () => window.removeEventListener('yue:settings-changed', reload);
    }
    if (!assistant || engine !== 'local') return;
    const queryKey = ['assistant-status'] as const;
    type LocalSettings = { provider?: string; local_base_url?: string | null; local_model?: string | null };
    let saved = queryClient.getQueryData<LocalSettings>(queryKey);
    let pending: { settings: LocalSettings } | undefined;
    return queryClient.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.query.queryKey[0] !== queryKey[0]) return;
      const next = queryClient.getQueryData<LocalSettings>(queryKey);
      const previous = pending?.settings ?? saved;
      if (next?.provider !== 'local' ||
        (next.local_base_url === previous?.local_base_url && next.local_model === previous?.local_model)) return;
      const refresh = { settings: next };
      pending = refresh;
      void reload().then(loaded => {
        if (pending !== refresh) return;
        pending = undefined;
        if (!loaded) return;
        saved = next;
        setFailedNote(current => current?.key === 'componentStatus' ? null : current);
      });
    });
  }, [assistant, engine, load]);

  useEffect(() => {
    if (!open || !engines?.some((choice) => choice.device === false)) return;
    void fetch('/v1/openrouter/settings')
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { configured?: boolean } | null) => setKeyStored(Boolean(body?.configured)))
      .catch(() => undefined);
    // Asked whenever the panel is opened, not once for the life of the window:
    // a key saved on another screen afterwards left this one sure there was
    // none.
  }, [engines, open]);

  // keyed on whether a download runs, not on its figures: every answer brings a new object, and a poll started
  // again on each would ask at once, over and over, with no pause between
  const downloadRunning = Boolean(status?.active_download && !status.active_download.done);
  const awaitingSeparator = separation && loaded && !separatorConfirmed;
  useEffect(() => {
    if (!downloadRunning && !starting && !awaitingSeparator) return;
    return poll(() => load().catch(reason => {
      if (awaitingSeparator) {
        const detail = reason instanceof Error ? reason.message : String(reason);
        setFailedNote({ key: 'componentStatus', detail });
      }
    }), 1000);
  }, [downloadRunning, starting, awaitingSeparator, load]);

  // The moment the server admits a download is running, the press has landed
  // and the real figures take over. If it never does - a refusal, a dead
  // request - the row stops pretending after a few seconds rather than sitting
  // at nought for ever.
  useEffect(() => {
    if (!starting) return;
    const timer = window.setTimeout(() => setStarting(false), 8000);
    return () => window.clearTimeout(timer);
  }, [starting]);

  useEffect(() => {
    if (status?.set?.ready || (status?.active_download && !status.active_download.done)) setStarting(false);
  }, [status]);

  const assets = status?.assets ?? [];
  if (assets.length === 0) return null;
  const installed = assets.filter((asset) => asset.installed).length;
  // Ready means what the server says the chosen engine needs is on disk. A
  // runtime shared with another role (the karaoke's ONNX and CUDA libraries
  // serve the stem separator too) is not the role being installed.
  const roleReady = separation ? Boolean(separatorSelected && status?.set?.ready)
    : !savingModel && (status?.set ? status.set.ready : assets.some((asset) => asset.kind === 'model' && asset.installed));
  // The models the chosen engine can run. A recogniser or an assistant is a
  // runtime plus one of these; the runtime is the studio's business, the model
  // is the user's choice.
  const models = assets.filter((asset) => {
    if (separation || asset.kind !== 'model') return false;
    if (!engines || engines.length === 0) return false;
    if (engine === 'whisper') return asset.id === 'crisperwhisper-turbo';
    // Parakeet comes as v3 and Ultra; the engine build follows the card, so only the models are a choice.
    if (engine === 'parakeet') return asset.id === 'parakeet-tdt-int8' || asset.id === 'parakeet-ultra-int8';
    if (engine === 'open_router') return false;
    return true;
  });
  if (engine === 'whisper' && qwen) models.push(qwen);
  const chosenModel = engine === 'whisper' && model !== qwen?.id
    ? models.find(asset => asset.id === 'crisperwhisper-turbo')?.id ?? ''
    : (models.some(asset => asset.id === model) ? model : '')
    || models.find((asset) => asset.installed)?.id || models[0]?.id || '';
  /// Engines that run here and therefore have something to download.
  const localEngines = (engines ?? []).filter((choice) => choice.device !== false);

  const ActionButton = modelPage ? PrimaryButton : 'button';
  const SideButton = modelPage ? SecondaryButton : 'button';
  const EngineControls = separation ? 'fieldset' : 'div';
  const content = open && (
    <div className={embedded || modelPage ? 'space-y-2' : 'space-y-2 border-t border-zinc-100 p-3 dark:border-white/5'}>
      {focused && focusNote && (
        <p className="rounded-lg border border-pink-500/30 bg-pink-500/10 px-3 py-2 text-xs leading-5 text-zinc-700 dark:text-zinc-200">{focusNote}</p>
      )}
      {engines && engines.length > 0 && (
        <EngineControls disabled={savingSeparator || awaitingSeparator || undefined} className="space-y-2 pb-1">
          <div className={separation ? 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-1.5 [&_button]:whitespace-normal [&_button]:wrap-anywhere' : 'grid grid-cols-3 gap-1.5'}>
            {engines.map((choice) => (
              <SideButton
                key={choice.id}
                type="button"
                onClick={() => void remember({ engine: choice.id })}
                aria-pressed={modelPage || separation ? engine === choice.id : undefined}
                className={modelPage ? 'aria-pressed:border-pink-500 aria-pressed:bg-pink-500/10' : `rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                  engine === choice.id
                    ? 'border-pink-500 bg-pink-500/10 text-zinc-900 dark:text-white'
                    : 'border-zinc-200 text-zinc-500 hover:border-pink-300 hover:bg-pink-500/5 hover:text-zinc-900 dark:border-white/10 dark:hover:border-pink-500/40 dark:hover:text-white'
                }`}
              >
                {choice.label}
              </SideButton>
            ))}
          </div>
          {separatorSelected && engines.find((choice) => choice.id === engine)?.device !== false && engines.find((choice) => choice.id === engine)?.devicePicker !== false && (
            <DevicePicker value={device} onChange={(next) => void remember({ device: next })} />
          )}
        </EngineControls>
      )}
      {engines && engines.length > 0 ? (
        // One recogniser, one button. What it is made of - a runtime and
        // five model files, or two files, depending on the card - is the
        // studio's business, not a list to read.
        (() => {
          const chosen = engines.find((choice) => choice.id === engine);
          // Off is a choice, not a thing to install: no files, no key, no
          // server. Without it here the only way to switch the assistant
          // off was the page this control replaced.
          if (!separation && engine === 'none') return null;
          if (chosen?.device === false) {
            // The cloud recogniser downloads nothing and needs one thing:
            // the key. Sending the user to another page to type it, and
            // back here to use it, is two pages for one field.
            // The local server's own fields - address and model - live in
            // the slot below, saved as they are typed, so there is no second
            // Save button and nothing to forget to press.
            if (serverField && engine === 'local') {
              return null;
            }
            // the connected agent and an agent CLI need neither a key nor a download
            if (engine === 'agent' || engine === 'cli') {
              return null;
            }
            return (
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder={keyStored ? '••••••••' : 'sk-or-...'}
                  className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-xs text-zinc-900 outline-hidden focus:border-pink-400 dark:border-white/10 dark:bg-black/20 dark:text-white"
                />
                <SideButton
                  type="button"
                  disabled={!apiKey.trim() || savingKey}
                  onClick={() => {
                    setFailed(null);
                    setSavingKey(true);
                    void saveOpenRouterKey(apiKey.trim(), settings => {
                      setApiKey('');
                      setKeyStored(settings.configured);
                    }, (operation, reason) => setFailed(failureOf(operation, reason).detail, operation))
                      .catch(reason => setFailed(failureOf('apiKey', reason).detail, 'apiKey'))
                      .finally(() => setSavingKey(false));
                  }}
                  className={modelPage ? undefined : "shrink-0 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"}
                >
                  {t('save')}
                </SideButton>
              </div>
            );
          }
          const running = status?.active_download && !status.active_download.done ? status.active_download : null;
          const busy = Boolean(running) || starting;
          if (!separatorSelected && !busy) return null;
          const chosenAsset = models.find((asset) => asset.id === chosenModel);
          const modelBytes = status?.set?.with_model ? 0 : chosenAsset?.variant_bytes ?? chosenAsset?.bytes ?? 0;
          const setBytes = (status?.set?.bytes ?? 0) + modelBytes;
          const haveBytes = (status?.set?.installed_bytes ?? 0) + (chosenAsset?.installed ? modelBytes : 0);
          const missingBytes = Math.max(0, setBytes - haveBytes);
          // While a download runs, progress is that download - the server
          // reports a whole set as one figure. Between downloads it is what
          // is on disk out of what this engine needs. Reading only the
          // second is why a seven-gigabyte file sat at nought per cent from
          // the first byte to the last.
          const percent = running && running.total_bytes > 0
            ? Math.min(100, Math.round((running.downloaded_bytes / running.total_bytes) * 100))
            : setBytes > 0 ? Math.min(100, Math.round((haveBytes / setBytes) * 100)) : 0;
          // The server includes the runtime and custom model paths in
          // readiness; catalog bytes alone cannot establish either.
          const ready = !savingModel && (status?.set?.ready ?? (setBytes > 0 && haveBytes >= setBytes));
          return (
            // One row, the way Dub Studio states it: what this is, what it
            // weighs, whether it is here, which variant, and the two
            // buttons that change that.
            <div className="rounded-lg border border-zinc-200 px-2.5 py-2 dark:border-white/10">
              <div className="flex items-center gap-2.5">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ready ? 'bg-pink-500' : 'bg-zinc-400'}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-zinc-900 dark:text-white">
                    {engines.find((choice) => choice.id === engine)?.label}
                  </div>
                  <div className="truncate text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                    {ready ? `${bytes(setBytes)} · ${t('installed')}`
                      : haveBytes > 0 && missingBytes > 0 ? `${t('download')} · ${bytes(missingBytes)}`
                        : `${bytes(setBytes)} · ${t('notInstalledSuffix')}`}
                  </div>
                </div>
                {models.length > 1 && (
                  <Select<string>
                    label={engines.find((choice) => choice.id === engine)?.label ?? ''}
                    value={chosenModel}
                    disabled={savingModel}
                    onChange={(picked) => {
                      if (picked === chosenModel) return;
                      setModel(picked);
                      // Which model was picked is a setting, not a detail of
                      // the download: the studio decides the assistant is
                      // ready by reading it back. Saving it only for Whisper
                      // is why a downloaded Gemma still counted as no
                      // assistant at all.
                      // Parakeet's two models are chosen through the same
                      // field the recogniser reads for Whisper - which is
                      // how the server decides which model to fetch.
                      const field =
                        engine === 'whisper' || engine === 'parakeet'
                          ? 'whisper_model'
                          : engine === 'managed'
                            ? 'managed_model'
                            : null;
                      if (settingsUrl && field) {
                        const nextModel = picked;
                        setFailed(null);
                        setSavingModel(true);
                        // A poll for the old selection may still be pending.
                        statusGeneration.current++;
                        void (async () => {
                          try {
                            const response = await fetch(settingsUrl, {
                              method: 'PUT',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ [field]: nextModel }),
                            });
                            if (!response.ok) throw new Error(await errorMessage(response));
                          } catch (error) {
                            setFailed((error as Error).message, 'componentSave');
                            setModel(chosenModel);
                          }
                          // Invalidate polls started while the write was
                          // pending too, before loading the saved choice.
                          statusGeneration.current++;
                          try {
                            const refreshed = await load();
                            // A rejected write may leave a different saved
                            // model; align the picker with the server too.
                            if (refreshed?.chosen_model) setModel(refreshed.chosen_model);
                          } catch (error) {
                            setFailed((error as Error).message, 'componentStatus');
                            // The previous status describes the old choice.
                            // A failed refresh cannot certify the new one.
                            setStatus((current) => current && {
                              ...current,
                              set: { bytes: 0, installed_bytes: 0, files: 0, ...current.set, ready: false },
                            });
                          } finally {
                            setSavingModel(false);
                          }
                        })();
                      }
                    }}
                    className="shrink-0"
                    options={models.map((asset) => ({ value: asset.id, label: `${asset.label}${asset.installed ? ' ✓' : ''} · ${bytes(asset.variant_bytes ?? asset.bytes)}` }))}
                  />
                )}
                {busy ? (
                  <>
                    <span className="w-10 shrink-0 text-right text-[11px] tabular-nums text-pink-500">{percent}%</span>
                    {cancelUrl && (
                      <CancelWorkButton label={t('cancelDownload')} onClick={() => void cancelDownload()} />
                    )}
                  </>
                ) : (
                  <>
                    <ActionButton
                      type="button"
                      onClick={() => {
                        setFailed(null);
                        setStarting(true);
                        void fetch(installUrl, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ asset_id: localEngines.length === 1 ? device : engine, model_id: chosenModel || undefined }),
                        })
                          .then(async (response) => {
                            if (!response.ok) { setStarting(false); setFailed(await errorMessage(response), 'component'); }
                            const refreshed = await load();
                            // A local archive check or TLS failure can finish before the first progress poll.
                            if (refreshed?.active_download?.done) setStarting(false);
                          })
                          .catch((error: Error) => { setStarting(false); setFailed(error.message, 'component'); });
                      }}
                      title={t('download')}
                      disabled={savingModel || savingSeparator}
                      className={modelPage ? undefined : "shrink-0 rounded-md border border-zinc-300 p-1.5 text-zinc-600 transition-colors hover:border-pink-400 hover:bg-pink-500/10 hover:text-pink-600 dark:border-white/15 dark:text-zinc-300"}
                    >
                      <Download size={13} />
                    </ActionButton>
                    {removeUrl && ready && (
                      <SideButton
                        type="button"
                        disabled={savingSeparator}
                        onClick={() => {
                          setFailed(null);
                          void fetch(removeUrl, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ asset_id: engine, model_id: chosenModel || undefined }),
                          })
                            .then(async (response) => {
                              if (!response.ok) setFailed(await errorMessage(response), 'component');
                              return load();
                            })
                            .catch((error: Error) => setFailed(error.message, 'component'));
                        }}
                        title={t('remove')}
                        className={modelPage ? undefined : "shrink-0 rounded-md border border-zinc-300 p-1.5 text-zinc-500 transition-colors hover:border-rose-400 hover:bg-rose-500/10 hover:text-rose-600 dark:border-white/15 dark:text-zinc-400"}
                      >
                        <Trash2 size={13} />
                      </SideButton>
                    )}
                  </>
                )}
              </div>
              {busy && (
                <div className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-black/30">
                  <div className="h-full bg-linear-to-r from-orange-500 to-pink-500 transition-[width]" style={{ width: `${percent}%` }} />
                </div>
              )}
            </div>
          );
        })()
      ) : (
        <>
          {assets.map((asset) => {
        const active = status?.active_download?.asset_id === asset.id && !status?.active_download?.done;
        const percent = active && status?.active_download
          ? Math.min(100, Math.round((status.active_download.downloaded_bytes / Math.max(1, status.active_download.total_bytes)) * 100))
          : 0;
        return (
          <div key={asset.id} className="rounded-lg border border-zinc-200 p-3 dark:border-white/10">
            <div className="flex items-center justify-between gap-3">
              <span className="truncate text-sm text-zinc-800 dark:text-zinc-100">{trainingAssetLabel(language, asset)}</span>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs tabular-nums text-zinc-500">{bytes(asset.bytes)}</span>
                {asset.installed ? (
                  <>
                    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">{asset.taken_from ? t('takenFrom').replace('{app}', programName(asset.taken_from)) : t('installed')}</span>
                    {removeUrl && (
                      <SideButton
                        type="button"
                        onClick={() => {
                          setFailed(null);
                          void fetch(removeUrl, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ asset_id: asset.id }),
                          })
                            .then(async (response) => {
                              if (!response.ok) setFailed(await errorMessage(response), 'componentRemove');
                              return load();
                            })
                            .catch((error: Error) => setFailed(error.message, 'componentRemove'));
                        }}
                        disabled={Boolean(status?.active_download && !status.active_download.done)}
                        title={t('removeDownloaded')}
                        className={modelPage ? undefined : "inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-500 hover:border-rose-400 hover:text-rose-600 disabled:opacity-40 dark:border-white/15 dark:text-zinc-400"}
                      >
                        <Trash2 size={13} />
                        {t('remove')}
                      </SideButton>
                    )}
                  </>
                ) : (
                  <SideButton
                    type="button"
                    onClick={() => {
                      setFailed(null);
                      void fetch(installUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ asset_id: asset.id }),
                      })
                        .then(async (response) => {
                          if (!response.ok) setFailed(await errorMessage(response), 'component');
                          return load();
                        })
                        .catch((error: Error) => setFailed(error.message, 'component'));
                    }}
                    disabled={Boolean(status?.active_download && !status.active_download.done)}
                    className={modelPage ? undefined : "inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs font-medium text-zinc-600 hover:border-pink-400 hover:text-pink-600 disabled:opacity-40 dark:border-white/15 dark:text-zinc-300"}
                  >
                    {active ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                    {active ? `${percent}%` : t('download')}
                  </SideButton>
                )}
                {active && cancelUrl && (
                  <CancelWorkButton label={t('cancelDownload')} onClick={() => void cancelDownload()} />
                )}
              </div>
            </div>
            <p className="mt-1 text-[11px] leading-4 text-zinc-500">{asset.note}</p>
            {active && (
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                <div className="h-full bg-pink-500 transition-[width]" style={{ width: `${percent}%` }} />
              </div>
            )}
          </div>
        );
          })}
        </>
      )}
      {typeof children === 'function' ? (children as (engine: string) => React.ReactNode)(engine) : children}
      {failed && <ErrorNote text={failureStrings[language][failed.key]} detail={failed.detail} onClose={() => setFailed(null)} />}
      {status?.active_download?.error && (
        <>
          <ErrorNote text={failureStrings[language].component} detail={status.active_download.error} />
          <ManualRuntimeArchive kit={modelPage} archive={status.active_download.manual_archive} />
        </>
      )}
    </div>
  );
  if (modelPage) {
    let description = purpose;
    if (separation && separatorSelected && (engine === 'deformer_s' || engine === 'deformer_m' || engine === 'bs_roformer_sw')) {
      const stems = status?.engines?.[engine]?.stems;
      if (Array.isArray(stems) && stems.length > 0) {
        description = settingsTails[language].separatorHint[engine].replace('{count}', String(stems.length));
      }
    }
    const statusLabel = engines?.length ? (roleReady ? t('installed') : t('notInstalledSuffix')) : `${installed}/${assets.length}`;
    const heading = <>{title} <CatalogBadge tone={roleReady ? 'good' : 'muted'}>{statusLabel}</CatalogBadge></>;
    const panel = open && <>
      <p className="mb-2 text-xs text-zinc-500 dark:text-zinc-400">{description}</p>
      {content}
    </>;
    if (hasCloudProvider) {
      return (
        <div ref={box} className="scroll-mt-4 space-y-2">
          <SecondaryButton aria-expanded={open} onClick={() => setOpen(value => !value)}>
            {heading}<ChevronDown size={15} aria-hidden className={open ? 'rotate-180' : undefined} />
          </SecondaryButton>
          {panel}
        </div>
      );
    }
    return (
      <div ref={box} className="scroll-mt-4" onToggle={event => {
        if (event.target instanceof HTMLDetailsElement && event.target.parentElement === event.currentTarget) setOpen(event.target.open);
      }}>
        <Disclosure open={focused ? true : undefined} title={heading}>{panel}</Disclosure>
      </div>
    );
  }
  return (
    <div ref={box} className={embedded ? '' : 'scroll-mt-4 overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-white/10 dark:bg-suno-card'}>
      {!embedded && (
      <button type="button" onClick={() => setOpen((value) => !value)} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-white/5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{title}</span>
            <span className="shrink-0 rounded-full bg-zinc-200/70 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:bg-white/10 dark:text-zinc-400">{t('optionalBadge')}</span>
          </div>
          <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">{purpose}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs text-zinc-500">
          <span className="tabular-nums">
            {engines && engines.length > 0
              ? (roleReady ? t('installed') : t('notInstalledSuffix'))
              : `${installed}/${assets.length}`}
          </span>
          <ChevronDown size={15} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
        </div>
      </button>
      )}
      {content}
    </div>
  );
};

/**
 * Same catalogue, two situations: the first run, where nothing is installed and
 * the studio cannot work yet, and the settings page, where the models are there
 * and the question is only which of them to use.
 */
// one list for the life of the module: a group's status poll is keyed on its engines, and a list made anew on every
// render of the page would start the poll again each time
const SEPARATION_ENGINES: EngineChoice[] = [
  { id: 'htdemucs', label: 'HT-Demucs' },
  { id: 'roformer', label: 'Mel-Band RoFormer' },
  { id: 'bs_roformer_sw', label: 'BS-RoFormer-SW' },
  { id: 'deformer_s', label: 'DeFormer S' },
  { id: 'deformer_m', label: 'DeFormer M' },
];
const KARAOKE_ENGINES: EngineChoice[] = [
  { id: 'whisper', label: 'CrisperWhisper 2.0 Turbo' },
  { id: 'parakeet', label: 'Parakeet' },
  { id: 'open_router', label: 'OpenRouter', device: false },
];
const TRAINING_ENGINES: EngineChoice[] = [{ id: 'music-train', label: 'HOT-Step', devicePicker: false }];
const LISTEN_ENGINES: EngineChoice[] = [{ id: 'moss-music', label: 'MOSS-Music', devicePicker: false }];
const MIDI_ENGINES: EngineChoice[] = [{ id: 'muscriptor', label: 'MuScriptor', devicePicker: false }];
const RESTORE_ENGINES: EngineChoice[] = [{ id: 'apollo', label: 'Apollo', devicePicker: false }];

export type SetupSelection = { saveSelection: () => Promise<boolean> };

type SettingsParts = {
  ownStatus: React.ReactNode;
  ownDetails: React.ReactNode;
  storage: React.ReactNode;
  extras: React.ReactNode;
  modelRevision?: string;
  yueDownload?: YueActiveDownload;
};

export const SetupGate: React.FC<{
  onReady?: () => void;
  focus?: string | null;
  selectionRef?: React.Ref<SetupSelection>;
} & ({ mode?: 'first-run'; renderSettings?: never } | { mode: 'settings'; renderSettings: (parts: SettingsParts) => React.ReactNode })> = ({
  onReady, mode = 'first-run', focus = null, selectionRef, renderSettings,
}) => {
  const { t, language } = useI18n();
  const connection = useStudioConnection();
  const settings = mode === 'settings';
  const offline = settings && connection.offline;
  const bytes = (value: number) => formatSize(value, language);
  const tt = t as unknown as (key: string) => string;
  const assistantEngines = useMemo<EngineChoice[]>(() => [
    { id: 'managed', label: 'llama.cpp' },
    { id: 'local', label: t('assistantLocal'), device: false, byAddress: true },
    { id: 'open_router', label: 'OpenRouter', device: false },
    { id: 'agent', label: t('assistantAgent'), device: false },
    { id: 'cli', label: t('assistantCli'), device: false },
    { id: 'none', label: t('assistantDisabled'), device: false },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [language]);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const catalogueRevision = useCatalogueRevision();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const choiceEdited = useRef(false);
  const pendingSelection = useRef<Promise<boolean> | null>(null);
  const [savingSelection, setSavingSelection] = useState(false);
  const chosenValues = useMemo(() => Object.values(choice).filter((id): id is string => typeof id === 'string' && id.length > 0), [choice]);
  // a failed request carries what did not work; a reason without a key is a step the person has to take first
  const [error, setErrorNote] = useState<{ key: FailureKey | null; detail: string } | null>(null);
  const setError = (detail: string | null, key: FailureKey | null = null) => setErrorNote(detail === null ? null : { key, detail });
  // what taking the user's own model folder did: files taken, copies made, what is still missing
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [adopting, setAdopting] = useState(false);
  const [adoptNote, setAdoptNote] = useState<string | null>(null);
  const [adoptRefused, setAdoptRefused] = useState<AdoptRefusal[]>([]);
  // the training page's packs are listed here too, with everything else the studio downloads
  const [trainingInfo, setTrainingInfo] = useState<{ card_trains: boolean } | null>(null);
  useEffect(() => {
    if (mode !== 'settings') return;
    void fetch('/v1/training/pack/runtime')
      .then((response) => (response.ok ? response.json() : null))
      .then(setTrainingInfo)
      .catch(() => undefined);
  }, [mode]);

  // the latest onReady, outside the status poll's keys: the page passes a new function on every render, and a poll
  // keyed on it would ask at once each time
  const ready = useRef(onReady);
  useEffect(() => {
    ready.current = onReady;
  }, [onReady]);
  const refresh = useCallback(async () => {
    const response = await fetch('/setup/status', { headers: SELF_READ });
    if (!response.ok) throw new Error(await errorMessage(response));
    const next: SetupStatus = await response.json().catch(() => { throw new Error(`HTTP ${response.status}`); });
    setStatus(next);
    if (next.ready && next.engine_ready) ready.current?.();
    return next;
  }, []);
  const showReadFailure = useCallback((reason: unknown) => {
    if (settings && reason instanceof TypeError) return;
    setErrorNote({ key: 'modelList', detail: reason instanceof Error ? reason.message : String(reason) });
  }, [settings]);

  // What to show as chosen: what the studio is actually set to, not what it
  // would recommend. Preselecting the recommendation made an installed studio
  // look like it had 26 GB to download.
  // the studio's selection the selects were last filled from: they follow it when it changes outside them (a preset)
  const seeded = useRef<string | null>(null);

  useEffect(() => {
    if (!catalog || !status) return;
    const ids = status.selected_component_ids?.length
      ? status.selected_component_ids
      : catalog.profiles.find((profile) => profile.id === status.selected_profile_id)?.components
        ?? catalog.profiles.find((profile) => profile.id === catalog.recommended_profile_id)?.components
        ?? [];
    const key = [...ids].sort().join('|');
    if (seeded.current === key) return;
    seeded.current = key;
    if (ids.length === 0) return;
    const picked: Record<string, string> = {};
    for (const id of ids) {
      const component = catalog.components.find((entry) => entry.id === id);
      if (component) picked[component.kind] = component.id;
    }
    setChoice(picked);
  }, [catalog, status]);

  useEffect(() => {
    if (offline) return;
    const abort = new AbortController();
    void fetch('/setup/catalog', { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(await errorMessage(response));
        return response.json().catch(() => { throw new Error(`HTTP ${response.status}`); }) as Promise<Catalog>;
      })
      .then(next => { if (!abort.signal.aborted) setCatalog(next); })
      .catch(reason => { if (!abort.signal.aborted) showReadFailure(reason); });
    return () => abort.abort();
  }, [offline, showReadFailure, catalogueRevision]);

  useEffect(() => {
    if (offline) return;
    return poll(() => refresh().catch(showReadFailure), 1000);
  }, [offline, refresh, showReadFailure]);

  const groups = useMemo(() => componentsByKind(catalog?.components || []), [catalog]);
  const chosenIds = useMemo(() => completeCustomComponentIds(catalog?.components || [], choice), [catalog, choice]);
  const chosenBytes = useMemo(
    () => selectedComponentBytes(catalog?.components || [], chosenIds ?? chosenValues),
    [catalog, chosenIds, chosenValues],
  );
  const totalRamGb = status?.hardware?.totalRamGb;
  const exceedsRam = (profile: Profile) => totalRamGb !== undefined && profile.ram_needed_gb > totalRamGb;
  // The server keeps a default selection even when no set fits this machine.
  const recommended = catalog?.profiles.find((profile) => profile.id === status?.recommended_profile_id && !exceedsRam(profile));
  const active = status?.active;
  const jobRunning = active?.status === 'downloading';
  const progress = active && active.total_bytes > 0 ? Math.min(100, (active.downloaded_bytes / active.total_bytes) * 100) : 0;
  const installedIds = status?.installed_components ?? [];
  const missing = (chosenIds ?? chosenValues).filter((id) => !installedIds.includes(id));

  // What the studio is set to right now, so "use this set" only appears when
  // the selection on screen is something else.
  const persisted = useMemo(() => {
    const ids = status?.selected_component_ids;
    if (ids?.length) return [...ids].sort().join('|');
    const profile = catalog?.profiles.find((entry) => entry.id === status?.selected_profile_id);
    return profile ? [...profile.components].sort().join('|') : '';
  }, [status, catalog]);
  const chosenKey = useMemo(() => (chosenIds ? [...chosenIds].sort().join('|') : ''), [chosenIds]);
  const canApply = Boolean(chosenIds) && missing.length === 0 && chosenKey !== persisted;

  const apply = () => {
    if (pendingSelection.current) return pendingSelection.current;
    if (offline || !canApply || !chosenIds) return Promise.resolve(false);
    setError(null);
    setSavingSelection(true);
    const save = (async () => {
      try {
        const response = await fetch('/setup/select', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ component_ids: chosenIds }),
        });
        if (!response.ok) throw new Error(await errorMessage(response));
        choiceEdited.current = false;
        await refresh().catch(() => undefined);
        return true;
      } catch (problem) {
        if (!settings || !(problem instanceof TypeError)) setError(problem instanceof Error ? problem.message : String(problem), 'modelSet');
        return false;
      }
    })();
    pendingSelection.current = save;
    void save.finally(() => {
      pendingSelection.current = null;
      setSavingSelection(false);
    });
    return save;
  };

  useImperativeHandle(selectionRef, () => ({
    async saveSelection() {
      if (pendingSelection.current) return pendingSelection.current;
      if (!choiceEdited.current || chosenKey === persisted) return true;
      if (!chosenIds || missing.length > 0) {
        setError(t(chosenIds ? 'downloadSelectedProfile' : 'chooseComponent'));
        return false;
      }
      return apply();
    },
  }));

  // The request takes about a second to answer, and for that second the button
  // looked untouched: people pressed it again and could not tell which press
  // counted.
  const [starting, setStarting] = useState(false);
  // The start screen's statistics checkbox: checked, and sent with the first download (it counts as seen).
  const [telemetryOn, setTelemetryOn] = useState(true);
  const [telemetryPreview, setTelemetryPreview] = useState(false);
  const download = async (ids: string[] | null = chosenIds) => {
    if (!ids || starting) return;
    setError(null);
    setStarting(true);
    try {
      const response = await fetch('/setup/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ component_ids: ids }),
      });
      if (!response.ok) setError(await errorMessage(response), 'models');
      else await refresh().catch(() => undefined);
    } finally {
      setStarting(false);
    }
  };

  // Ten gigabytes arrived on request; they leave on request too, without
  // anyone having to find the folder by hand.
  const removeComponents = async (ids: string[]) => {
    if (ids.length === 0) return;
    setError(null);
    const response = await fetch('/setup/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!response.ok) setError(await errorMessage(response), 'modelsRemove');
    else await refresh().catch(() => undefined);
  };

  const cancel = async () => {
    try {
      const response = await fetch('/setup/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      if (settings && !response.ok) throw new Error(await errorMessage(response));
      if (settings) setErrorNote(current => current?.key === 'componentCancel' ? null : current);
    } catch (reason) {
      if (settings) setError(reason instanceof Error ? reason.message : String(reason), 'componentCancel');
    }
    await refresh().catch(reason => {
      if (settings) showReadFailure(reason);
    });
  };

  const roleChoices = (
    <>
      <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('pickOneQuantHint')}</p>
      {groups.map((group) => {
        const selectedId = choice[group.kind] || '';
        const isInstalled = selectedId ? installedIds.includes(selectedId) : false;
        const statusLabel = isInstalled
          ? selectedId && status?.taken_from?.[selectedId]
            ? t('takenFrom').replace('{app}', programName(status.taken_from[selectedId].app))
            : t('installed')
          : t('missingBadge');
        const RemoveButton = settings ? SecondaryButton : 'button';
        return (
          <div key={group.kind} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
            <label className="min-w-0">
              {settings ? <FieldLabel>{componentKindLabel(group.kind, language)}</FieldLabel>
                : <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{componentKindLabel(group.kind, language)}</span>}
              <Select<string>
                label={componentKindLabel(group.kind, language)}
                value={selectedId}
                onChange={(id) => {
                  if (id === selectedId) return;
                  choiceEdited.current = true;
                  setError(null);
                  setChoice((current) => ({ ...current, [group.kind]: id }));
                }}
                disabled={savingSelection || active?.status === 'downloading'}
                options={[
                  { value: '', label: group.optional ? t(group.kind === 'vae-decoder' ? 'ownDecoder' : 'noTranscriber') : t('chooseComponent') },
                  ...group.components.map((component) => ({
                    value: component.id,
                    label: `${componentPrecision(component)} — ${bytes(component.bytes)}${installedIds.includes(component.id) ? ` · ${t('installed')}` : ''}`,
                  })),
                ]}
              />
            </label>
            <div className="mb-2 flex shrink-0 items-center gap-2">
              {(selectedId || !group.optional) && (
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${isInstalled ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-zinc-200/70 text-zinc-500 dark:bg-white/10 dark:text-zinc-400'}`}>
                  {isInstalled
                    ? selectedId && status?.taken_from?.[selectedId]
                      ? t('takenFrom').replace('{app}', programName(status.taken_from[selectedId].app))
                      : t('installed')
                    : t('missingBadge')}
                </span>
              )}
              {isInstalled && (
                <RemoveButton
                  type="button"
                  onClick={() => void removeComponents([selectedId])}
                  disabled={active?.status === 'downloading'}
                  title={t('removeDownloaded')}
                  className={settings ? undefined : "inline-flex items-center rounded-lg border border-zinc-300 p-1 text-zinc-500 hover:border-rose-400 hover:text-rose-600 disabled:opacity-40 dark:border-white/15 dark:text-zinc-400"}
                >
                  <Trash2 size={13} />
                </RemoveButton>
              )}
            </div>
          </div>
        );
      })}
      {!chosenIds && <Notice variant="plain" text={t('incompleteSet')} />}
    </>
  );

  const setupFailure = (error || (active?.status === 'failed' && active.error)) && (
    <div className={settings ? undefined : 'mt-5'}>
      {error?.key ? <ErrorNote compact={settings} text={failureStrings[language][error.key]} detail={error.detail} onClose={() => setError(null)} />
        : error ? <Notice text={error.detail} /> : <ErrorNote compact={settings} text={failureStrings[language].models} detail={active?.error} />}
    </div>
  );
  const mirrorOffer = (mode === 'first-run' || active?.status === 'failed') && (
    <MirrorOffer
      recheck={status?.active?.status === 'failed' ? status.active.id : ''}
      onSwitched={() => void refresh().catch(showReadFailure)}
    />
  );
  const adoptAction = (
    <SecondaryButton
      className={settings ? undefined : "ml-2 mt-2"}
      disabled={adopting}
      aria-busy={adopting}
      onClick={() => {
        setAdopting(true);
        setAdoptNote(null);
        setAdoptRefused([]);
        void fetch('/setup/adopt', { method: 'POST' })
          .then(async (response) => (response.ok ? response.json() : Promise.reject(new Error(await errorMessage(response)))))
          .then(async (body: { picked?: boolean; adopted?: string[]; verified_optional?: number; copied?: { id: string; bytes: number }[]; refused?: AdoptRefusal[] } | null) => {
            if (!body?.picked) return;
            setLibraryRevision((revision) => revision + 1);
            setAdoptRefused(body.refused ?? []);
            const next = await refresh();
            const wanted = chosenIds ?? chosenValues;
            const missing = (catalog?.components ?? []).filter((component) => wanted.includes(component.id) && !next.installed_components.includes(component.id));
            const copiedBytes = (body.copied ?? []).reduce((sum, file) => sum + file.bytes, 0);
            setAdoptNote([
              t('adoptTaken').replace('{count}', String(body.adopted?.length ?? 0)),
              body.verified_optional ? t('adoptVerifiedOptional').replace('{count}', String(body.verified_optional)) : '',
              copiedBytes > 0 ? t('adoptCopied').replace('{size}', bytes(copiedBytes)) : '',
              missing.length > 0 ? t('adoptMissing').replace('{files}', missing.map((component) => `${component.filename} (${bytes(component.bytes)})`).join(', ')) : '',
            ].filter(Boolean).join(' '));
          })
          .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason), 'modelsAdopt'))
          .finally(() => setAdopting(false));
      }}
    >
      {adopting ? <Loader2 size={13} className="animate-spin" /> : <FolderDown size={13} />}
      {t(adopting ? 'checkingExistingModels' : 'useExistingModels')}
    </SecondaryButton>
  );
  const adoptFeedback = (
    <>
      {adoptNote && <p role="status" className="mt-2 text-[11px] leading-4 text-zinc-600 dark:text-zinc-300">{adoptNote}</p>}
      {adoptRefused.map((refusal) => (
        <div key={refusal.file} className="mt-1 break-all"><Notice variant="plain" text={<><span className="font-mono">{refusal.file}</span> — {refusal.kind === 'size'
            ? t('adoptRefusedSize')
                .replace('{size}', (refusal.size ?? 0).toLocaleString())
                .replace('{needs}', (refusal.needs ?? 0).toLocaleString())
                .replace('{source}', (refusal.source ?? '').replace(/^https:\/\//, ''))
            : refusal.kind === 'copy'
              ? t('adoptRefusedCopy')
              : t('adoptRefusedUnknown')}</>}>{refusal.kind === 'copy' && refusal.error && <ReasonDetails text={refusal.error} />}</Notice></div>
      ))}
    </>
  );
  const manualDownloads = (
    <ManualDownloads
      kit={settings}
      files={missing.flatMap((id) => catalog?.components.find((component) => component.id === id) ?? [])}
      folder={status?.model_root}
      mirror={status?.huggingface_mirror === true}
    />
  );
  const takenNotice = status?.taken_from && Object.keys(status.taken_from).length > 0 && (
    <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-[11px] leading-5 text-emerald-700 dark:text-emerald-300">
      <p className="font-semibold">{t('takenNotice')}</p>
      {Object.entries(status.taken_from).map(([id, taken]) => (
        <p key={id} className="font-mono">
          {taken.file} — {t('takenFrom').replace('{app}', programName(taken.app))}
        </p>
      ))}
    </div>
  );
  const extras = (
    <>
      <OptionalGroup
        modelPage={settings}
        libraryRevision={libraryRevision}
        focused={focus === 'assistant'}
        focusNote={t('assistantWandNeedsIt')}
        title={t('assistantSection')}
        purpose={t('assistantOptionalPurpose')}
        statusUrl="/v1/assistant/runtime"
        installUrl="/v1/assistant/runtime/install"
        engines={assistantEngines}
        settingsUrl="/v1/assistant/status"
        removeUrl="/v1/assistant/runtime/remove"
        cancelUrl="/v1/assistant/runtime/cancel"
        serverField
      >
        {(engine) => (
          <>
            <AssistantExtras engine={engine} />
            {engine !== 'none' && <AssistantRules />}
          </>
        )}
      </OptionalGroup>
      <OptionalGroup
        modelPage={settings}
        libraryRevision={libraryRevision}
        title={t('stemsTitle')}
        purpose={t('separationSectionHint')}
        statusUrl="/v1/separation/runtime"
        installUrl="/v1/separation/runtime/install"
        settingsUrl="/v1/separation/settings"
        removeUrl="/v1/separation/remove"
        cancelUrl="/v1/separation/runtime/cancel"
        engines={SEPARATION_ENGINES}
      />
      <OptionalGroup
        modelPage={settings}
        libraryRevision={libraryRevision}
        focused={focus === 'karaoke'}
        title={t('karaokeSection')}
        purpose={t('karaokeOptionalPurpose')}
        statusUrl="/v1/karaoke/status"
        installUrl="/v1/karaoke/install"
        removeUrl="/v1/karaoke/remove"
        settingsUrl="/v1/karaoke/status"
        cancelUrl="/v1/karaoke/cancel"
        engines={KARAOKE_ENGINES}
      >
        {(engine) => <KaraokeExtras engine={engine} />}
      </OptionalGroup>
      {/* The training page's two packs and the MIDI transcriber, set up
          where they are used and listed here with the rest. */}
      {mode === 'settings' && trainingInfo?.card_trains && (
        <OptionalGroup
          modelPage={settings}
          libraryRevision={libraryRevision}
          title={t('hubPartTraining')}
          purpose={t('hubTrainingPurpose')}
          statusUrl="/v1/training/pack/runtime"
          installUrl="/v1/training/pack/install"
          cancelUrl="/v1/training/pack/cancel"
          engines={TRAINING_ENGINES}
        />
      )}
      {mode === 'settings' && (
        <OptionalGroup
          modelPage={settings}
          libraryRevision={libraryRevision}
          title={t('hubPartListen')}
          purpose={t('hubListenPurpose')}
          statusUrl="/v1/training/listen/runtime"
          installUrl="/v1/training/listen/install"
          cancelUrl="/v1/training/listen/cancel"
          engines={LISTEN_ENGINES}
        />
      )}
      {mode === 'settings' && (
        <OptionalGroup
          modelPage={settings}
          libraryRevision={libraryRevision}
          title={t('midiTitle')}
          purpose={t('hubMidiPurpose')}
          statusUrl="/v1/midi/runtime"
          installUrl="/v1/midi/install"
          removeUrl="/v1/midi/remove"
          cancelUrl="/v1/midi/cancel"
          engines={MIDI_ENGINES}
        />
      )}
      {mode === 'settings' && (
        <OptionalGroup
          modelPage={settings}
          libraryRevision={libraryRevision}
          title={t('restoreTitle')}
          purpose={t('restorePurpose')}
          statusUrl="/v1/restore/runtime"
          installUrl="/v1/restore/install"
          removeUrl="/v1/restore/remove"
          cancelUrl="/v1/restore/cancel"
          engines={RESTORE_ENGINES}
        />
      )}
    </>
  );

  if (renderSettings) {
    const ownDetails = <>
      <Disclosure title={modelPageLabels[language].ownRoles}>
        <div className="space-y-3">
          {roleChoices}
          {!jobRunning && chosenIds && missing.length > 0 &&
            <PrimaryButton disabled={starting} onClick={() => void download()}>
              {starting && <Loader2 size={14} className="animate-spin" />}
              {t('downloadSelectedProfile')} · {bytes(selectedComponentBytes(catalog?.components || [], missing))}
            </PrimaryButton>}
          {canApply && <SecondaryButton onClick={() => void apply()} disabled={savingSelection || jobRunning}>
            <Check size={14} />{t('applySelection')}
          </SecondaryButton>}
          {chosenIds && missing.length === 0 && !canApply && <CatalogBadge tone="good">{t('selectionApplied')}</CatalogBadge>}
          {manualDownloads}
          {takenNotice}
        </div>
      </Disclosure>
      <ModelPreset ftwQuants={status?.ftw_quants} ftwV2Quants={status?.ftw_v2_quants} active={status?.preset} quant={status?.preset_quant} disabled={jobRunning} onDone={() => void refresh().catch(showReadFailure)} />
      <OwnModelPanel />
    </>;
    return renderSettings({
      ownStatus: <>{error?.key !== 'modelsAdopt' && setupFailure}{mirrorOffer}</>,
      ownDetails,
      yueDownload: jobRunning ? {
        profileId: active.profile_id,
        controls: <div className="space-y-2">
          <WorkProgress label={`${t('downloading')} · ${bytes(active.downloaded_bytes)} / ${bytes(active.total_bytes)}`} percent={progress} />
          <CancelWorkButton label={t('cancelDownload')} showLabel onClick={() => void cancel()} />
        </div>,
      } : undefined,
      storage: <ModelStorageCard modelsPage offline={offline} dataDirectory={status?.data_directory} portable={status?.portable}
        adoptAction={status?.data_directory && adoptAction} adoptFeedback={<>{adoptFeedback}{error?.key === 'modelsAdopt' && setupFailure}</>} />,
      extras,
      modelRevision: status ? JSON.stringify([status.selected_profile_id, status.selected_component_ids, status.installed_components, status.preset, status.ready]) : undefined,
    });
  }

  return (
    <div className="flex h-full w-full justify-center overflow-y-auto bg-white px-5 py-10 dark:bg-suno">
      <fieldset disabled={offline} className={`w-full min-w-0 max-w-2xl ${offline ? '[&_.animate-spin]:animate-none [&_.animate-pulse]:animate-none [&_[role=progressbar]>div]:transition-none' : ''}`}>
        {mode === 'first-run' && (
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.18em] text-pink-500">
            <span className="h-2 w-2 rounded-full bg-pink-500 shadow-[0_0_10px_rgba(236,72,153,0.75)]" />
            {t('firstRun')}
          </div>
        )}
        <>
          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-zinc-900 dark:text-white">{t('setupTitle')}</h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">{t('setupSubtitle')}</p>
        </>

        {setupFailure}
        {mirrorOffer}

        {mode === 'first-run' && <div className="mt-5 rounded-xl border border-pink-300/50 bg-pink-50 px-4 py-3 text-sm text-zinc-700 dark:border-pink-500/25 dark:bg-pink-500/10 dark:text-zinc-200">
          {recommended && <>
            <span className="font-semibold text-pink-600 dark:text-pink-400">{t('recommendedForMachine')}</span>{' '}
            {`${status?.hardware?.gpuName ?? ''}${status?.hardware?.totalVramGb ? `, ${formatSize(status.hardware.totalVramGb * 1024 ** 3, language)}` : ''}${status?.hardware?.vulkan ? ` (${t('recommendedOnVulkan')})` : ''} — ${profileLabel(t, recommended)} · ${bytes(recommended.total_bytes)}. `}
          </>}
          {t('setupResumable')}
          {status?.hardware?.onProcessor && <span className="mt-2 block"><Notice variant="plain" role={null} text={t('songsOnProcessor')} /></span>}
          {status?.hardware?.shortOfSmallestSet && (
            <span className="mt-2 block"><Notice variant="plain" role={null}
              text={t('cardShortOfSet').replace('{have}', (status.hardware.totalVramGb ?? 0).toFixed(1)).replace('{need}', String(status.hardware.shortOfSmallestSet))} /></span>
          )}
        </div>}



        {/* The engine itself: one row per role, one quantisation inside each. */}
        <div className="mt-6 overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-white/10 dark:bg-suno-card">
          <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3 dark:border-white/5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-zinc-900 dark:text-white">{t('engineGroupTitle')}</span>
                <span className="rounded-full bg-pink-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-pink-600 dark:text-pink-300">{t('requiredBadge')}</span>
              </div>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{t('engineGroupHint')}</p>
            </div>
            <span className="shrink-0 text-xs tabular-nums text-zinc-500">{bytes(chosenBytes)}</span>
          </div>

          <div className="space-y-3 p-4">
            {/* The ready-made sets, before the per-role choice: most people want
                "the one my card can run", not a decision per role. */}
            {mode === 'first-run' && (catalog?.profiles ?? []).filter((profile) => profile.installable).length > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t('readyMadeSets')}</p>
                <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('hubSetsOneEnough')}</p>
                <div className="space-y-2">
                  {(catalog?.profiles ?? []).filter((profile) => profile.installable).map((profile) => {
                    const missingHere = profile.components.filter((id) => !installedIds.includes(id));
                    const partialHere = partialOnDisk(catalog?.components ?? [], missingHere);
                    const partialIds = missingHere.filter((id) => (catalog?.components.find((entry) => entry.id === id)?.partial_bytes ?? 0) > 0);
                    const active = chosenKey === [...profile.components].sort().join('|');
                    return (
                      <div
                        key={profile.id}
                        className={`relative w-full rounded-xl border p-3 text-left transition-colors ${
                          active ? 'border-pink-400 bg-pink-500/10' : 'border-zinc-200 hover:border-pink-300 dark:border-white/10'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            const picked: Record<string, string> = {};
                            for (const id of profile.components) {
                              const component = catalog?.components.find((entry) => entry.id === id);
                              if (component) picked[component.kind] = component.id;
                            }
                            choiceEdited.current = true;
                            setError(null);
                            setChoice(picked);
                          }}
                          disabled={savingSelection}
                          aria-pressed={active}
                          className="absolute inset-0 rounded-xl"
                        >
                          <span className="sr-only">{profileLabel(t, profile)}</span>
                        </button>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-zinc-900 dark:text-white">{profileLabel(t, profile)}</span>
                          {profile.recommended && !exceedsRam(profile) && (
                            <span className="rounded-full bg-pink-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-pink-600 dark:text-pink-300">
                              {t('recommendedBadge')}
                            </span>
                          )}
                          <span className="ml-auto shrink-0 text-xs tabular-nums text-zinc-500">{bytes(profile.total_bytes)}</span>
                        </div>
                        {profile.vram_gb ? <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{nativeModelSetStrings[language].fromVram(new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(profile.vram_gb))}</p> : null}
                        {totalRamGb !== undefined && exceedsRam(profile) && (
                          <div className="mt-1"><Notice variant="plain" role={null} text={t('ramShort').replace('{have}', totalRamGb.toFixed(0)).replace('{need}', String(Math.ceil(profile.ram_needed_gb)))} /></div>
                        )}
                        <div className="mt-1 flex items-center justify-between gap-2">
                          <p className={`text-[11px] font-medium ${missingHere.length === 0 ? 'text-emerald-600 dark:text-emerald-300' : 'text-zinc-500'}`}>
                            {missingHere.length === 0
                              ? t('installed')
                              : partialHere.done > 0 && !jobRunning
                                ? tt('partialOnDisk').replace('{done}', bytes(partialHere.done)).replace('{total}', bytes(partialHere.total))
                                : `${t('toDownload')} ${bytes(selectedComponentBytes(catalog?.components || [], missingHere))}`}
                          </p>
                          {missingHere.length > 0 && partialHere.done > 0 && !jobRunning && (
                            <span className="flex shrink-0 items-center gap-1">
                              <SecondaryButton className="relative z-10" onClick={() => void download(profile.components)}>
                                <Play size={12} />{t('partialResume')}
                              </SecondaryButton>
                              <SecondaryButton className="relative z-10" onClick={() => void removeComponents(partialIds)} title={t('partialDiscardHint')}>
                                <Trash2 size={12} />{t('partialDiscard')}
                              </SecondaryButton>
                            </span>
                          )}
                          {missingHere.length === 0 && (
                            <SecondaryButton className="relative z-10 shrink-0" onClick={() => void removeComponents(profile.components)} title={t('removeDownloaded')}>
                              <Trash2 size={12} />{t('remove')}
                            </SecondaryButton>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {roleChoices}
            <section aria-label={settingsTails[language].storage} className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-3 dark:border-white/10 [&>section]:m-0 [&>section]:border-0 [&>section]:p-0">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-white">{settingsTails[language].storage}</h3>
              <ModelStorageCard />
              {status?.data_directory && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t('dataFolder')}</p>
                  <p className="mt-1 break-all font-mono text-[11px] text-zinc-600 dark:text-zinc-300">{status.data_directory}</p>
                  {status.portable && <p className="mt-1 text-[11px] leading-4 text-emerald-600 dark:text-emerald-300">{t('portableFolder')}</p>}
                  <SecondaryButton
                    className="mt-2"
                    onClick={() => void fetch('/v1/open-data-directory', { method: 'POST' })}
                  >
                    <FolderOpen size={13} />
                    {t('openFolder')}
                  </SecondaryButton>
                  {/* Anyone who has run yue2.cpp by hand already has these files.
                      Downloading ten gigabytes again to get them is a waste of a
                      line and a disk. */}
                  {adoptAction}
                  {adoptFeedback}
                </div>
              )}
            </section>
            {manualDownloads}
            {takenNotice}
          </div>
        </div>

        {active?.status === 'downloading' && (
          <div className="mt-5 rounded-xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-suno-card">
            <div className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2 font-medium text-zinc-700 dark:text-zinc-200">
                <Loader2 size={16} className="animate-spin text-pink-500" />{t('downloading')}
              </span>
              <span className="text-zinc-500">{progress.toFixed(1)}%</span>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-black/30">
              <div className="h-full bg-linear-to-r from-pink-500 to-purple-500 transition-[width]" style={{ width: `${progress}%` }} />
            </div>
            <div className="mt-2 text-xs text-zinc-500">{bytes(active.downloaded_bytes)} / {bytes(active.total_bytes)}</div>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {active?.status === 'downloading' ? (
            <CancelWorkButton label={t('cancelDownload')} showLabel onClick={() => void cancel()} />
          ) : (
            <button
              type="button"
              onClick={() => {
                if (mode === 'first-run') {
                  setTelemetry(telemetryOn, true).catch((failure: Error) => console.warn('[hub] the statistics choice was not saved:', failure.message));
                }
                void download();
              }}
              disabled={starting || !chosenIds || missing.length === 0}
              className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-orange-500 to-pink-600 px-5 py-2.5 text-sm font-bold text-white shadow-lg transition-all hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {starting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              {missing.length === 0 ? t('everythingInstalled') : `${t('downloadSelectedProfile')} · ${bytes(selectedComponentBytes(catalog?.components || [], missing))}`}
            </button>
          )}
          {canApply && (
            <button
              type="button"
              onClick={() => void apply()}
              disabled={savingSelection}
              className="inline-flex items-center gap-2 rounded-xl border border-pink-400 px-4 py-2.5 text-sm font-semibold text-pink-600 hover:bg-pink-500/10 dark:border-pink-500/40 dark:text-pink-300"
            >
              <Check size={15} />{t('applySelection')}
            </button>
          )}
          {missing.length === 0 && chosenIds && !canApply && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-300">
              <Check size={14} />{chosenKey === persisted ? t('selectionApplied') : t('setComplete')}
            </span>
          )}
        </div>

        {mode === 'first-run' && (
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-600 dark:text-zinc-400">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-pink-500" checked={telemetryOn} onChange={(event) => { setTelemetryOn(event.target.checked); setTelemetry(event.target.checked, true).catch((failure: Error) => console.warn('[hub] the statistics choice was not saved:', failure.message)); }} />
              {t('hubTelemetryCheckbox')}
            </label>
            <button type="button" onClick={() => setTelemetryPreview(true)} className="text-sm leading-5 text-zinc-600 underline underline-offset-2 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
              {t('hubTelemetryWhat')}
            </button>
            <button type="button" onClick={() => window.open('https://timoncool.github.io/YuE2-Studio/stats.html', '_blank', 'noreferrer')} className="text-sm leading-5 text-zinc-600 underline underline-offset-2 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white">
              {t('hubTelemetryStats')}
            </button>
            {telemetryPreview && <HubTelemetryPreview onClose={() => setTelemetryPreview(false)} />}
          </div>
        )}

        {/* Everything below is optional, and stays that way. */}
        <div className="mt-8">
          <div className="text-xs font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{t('optionalExtras')}</div>
          <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('optionalExtrasHint')}</p>
          <div className="mt-3 space-y-3">
            {extras}
          </div>
        </div>
      </fieldset>
    </div>
  );
};
