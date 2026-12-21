import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { Hint } from './kit/Hint';
import { formatSize } from '../services/fileSize';
import { SELF_READ, useSetupStatus } from '../services/studioQueries';
import { Check, FolderOpen, Loader2, RotateCw, Terminal } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { poll } from '../services/poll';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import { engineCardText } from '../i18n/engineCards';
import { Select } from './kit/Select';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { ReasonDetails } from './kit/ReasonDetails';
import { ruFixSettings } from '../i18n/ruFixSettings';
import { SecondaryButton } from './kit/Buttons';
import { Disclosure } from './kit/Disclosure';
import { WhereItRuns } from './WhereItRuns';

/**
 * Launch options for the local engine.
 *
 * These are `yue-server` command-line flags, read once at startup, so saving
 * them restarts the engine. `--max-batch` is the ceiling on how many songs one
 * request may compose, which is why the create panel clamps to it.
 */

type ComputeBackend = 'auto' | 'cuda' | 'hip' | 'vulkan' | 'cpu';
type FlashAttention = 'auto' | 'on' | 'off';
type KvQ8Off = 'processor' | 'vulkan' | 'hip' | 'flash_attention_off' | null;
type KvCache = 'auto' | 'f16' | 'q8';

/** The KV cache the running engine took, and why (`KvChoice` of the service). */
export interface KvCacheNow {
  q8: boolean;
  reason: 'set' | 'fits' | 'does_not_fit' | 'unmeasured' | 'processor' | 'vulkan' | 'flash_attention_off';
  need_gib: number | null;
  free_gib: number | null;
}

const gb = (gib: number | null) => (gib == null ? '?' : gib.toFixed(1));

/** The "Now" line under the KV cache choice. */
export function kvCacheNowLine(tt: (key: string) => string, now: KvCacheNow): string {
  const key = now.reason === 'set' ? (now.q8 ? 'kvCacheNowQ8Set' : 'kvCacheNowF16Set')
    : now.reason === 'fits' ? 'kvCacheNowFits'
      : now.reason === 'does_not_fit' ? 'kvCacheNowDoesNotFit'
        : now.reason === 'unmeasured' ? 'kvCacheNowUnmeasured'
          : 'kvCacheNowNoQ8';
  return tt(key).replace('{need}', gb(now.need_gib)).replace('{free}', gb(now.free_gib));
}

/** What the running engine was started with, as the service read it from the launch. */
interface InEffect {
  max_seq: number;
  /** `fitted_before`: fitted when this engine started and reset since; the next start takes the saved value. */
  max_seq_reason: 'full' | 'set' | 'fitted' | 'fitted_before';
  flash_attention: boolean;
  nar_chunk_seconds: number | null;
  keep_loaded?: boolean;
  /** set, fits, does_not_fit, not_on_card, free_unknown, unmeasured */
  keep_loaded_reason?: string | null;
  keep_loaded_need_gb?: number | null;
  keep_loaded_free_gb?: number | null;
}

type KeepLoaded = 'auto' | 'yes' | 'no';

type KeepState = Pick<InEffect, 'keep_loaded' | 'keep_loaded_reason' | 'keep_loaded_need_gb' | 'keep_loaded_free_gb'>;

/** The line under the choice: whether the running engine keeps its models, and why. */
export function keepLoadedNow(inEffect: KeepState, t: (key: string) => string): string {
  const reason = inEffect.keep_loaded_reason ?? 'set';
  const why = reason === 'fits' || reason === 'does_not_fit'
    ? t(reason === 'fits' ? 'keepLoadedReasonFits' : 'keepLoadedReasonNoRoom')
      .replace('{need}', (inEffect.keep_loaded_need_gb ?? 0).toFixed(1))
      .replace('{free}', (inEffect.keep_loaded_free_gb ?? 0).toFixed(1))
    : t(reason === 'not_on_card' ? 'keepLoadedReasonNotOnCard' : reason === 'set' ? 'keepLoadedReasonSet' : reason === 'unmeasured' ? 'keepLoadedReasonUnmeasured' : reason === 'in_use' ? 'keepLoadedReasonInUse' : 'keepLoadedReasonUnknown');
  return t(inEffect.keep_loaded ? 'keepLoadedNowKept' : 'keepLoadedNowNotKept').replace('{reason}', why);
}

interface EngineOptions {
  backend: ComputeBackend;
  keep_loaded: KeepLoaded;
  max_batch: number | null;
  max_seq: number | null;
  vae_core: number | null;
  vae_halo: number | null;
  /** Seconds a later chunk of the sound hears the song again before its fade; null: 30. */
  chunk_overlap_seconds: number | null;
  flash_attention: FlashAttention;
  kv_cache: KvCache;
  clamp_fp16: boolean;
  /** Stable GPU identity; null selects Auto. */
  gpu?: string | null;
  /** Any other launch flag, as one line. It reaches the engine after the flags above. */
  extra_args: string;
  /** A hand-built engine (yue2.cpp) to run instead of the bundled one; null: the bundled engine. */
  engine_bin?: string | null;
}

const DEFAULTS: EngineOptions = {
  backend: 'auto',
  keep_loaded: 'auto',
  max_batch: null,
  max_seq: null,
  vae_core: null,
  vae_halo: null,
  chunk_overlap_seconds: null,
  flash_attention: 'auto',
  kv_cache: 'auto',
  clamp_fp16: false,
  gpu: null,
  extra_args: '',
  engine_bin: null,
};

interface GpuInventory {
  cards: { index: number; uuid: string; name: string; memory_gb: number; pci?: string }[] | null;
  chosen_uuid?: string | null;
  chosen_missing?: string | null;
}

const gpuText = {
  de: { next: 'Die neue Grafikkarte gilt ab dem nächsten Start', reselect: 'Wähle deine Grafikkarte erneut', running: 'Läuft auf', save: 'Speichern', hipAuto: 'Die größte AMD-Karte mit HIP-Paket' },
  en: { next: 'The new card applies from the next start', reselect: 'Choose your graphics card again', running: 'Running on', save: 'Save', hipAuto: 'The largest AMD card with a HIP package' },
  sl: { next: 'Nova grafična kartica velja od naslednjega zagona', reselect: 'Znova izberite grafično kartico', running: 'Teče na', save: 'Shrani', hipAuto: 'Kartica AMD z največ pomnilnika, za katero je na voljo paket HIP' },
  ru: { next: 'Новая карта — со следующего запуска', reselect: 'Выберите карту заново', running: 'Работает на карте', save: 'Сохранить', hipAuto: 'Самая большая карта AMD с пакетом HIP' },
  zh: { next: '新显卡将在下次启动时启用', reselect: '请重新选择显卡', running: '运行设备', save: '保存', hipAuto: '显存最大且有 HIP 组件的 AMD 显卡' },
  ja: { next: '新しい GPU は次回の起動から適用されます', reselect: 'GPU を選び直してください', running: '使用中の GPU', save: '保存', hipAuto: 'HIP パッケージがある最大の AMD GPU' },
  ko: { next: '새 그래픽 카드는 다음 시작부터 적용됩니다', reselect: '그래픽 카드를 다시 선택하세요', running: '사용 중인 GPU', save: '저장', hipAuto: 'HIP 패키지가 있는 가장 큰 AMD 카드' },
  pt: { next: 'A nova placa será usada na próxima inicialização', reselect: 'Escolha a placa de vídeo novamente', running: 'Em execução na placa', save: 'Salvar', hipAuto: 'A maior placa AMD com pacote HIP' },
  hu: { next: 'Az új kártya a következő indításkor lép életbe', reselect: 'Válassz újra videokártyát', running: 'Futtatás ezen a kártyán', save: 'Mentés', hipAuto: 'A legnagyobb AMD-kártya HIP-csomaggal' },
};

type NumberKey = 'max_batch' | 'max_seq' | 'vae_core' | 'vae_halo' | 'chunk_overlap_seconds';

const CONTROL = FIELD_CONTROL;

const Toggle: React.FC<{ label: string; hint: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; note?: string | null }> = ({ label, hint, checked, onChange, disabled, note }) => (
  <label className={`flex items-start gap-3 py-2 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} className="mt-0.5 h-4 w-4 accent-pink-500" />
    <span className="min-w-0">
      <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{label}</span>
      <span className="mt-0.5 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{hint}</span>
      {note && <span className="mt-0.5 block"><Notice variant="plain" role={null} text={note} /></span>}
    </span>
  </label>
);

export const EngineSettings: React.FC = () => {
  const [trainingVram, setTrainingVram] = useState<number | null>(null);
  const [trainingFailure, setTrainingFailure] = useState<Failure>();
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/v1/training/pack/runtime', { headers: SELF_READ, signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const training: { min_vram_gb: number } = await response.json();
        if (!Number.isFinite(training.min_vram_gb)) throw new Error('Invalid training runtime status');
        if (!controller.signal.aborted) setTrainingVram(training.min_vram_gb);
      } catch (error) {
        if (!controller.signal.aborted) setTrainingFailure(failureOf('engineStatus', error));
      }
    })();
    return () => controller.abort();
  }, []);
  const { t, language } = useI18n();
  const cardText = engineCardText[language];
  const tt = t as unknown as (key: string) => string;
  const { data: setup } = useSetupStatus<{ hardware?: { onProcessor?: boolean; shortOfSmallestSet?: number | null; totalVramGb?: number }; engine_on_processor?: boolean }>();
  const [options, setOptions] = useState<EngineOptions>(DEFAULTS);
  const [saved, setSaved] = useState<EngineOptions>(DEFAULTS);
  const [engineOptionsSettled, setEngineOptionsSettled] = useState(false);
  const [engineFileOpen, setEngineFileOpen] = useState(false);
  const engineFileInitialized = useRef(false);
  const [hostPlatform, setHostPlatform] = useState<string>();
  const [gpuReselect, setGpuReselect] = useState(false);
  const [runningGpu, setRunningGpu] = useState<string | null>(null);
  const macHost = hostPlatform === 'macos';
  // Which engine executable a start takes and which one is running, so the
  // page answers "did my change apply?" without opening the engine log.
  const [runtime, setRuntime] = useState<{ executable: string | null; executable_source: string; running_executable: string | null; engine_starting: boolean } | null>(null);
  // The KV cache and flash attention of the running engine, and the cache the saved settings start the next one with.
  const [audioCppKeep, setAudioCppKeep] = useState<KeepState | null>(null);
  const [inEffect, setInEffect] = useState<InEffect | null>(null);
  // why a KV cache in Q8 cannot apply here, as the service reads the machine (an Auto it resolves to the processor)
  const [serverKvQ8Off, setServerKvQ8Off] = useState<KvQ8Off>(null);
  const [kvCacheNow, setKvCacheNow] = useState<KvCacheNow | null>(null);
  const kvQ8Off: KvQ8Off = options.backend === 'cpu' ? 'processor' : options.backend === 'vulkan' ? 'vulkan' : options.backend === 'hip' ? 'hip' : options.flash_attention === 'off' ? 'flash_attention_off'
    : options.backend === saved.backend && options.flash_attention === saved.flash_attention ? serverKvQ8Off : null;
  const [savedMaxSeq, setSavedMaxSeq] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<Failure | null>(null);

  // The native file picker belongs to the studio process: this window is a
  // browser and cannot open one. Nothing is changed until the user saves,
  // the same as every other field on this page.
  const browseEngine = async () => {
    setPicking(true);
    setError(null);
    try {
      const response = await fetch('/engine/pick-executable', { method: 'POST' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Opening the file picker failed (${response.status})`);
      if (body?.picked && typeof body.path === 'string') {
        setOptions(current => ({ ...current, engine_bin: body.path }));
      }
    } catch (reason) {
      setError(failureOf('enginePicker', reason));
    } finally {
      setPicking(false);
    }
  };

  const load = useCallback(async (preserveDraft = false) => {
    try {
      const response = await fetch('/engine/options');
      if (!response.ok) throw new Error(`Engine options are unavailable (${response.status})`);
      const body: { options: EngineOptions; platform?: string; gpu_reselect?: boolean; running_gpu_name?: string | null; in_effect?: InEffect | null; audio_cpp_keep_loaded?: KeepState | null; saved_max_seq?: number; kv_q8_off_reason?: KvQ8Off; kv_cache_now?: KvCacheNow | null; executable?: string | null; executable_source?: string; running_executable?: string | null; engine_starting?: boolean } = await response.json();
      setHostPlatform(body.platform);
      setGpuReselect(body.gpu_reselect === true);
      setRunningGpu(body.running_gpu_name ?? null);
      setInEffect(body.in_effect ?? null);
      setAudioCppKeep(body.audio_cpp_keep_loaded ?? null);
      setServerKvQ8Off(body.kv_q8_off_reason ?? null);
      setKvCacheNow(body.kv_cache_now ?? null);
      setSavedMaxSeq(typeof body.saved_max_seq === 'number' ? body.saved_max_seq : null);
      // A settings file written before a flag existed arrives without it;
      // the default keeps the comparison below honest.
      if (!preserveDraft) setOptions({ ...DEFAULTS, ...body.options });
      setSaved({ ...DEFAULTS, ...body.options });
      if (!engineFileInitialized.current) {
        setEngineFileOpen(Boolean(body.options.engine_bin));
        engineFileInitialized.current = true;
      }
      setRuntime({
        executable: body.executable ?? null,
        executable_source: body.executable_source ?? 'bundled',
        running_executable: body.running_executable ?? null,
        engine_starting: body.engine_starting === true,
      });
    } catch (reason) {
      setError(failureOf('engineOptions', reason));
    } finally {
      setEngineOptionsSettled(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const [hip, setHip] = useState<{ platform_supported: boolean; gfx?: string; driver?: string; supported: boolean; installed: boolean;
    installing: boolean; missing_bytes: number; reason?: string;
    download?: { downloaded_bytes: number; total_bytes: number; done: boolean; error?: string } } | null>(null);
  const [hipRefresh, setHipRefresh] = useState(0);
  const hipTargetGeneration = useRef(0);
  const [hipFailure, setHipFailure] = useState<Failure>();
  const hipPollInterval = hip?.installing ? 700 : 3500;
  useEffect(() => {
    let current = true;
    const generation = hipTargetGeneration.current;
    const stop = poll(async () => {
      try {
        const response = await fetch('/engine/hip');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const status = await response.json();
        if (current && generation === hipTargetGeneration.current) {
          setHip(status);
          setHipFailure(undefined);
        }
      } catch (reason) {
        if (current && generation === hipTargetGeneration.current) setHipFailure(failureOf('hipControl', reason));
      }
    }, hipPollInterval);
    return () => { current = false; stop(); };
  }, [hipRefresh, hipPollInterval]);

  const dirty = JSON.stringify(options) !== JSON.stringify(saved);
  const gpuChanged = options.backend !== saved.backend || options.gpu !== saved.gpu;
  const gpuOnly = gpuChanged && JSON.stringify({ ...options, backend: saved.backend, gpu: saved.gpu }) === JSON.stringify(saved);
  // The package endpoint targets saved options, never the draft in the picker.
  const canInstallHip = !macHost && runtime !== null && !busy && !gpuChanged && !hipFailure
    && hip?.platform_supported && hip.supported && !hip.installed && !hip.installing;
  // A different card's package is unknown until saved. Keep launch edits in the draft
  // so this first PUT cannot unexpectedly restart the engine.
  const saveHipCardFirst = options.backend === 'hip' && gpuChanged && !gpuOnly
    && (options.gpu != null || saved.gpu != null);
  const hipStatusUnknown = options.backend === 'hip' && (!hip || !!hipFailure);
  const hipUnavailable = hipStatusUnknown || (options.backend === 'hip' && !hip?.installed);
  const hipNotReady = hipUnavailable || (options.backend === 'hip' && gpuChanged);

  const controlHip = async (method: 'POST' | 'DELETE') => {
    if (method === 'POST' && !canInstallHip) return;
    setError(null);
    try {
      const response = await fetch('/engine/hip', { method });
      if (!response.ok) throw new Error((await response.json()).error);
      setHipRefresh(value => value + 1);
    } catch (reason) {
      setError(failureOf('hipControl', reason));
    }
  };
  const backends: ComputeBackend[] = macHost ? ['auto', 'cpu'] :
    (['auto', 'cuda', 'hip', 'vulkan', 'cpu'] as const).filter(value => value !== 'hip' || hip?.platform_supported || options.backend === 'hip');

  // The cache stepped down after the card ran out of memory goes back to the model's full context.
  const resetFitted = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/engine/options/fitted', { method: 'DELETE' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Resetting the fitted KV cache failed (${response.status})`);
      setNotice(body?.engine_restarted ? t('engineOptionsSavedRestarted') : t('engineOptionsSavedLater'));
      void load();
    } catch (reason) {
      setError(failureOf('engineFitted', reason));
    } finally {
      setBusy(false);
    }
  };

  const save = async (restartAfterSaving = false) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/engine/options', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(saveHipCardFirst ? { ...saved, backend: options.backend, gpu: options.gpu } : options),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Saving the engine options failed (${response.status})`);
      if (gpuChanged) {
        // The previous poll can settle before React cleans up its effect.
        hipTargetGeneration.current++;
        setHip(null);
        setHipFailure(undefined);
        setHipRefresh(value => value + 1);
      }
      setSaved({ ...DEFAULTS, ...body.options });
      setNotice(gpuChanged ? gpuText[language].next : body.engine_restarted
        ? t('engineOptionsSavedRestarted')
        : t('engineOptionsSavedLater'));
      if (saveHipCardFirst) {
        setGpuReselect(false);
        setInEffect(null);
        setSavedMaxSeq(null);
        setKvCacheNow(null);
        setServerKvQ8Off(null);
        await load(true);
        return;
      }
      if (restartAfterSaving && gpuOnly) {
        await restart();
        return;
      }
      // The restart, or the lack of one, changed which engine is running.
      void load();
    } catch (reason) {
      setError(failureOf('engineSave', reason));
    } finally {
      setBusy(false);
    }
  };

  // What the engine is saying. It used to be on a page of its own; it belongs
  // with the flags that started the process.
  const [logs, setLogs] = useState<string[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  useEffect(() => {
    if (!logsOpen) return;
    const read = () => fetch('/v1/engine/logs', { headers: SELF_READ })
      .then(response => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((body: { lines?: string[] }) => setLogs((body.lines ?? []).slice(-200)))
      .catch(() => undefined);
    return poll(read, 2000);
  }, [logsOpen]);

  const restart = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/engine/restart', { method: 'POST' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Restarting the engine failed (${response.status})`);
      setNotice(t('engineRestarted'));
      void load();
    } catch (reason) {
      setError(failureOf('engineRestart', reason));
    } finally {
      setBusy(false);
    }
  };

  const [inventory, setInventory] = useState<{ backend: ComputeBackend; gpuBackend: ComputeBackend; savedBackend: ComputeBackend; savedGpu: EngineOptions['gpu']; data: GpuInventory } | null>(null);
  const backend = options.backend;
  const gpu = options.gpu == null ? null : String(options.gpu);
  const gpuBackend = backend === 'cpu'
    ? (gpu?.startsWith('vulkan:') ? 'vulkan' : gpu ? 'cuda' : 'cpu')
    : backend === 'auto' ? 'cuda' : backend;
  useEffect(() => {
    setInventory(null);
    if (macHost) return;
    let current = true;
    void fetch(`/v1/system/gpus?backend=${gpuBackend}`, { headers: SELF_READ })
      .then(response => (response.ok ? response.json() : null))
      .then((data: GpuInventory | null) => {
        if (!current || !data) return;
        if (gpuBackend === 'hip') {
          // Older services may ignore the backend and return the CUDA inventory.
          const cards = Array.isArray(data.cards) ? data.cards.filter(card =>
            typeof card?.pci === 'string' && /^(?:[0-9a-f]{4}:)?[0-9a-f]{2}:[01][0-9a-f]\.[0-7]$/i.test(card.pci)
            && typeof card.uuid === 'string' && /^vulkan:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(card.uuid)
          ) : null;
          const { chosen_uuid } = data;
          data = { ...data, cards, chosen_uuid: saved.gpu && cards?.some(card => card.uuid === chosen_uuid) ? chosen_uuid : null };
        }
        setInventory({ backend, gpuBackend, savedBackend: saved.backend, savedGpu: saved.gpu, data });
      })
      .catch(() => {
        if (current) setInventory(null);
      });
    return () => { current = false; };
  }, [backend, gpuBackend, macHost, runtime, saved.backend, saved.gpu]);
  const cards = inventory?.backend === backend && inventory.gpuBackend === gpuBackend ? inventory.data : null;
  const unchangedGpu = backend === saved.backend && options.gpu === saved.gpu;
  const resolvedGpu = unchangedGpu && inventory?.savedBackend === saved.backend && inventory.savedGpu === saved.gpu ? cards?.chosen_uuid : null;
  const vulkanUuid = backend === 'vulkan' && gpu?.startsWith('GPU-') ? `vulkan:${gpu.slice(4).toLowerCase()}` : null;
  const previewGpu = cards?.cards?.find(card => card.uuid.toLowerCase() === vulkanUuid)?.uuid;
  const chosenCard = resolvedGpu ?? previewGpu ?? gpu;
  const selectedCard = cards?.cards?.find(card => card.uuid === chosenCard);
  const cardMissing = chosenCard !== null && !selectedCard;
  const showGpuChoice = !macHost && (options.gpu != null || Boolean(cards?.cards?.length));

  const numberField = (key: NumberKey, label: string, placeholder: string, hint: string, min: number, max: number, step: number, hintMore?: string) => (
    <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
      <span className="mb-1.5 block">{label}{hintMore && <>{' '}<Hint text={hintMore} /></>}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        value={options[key] ?? ''}
        onChange={event => {
          const value = Number(event.target.value);
          setOptions(current => ({ ...current, [key]: event.target.value === '' || !Number.isFinite(value) ? null : value }));
        }}
        className={CONTROL}
      />
      <span className="mt-1 block font-normal text-zinc-500">{hint}</span>
    </label>
  );

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
        <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{tt('computeBackendLabel')}</span>
        <div
          className={`mt-2 grid gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-black/30 ${backends.length === 5
            ? 'grid-cols-6 max-sm:[&>button]:col-span-2 max-sm:[&>button:nth-last-child(-n+2)]:col-span-3 sm:grid-cols-5'
            : backends.length === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2'}`}
          role="radiogroup"
          aria-label={tt('computeBackendLabel')}
        >
          {backends.map(value => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={options.backend === value}
              disabled={value === 'hip' && !(hip?.platform_supported && (hip.supported || hip.installed))}
              onClick={() => setOptions(current => {
                if (current.backend === value) return current;
                if (value === 'cpu') return { ...current, backend: value };
                const compatibleBackend = value === 'cuda' || value === 'vulkan'
                  || (value === 'auto' && current.backend !== 'hip');
                const keepGpu = compatibleBackend && typeof current.gpu === 'string'
                  && (current.gpu.startsWith('GPU-') || (value === 'vulkan' && current.backend === 'cpu' && current.gpu.startsWith('vulkan:')));
                return { ...current, backend: value, gpu: keepGpu ? current.gpu : null };
              })}
              className={`rounded-md px-2 py-1.5 text-xs font-semibold transition-all ${options.backend === value ? 'bg-white text-black shadow-xs dark:bg-zinc-700 dark:text-white' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}
            >
              {tt(`computeBackend_${value}`)}
            </button>
          ))}
        </div>
        <span className="mt-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{tt(macHost && options.backend !== 'cpu' ? 'computeBackendHint_macAuto' : `computeBackendHint_${options.backend}`)}</span>
        {!macHost && hipFailure && <FailureNote compact failure={hipFailure} />}
        {!macHost && (hip?.platform_supported || options.backend === 'hip') && hip && (
          <div className="mt-2 space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
            <div>{[hip.gfx, hip.driver].filter(Boolean).join(' · ')}</div>
            {hip.reason && <Notice variant="plain" tone="info" text={ruFixSettings[language].hipUnavailable}><ReasonDetails text={hip.reason} /></Notice>}
            {gpuChanged && (options.backend === 'hip' || !hip.installed) && (
              <Notice variant="plain" tone="info" text={gpuText[language].save} />
            )}
            {hip.download?.error && <FailureNote failure={{ key: 'hipDownload', detail: hip.download.error }} action={canInstallHip ? { label: tt('hipInstall'), run: () => void controlHip('POST') } : undefined} />}
            {hip.installing ? (
              <div>
                <span role="status">{tt('hipInstalling')}</span>
                {Boolean(hip.download?.total_bytes) && <progress max={hip.download!.total_bytes} value={hip.download!.downloaded_bytes} />}
                {!hip.download?.done && <button type="button" onClick={() => void controlHip('DELETE')}>{tt('hipCancel')}</button>}
              </div>
            ) : canInstallHip && (
              <SecondaryButton onClick={() => void controlHip('POST')}>
                {tt('hipInstall')}{hip.missing_bytes > 0 ? ` · ${formatSize(hip.missing_bytes, language)}` : ''}
              </SecondaryButton>
            )}
          </div>
        )}
        {setup?.hardware?.onProcessor && <span className="mt-2 block"><Notice variant="plain" role={null} text={tt('songsOnProcessor')} /></span>}
        {setup?.hardware?.shortOfSmallestSet && (
          <span className="mt-2 block"><Notice variant="plain" role={null}
            text={tt('cardShortOfSet').replace('{have}', (setup.hardware.totalVramGb ?? 0).toFixed(1)).replace('{need}', String(setup.hardware.shortOfSmallestSet))} /></span>
        )}
        {setup?.engine_on_processor && <span className="mt-2 block"><Notice variant="plain" role={null} text={tt('engineOnProcessorHint')} /></span>}
      </div>

      <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
        <WhereItRuns trainingVram={trainingVram} failure={trainingFailure} />
      </div>

      {(showGpuChoice || runningGpu) && (
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
          <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{t('gpuChoice')}</span>
          {showGpuChoice && (
            <Select<string>
              label={t('gpuChoice')}
              value={chosenCard === null ? '' : String(chosenCard)}
              onChange={gpu => setOptions(current => ({ ...current, gpu: gpu || null }))}
              className="mt-2"
              inputClassName={CONTROL}
              options={[
                { value: '', label: backend === 'hip' ? gpuText[language].hipAuto : t('gpuChoiceFirst') },
                ...(cardMissing ? [{ value: String(chosenCard), label: t('gpuChoiceMissing').replace('{index}', String(chosenCard)) }] : []),
                ...(cards?.cards ? cards.cards.map(card => {
                  const memory = formatSize(card.memory_gb * 1024 ** 3, language, 0);
                  // HIP numbers cards its own way: the card is named by its PCI slot, not by Vulkan's index.
                  return backend === 'hip'
                    ? { value: card.uuid, label: `PCI ${card.pci} · ${memory}`, hint: card.name }
                    : { value: card.uuid, label: `${card.index}: ${card.name} · ${memory}` };
                }) : []),
              ]}
            />
          )}
          {backend === 'hip' && showGpuChoice && selectedCard && (
            <p className="mt-1 wrap-anywhere text-xs leading-5 text-zinc-600 dark:text-zinc-300">{selectedCard.name}</p>
          )}
          {runningGpu && <p className="mt-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{gpuText[language].running}: {runningGpu}</p>}
          {showGpuChoice && cardMissing && (
            <div className="mt-2">
              <Notice variant="plain" role={null} text={cards?.chosen_missing || t('gpuChoiceGone').replace('{index}', String(chosenCard))} />
              <SecondaryButton className="mt-2" onClick={() => setOptions(current => ({ ...current, gpu: null }))}>{t('clear')}</SecondaryButton>
            </div>
          )}
        </div>
      )}
      {gpuReselect && <Notice variant="plain" role={null} text={gpuText[language].reselect} />}

      <div
        hidden={!engineOptionsSettled}
        className="rounded-xl border border-zinc-200 p-3 dark:border-white/10"
        onToggle={event => {
          const details = event.target;
          if (details instanceof HTMLDetailsElement && details.parentElement === event.currentTarget) {
            engineFileInitialized.current = true;
            setEngineFileOpen(details.open);
          }
        }}
      >
        <Disclosure open={engineFileOpen} title={
          <span>
            {t('engineBinLabel')}
            {options.engine_bin && <span className="ml-1.5 font-mono text-xs font-normal text-pink-600 dark:text-pink-300">· {options.engine_bin.split(/[\\/]/).pop()}</span>}
          </span>
        }>
          <input
            type="text"
            value={options.engine_bin ?? ''}
            onChange={event => setOptions(current => ({ ...current, engine_bin: event.target.value === '' ? null : event.target.value }))}
            spellCheck={false}
            placeholder={t('engineBinBundled')}
            className={`${CONTROL} font-mono text-xs`}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void browseEngine()}
              disabled={busy || picking}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
            >
              {picking ? <Loader2 size={13} className="animate-spin" /> : <FolderOpen size={13} />} {t('engineBinBrowse')}
            </button>
            <button
              type="button"
              onClick={() => setOptions(current => ({ ...current, engine_bin: null }))}
              disabled={!options.engine_bin || busy}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
            >
              {t('engineBinBundled')}
            </button>
          </div>
          <span className="mt-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('engineBinHint')}{' '}<Hint text={t('engineBinHintMore')} /></span>
          {runtime && (
            <span className="mt-1 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">
              {runtime.running_executable ? `${t('engineBinRunning')}: ${runtime.running_executable}` : runtime.engine_starting ? t('engineBinStarting') : t('engineBinNotRunning')}
              {runtime.executable && runtime.executable !== runtime.running_executable ? ` · ${t('engineBinNextStart')}: ${runtime.executable}` : ''}
              {runtime.executable_source === 'environment' ? ` · ${t('engineBinEnvOverride')}` : ''}
            </span>
          )}
        </Disclosure>
      </div>

      <label className="block rounded-xl border border-zinc-200 p-3 dark:border-white/10">
        <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{t('keepLoadedLabel')}</span>
        <Select<string>
          label={tt('keepLoadedLabel')}
          value={options.keep_loaded}
          onChange={keep => setOptions(current => ({ ...current, keep_loaded: keep as KeepLoaded }))}
          className="mt-2"
          inputClassName={CONTROL}
          options={[{ value: 'auto', label: tt('keepLoadedAuto') }, { value: 'yes', label: tt('keepLoadedYes') }, { value: 'no', label: tt('keepLoadedNo') }]}
        />
        <span className="mt-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('keepLoadedHint')}</span>
        {audioCppKeep && (
          <span className="mt-1 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">audio.cpp · {keepLoadedNow(audioCppKeep, tt)}</span>
        )}
        {inEffect?.keep_loaded !== undefined && (
          <span className="mt-1 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{keepLoadedNow(inEffect, tt)}</span>
        )}
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        {numberField('max_batch', t('maxBatchLabel'), '1', t('maxBatchHint'), 1, 8, 1, t('maxBatchHintMore'))}
        {numberField('max_seq', t('maxSeqLabel'), tt('maxSeqAuto'), t('maxSeqHintYue'), 8192, 24576, 1024)}
        {numberField('chunk_overlap_seconds', t('chunkOverlapLabel'), '30', t('chunkOverlapHint'), 0, 45, 1, t('chunkOverlapHintMore'))}
      </div>
      {inEffect && (
        <div className="-mt-1 space-y-0.5 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
          <span className="flex flex-wrap items-center gap-2">
            {tt('maxSeqNow').replace('{n}', String(inEffect.max_seq)).replace('{reason}', tt(
              inEffect.max_seq_reason === 'set' ? 'maxSeqReasonSet' : inEffect.max_seq_reason === 'full' ? 'maxSeqReasonFull' : 'maxSeqReasonFitted',
            ))}
            {inEffect.max_seq_reason === 'fitted' && (
              <button
                type="button"
                onClick={() => void resetFitted()}
                disabled={busy}
                title={tt('fittedResetHint')}
                className="rounded-md border border-zinc-300 px-2 py-0.5 text-[11px] font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
              >
                {tt('fittedReset')}
              </button>
            )}
          </span>
          {!inEffect.flash_attention && inEffect.nar_chunk_seconds != null && (
            <span className="block">{tt('narChunkNow').replace('{s}', String(inEffect.nar_chunk_seconds))}</span>
          )}
          {savedMaxSeq != null && savedMaxSeq !== inEffect.max_seq && (
            <span className="block"><Notice variant="plain" role={null} text={tt('maxSeqPending').replace('{n}', String(savedMaxSeq))} /></span>
          )}
        </div>
      )}

      <details className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
        <summary className="min-h-6 cursor-pointer text-sm font-medium text-zinc-800 dark:text-zinc-100">{cardText.fineTuning}</summary>
        <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">{cardText.fineTuningHint}</p>
        <div className="mt-2 divide-y divide-zinc-100 dark:divide-white/5">
          <label className="block py-2">
            <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{tt('flashAttentionLabel')}{' '}<Hint text={tt('flashAttentionHintMore')} /></span>
            <Select<string>
              label={tt('flashAttentionLabel')}
              value={options.flash_attention}
              onChange={mode => setOptions(current => ({ ...current, flash_attention: mode as FlashAttention }))}
              className="mt-2"
              inputClassName={CONTROL}
              options={[{ value: 'auto', label: tt('flashAttentionAuto') }, { value: 'on', label: tt('flashAttentionOn') }, { value: 'off', label: tt('flashAttentionOff') }]}
            />
            <span className="mt-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{tt('flashAttentionHint')}</span>
          </label>

          <label className="block py-2">
            <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{tt('kvCacheLabel')}{' '}<Hint text={tt('kvCacheHintMore')} /></span>
            <Select<string>
              label={tt('kvCacheLabel')}
              value={options.kv_cache}
              onChange={cache => setOptions(current => ({ ...current, kv_cache: cache as KvCache }))}
              className="mt-2"
              inputClassName={CONTROL}
              options={[{ value: 'auto', label: tt('kvCacheAuto') }, { value: 'f16', label: 'F16' }, { value: 'q8', label: 'Q8', disabled: kvQ8Off !== null }]}
            />
            <span className="mt-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{tt('kvCacheHint')}</span>
            {kvQ8Off !== null && (
              <span className="mt-1 block"><Notice variant="plain" role={null}
                text={kvQ8Off === 'processor' ? tt('kvQ8OffProcessor') : kvQ8Off === 'vulkan' ? tt('kvQ8OffVulkan') : kvQ8Off === 'hip' ? tt('kvQ8OffHip') : tt('kvQ8OffFlashAttention')} /></span>
            )}
            {kvCacheNow && <span className="mt-1 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{kvCacheNowLine(tt, kvCacheNow)}</span>}
          </label>

          <div className="grid gap-3 py-2 sm:grid-cols-2">
            {numberField('vae_core', t('vaeCoreLabel'), '512', t('vaeCoreHint'), 64, 4096, 64)}
            {numberField('vae_halo', t('vaeHaloLabel'), '16', t('vaeHaloHint'), 0, 256, 4)}
          </div>

          <Toggle
            label={t('clampFp16Label')}
            hint={t('clampFp16Hint')}
            checked={options.clamp_fp16}
            onChange={value => setOptions(current => ({ ...current, clamp_fp16: value }))}
          />

          <div className="py-2">
            <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-100">{t('extraArgsLabel')}{' '}<Hint text={t('extraArgsHintMore')} /></span>
            <div className="mt-2 space-y-2">
              <textarea
                value={options.extra_args}
                onChange={event => setOptions(current => ({ ...current, extra_args: event.target.value }))}
                rows={2}
                spellCheck={false}
                placeholder="--flag value --other=1"
                className={`${CONTROL} resize-y font-mono text-xs`}
              />
              <span className="block text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('extraArgsHint')}</span>
            </div>
          </div>
        </div>
      </details>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!dirty || busy || (hipStatusUnknown && !gpuOnly && !saveHipCardFirst)}
          className="inline-flex items-center gap-2 rounded-lg bg-linear-to-r from-orange-500 to-pink-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : null}
          {saveHipCardFirst ? `${gpuText[language].save} · ${t('gpuChoice')}`
            : gpuOnly || hipUnavailable ? gpuText[language].save : t('saveAndRestartEngine')}
        </button>
        <button
          type="button"
          // A restart applies what is saved, so anything typed and not saved
          // is saved first: the button does what the page shows.
          onClick={() => void (dirty ? save(true) : restart())}
          disabled={busy || hipNotReady}
          className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
        >
          <RotateCw size={13} /> {t('restartEngine')}
        </button>
      </div>

      <h4 className="pt-2 text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{cardText.diagnostics}</h4>
      <div className="rounded-xl border border-zinc-200 dark:border-white/10">
        <button
          type="button"
          onClick={() => setLogsOpen(open => !open)}
          className="flex w-full items-center gap-2 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-zinc-500 hover:text-pink-500"
        >
          <Terminal size={13} /> {t('engineLog')}
        </button>
        {logsOpen && (
          <div className="max-h-64 overflow-y-auto border-t border-zinc-200 bg-zinc-50 p-3 font-mono text-[11px] leading-4 text-zinc-600 dark:border-white/10 dark:bg-black/30 dark:text-zinc-400">
            {logs.length === 0 ? <span className="text-zinc-400">—</span> : logs.map((line, index) => <div key={index} className="wrap-break-word">{line}</div>)}
          </div>
        )}
      </div>

      <DiagnosticsPanel />

      {notice && (
        <p className="flex items-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <Check size={14} /> {notice}
        </p>
      )}
      {error && (
        <FailureNote compact failure={error} onClose={() => setError(null)} />
      )}
    </div>
  );
};
