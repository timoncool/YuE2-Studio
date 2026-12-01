import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf } from './kit/ErrorNote';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { assistantStatusChanged, useAssistantRuntime, useAssistantStatus } from '../services/studioQueries';
import { Check, Loader2, Square } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { AgentPanel } from './AgentPanel';
import { CliAgentPanel } from './CliAgentPanel';
import Combobox from './kit/Combobox';
import { loadNativeOpenRouterCatalog, refreshNativeOpenRouterCatalog, type NativeOpenRouterModel } from '../services/nativeOpenRouter';

/**
 * The parts of the writing assistant that are not the download.
 *
 * Which engine it is, what it runs on, which model, and the one button that
 * installs or removes it all live in `OptionalGroup` on the models page. This
 * is what is left over and belongs to nothing else: a GGUF the user already
 * has, the cloud model to send prompts to, the name a self-hosted server calls
 * its model, and the button that unloads the sidecar.
 *
 * It used to be a page of its own, with its own row of engine tabs and an
 * `OptionalGroup` nested inside it - the same capability drawn twice, one
 * inside the other, each with its own idea of what was installed.
 */

interface RuntimeStatus {
  running_model?: string | null;
  loading_model?: string | null;
  /** This Linux's glibc and the one the CUDA build of llama.cpp needs, when the card runs the Vulkan build instead. */
  llama_note?: { glibc: string; need: string } | null;
  active_download?: { error?: string | null } | null;
}

interface AssistantStatus {
  local_base_url?: string | null;
  local_model?: string | null;
  local_api_key_set?: boolean;
  openrouter_model?: string | null;
  managed_path?: string | null;
}

const INPUT =
  FIELD_CONTROL;

export const AssistantExtras: React.FC<{ engine: string }> = ({ engine }) => {
  const { t } = useI18n();

  const [localBaseUrl, setLocalBaseUrl] = useState('');
  const [localModel, setLocalModel] = useState('');
  const [localModels, setLocalModels] = useState<string[]>([]);
  const [localBusy, setLocalBusy] = useState(false);
  const [localKey, setLocalKey] = useState('');
  const [localKeySet, setLocalKeySet] = useState(false);
  const [localSavePending, setLocalSavePending] = useState(false);
  const localSettingsEdited = useRef(false);
  const [openRouterModelDraft, setOpenRouterModelDraft] = useState<string | null>(null);
  const [managedPath, setManagedPath] = useState('');
  const { data: runtime, refetch: loadRuntime } = useAssistantRuntime<RuntimeStatus>(engine === 'managed');
  const [catalog, setCatalog] = useState<NativeOpenRouterModel[]>([]);
  const [busy, setBusy] = useState<'save' | 'catalog' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const catalogRequest = useRef(0);
  const catalogRefresh = useRef<{ request: number; readSkipped: boolean } | null>(null);

  const readCatalog = useCallback(async () => {
    const request = ++catalogRequest.current;
    try {
      const models = await loadNativeOpenRouterCatalog();
      if (request === catalogRequest.current) {
        setCatalog(models.filter(model => model.capabilities.includes('prompt_enhancement')));
      }
    } catch (reason) {
      if (request === catalogRequest.current) {
        setMessage({ tone: 'error', text: reason instanceof Error ? reason.message : String(reason) });
      }
    }
  }, []);

  useEffect(() => {
    if (engine !== 'open_router') return;
    const onSettingsChanged = () => {
      const refresh = catalogRefresh.current;
      if (refresh?.request === catalogRequest.current) {
        refresh.readSkipped = true;
        return;
      }
      void readCatalog();
    };
    void readCatalog();
    window.addEventListener('yue:settings-changed', onSettingsChanged);
    return () => {
      catalogRequest.current++;
      window.removeEventListener('yue:settings-changed', onSettingsChanged);
    };
  }, [engine, readCatalog]);

  const { data: status } = useAssistantStatus<AssistantStatus>();
  const savedOpenRouterModel = status?.openrouter_model ?? '';
  const openRouterModel = openRouterModelDraft ?? savedOpenRouterModel;
  useEffect(() => {
    setOpenRouterModelDraft(draft => draft === savedOpenRouterModel ? null : draft);
  }, [savedOpenRouterModel]);

  const seeded = useRef(false);
  useEffect(() => {
    if (!status) return;
    if (!localSettingsEdited.current) {
      setLocalBaseUrl(status.local_base_url ?? '');
      setLocalModel(status.local_model ?? '');
    }
    if (seeded.current) return;
    seeded.current = true;
    setLocalKeySet(Boolean(status.local_api_key_set));
    setManagedPath(status.managed_path ?? '');
  }, [status]);

  const editLocalSettings = () => {
    localSettingsEdited.current = true;
    setLocalSavePending(true);
  };

  const changeLocalModel = (model: string) => {
    if (model === localModel) return;
    setLocalModel(model);
    editLocalSettings();
  };

  // The local server's settings save themselves as they change - no button to
  // press, and none to forget. Debounced so a URL is stored once it is typed,
  // not once per keystroke.
  const saveLocal = React.useCallback((base: string, model: string) => {
    if (!base.trim()) return;
    void fetch('/v1/assistant/status', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'local', local_base_url: base.trim() || null, local_model: model.trim() || null }),
    }).then(assistantStatusChanged, () => undefined);
  }, []);
  useEffect(() => {
    if (engine !== 'local' || !localSavePending) return;
    const timer = window.setTimeout(() => {
      saveLocal(localBaseUrl, localModel);
      setLocalSavePending(false);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [engine, localBaseUrl, localModel, localSavePending, saveLocal]);

  // The models the server offers, asked of it through the studio so the browser
  // never has to reach another origin. Typing the name by hand was a typo away
  // from a server that answered nothing.
  const fetchLocalModels = React.useCallback(async (base: string, signal?: AbortSignal) => {
    if (!base.trim()) return;
    setLocalBusy(true);
    try {
      const response = await fetch(`/v1/assistant/local-models?base=${encodeURIComponent(base.trim())}`, { signal });
      const body = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(body?.models)) throw new Error(body?.error || `HTTP ${response.status}`);
      setLocalModels(body.models);
    } catch (reason) {
      // a newer address took over; anything else is said where the models are listed
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      setLocalModels([]);
      setMessage({ tone: 'error', text: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setLocalBusy(false);
    }
  }, []);
  // Only when the address changes, not on every model edit, and once it stops
  // changing: a request per keystroke went to every half-typed host, each
  // waiting out its timeout on a connection the save behind it needed.
  useEffect(() => {
    if (engine !== 'local' || !localBaseUrl.trim()) return;
    const run = new AbortController();
    const timer = window.setTimeout(() => void fetchLocalModels(localBaseUrl, run.signal), 600);
    return () => {
      window.clearTimeout(timer);
      run.abort();
    };
  }, [engine, fetchLocalModels, localBaseUrl]);

  // The key of a server that asks for one (an OpenAI-compatible proxy, a
  // hosted llama.cpp). Stored by the service like the OpenRouter key and never
  // shown again; an empty field clears it.
  const saveLocalKey = async () => {
    try {
      const response = await fetch('/v1/assistant/local-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: localKey.trim() || null }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      setLocalKeySet(Boolean(body?.local_api_key_set));
      setLocalKey('');
      setMessage({ tone: 'ok', text: body?.local_api_key_set ? t('assistantKeySaved') : t('assistantKeyCleared') });
      void fetchLocalModels(localBaseUrl);
    } catch (reason) {
      setMessage({ tone: 'error', text: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const stopSidecar = async () => {
    await fetch('/v1/assistant/runtime/stop', { method: 'POST' }).catch(() => undefined);
    void loadRuntime().catch(() => undefined);
  };

  const loadCatalog = async () => {
    const refresh = { request: ++catalogRequest.current, readSkipped: false };
    catalogRefresh.current = refresh;
    setBusy('catalog');
    setMessage(null);
    try {
      const models = await refreshNativeOpenRouterCatalog();
      if (refresh.request === catalogRequest.current) {
        setCatalog(models.filter(model => model.capabilities.includes('prompt_enhancement')));
      }
    } catch (reason) {
      if (refresh.request === catalogRequest.current) {
        setMessage({ tone: 'error', text: reason instanceof Error ? reason.message : String(reason) });
        if (refresh.readSkipped) void readCatalog();
      }
    } finally {
      catalogRefresh.current = null;
      setBusy(null);
    }
  };

  /// Only the fields on screen are sent: the engine and the device belong to
  /// the control above, and writing them from here would fight it.
  const save = async () => {
    setBusy('save');
    setMessage(null);
    try {
      const response = await fetch('/v1/assistant/status', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          engine === 'open_router'
            ? { openrouter_model: openRouterModel.trim() || null }
            : engine === 'local'
              ? { local_model: localModel.trim() || null }
              : { managed_path: managedPath.trim() || null },
        ),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || String(response.status));
      assistantStatusChanged();

      // The provider page owns which model each capability uses, and the
      // assistant reads it from there. Saving here without updating it left two
      // screens naming different models and the request going to the other one.
      if (engine === 'open_router') {
        const configuration = await fetch('/v1/configuration').then((response) => response.json()).catch(() => null);
        const selections = configuration?.selections;
        if (Array.isArray(selections)) {
          await fetch('/v1/configuration', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              selections: selections.map((selection: { capability: string; mode: string; cloud_model: string | null }) =>
                selection.capability === 'prompt_enhancement'
                  ? { ...selection, mode: 'open_router', cloud_model: openRouterModel.trim() || null }
                  : selection,
              ),
            }),
          }).catch(() => undefined);
        }
      }
      setMessage({ tone: 'ok', text: t('assistantSaved') });
    } catch (reason) {
      setMessage({ tone: 'error', text: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setBusy(null);
    }
  };

  if (engine === 'agent') return <AgentPanel />;
  if (engine === 'cli') return <CliAgentPanel />;

  return (
    <div className="space-y-2">
      {engine === 'managed' && (
        <div className="rounded-lg border-2 border-dashed border-zinc-300 p-3 transition-colors hover:border-zinc-400 dark:border-white/10 dark:hover:border-white/20">
          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">{t('assistantOwnFile')}</label>
          <input
            value={managedPath}
            onChange={(event) => setManagedPath(event.target.value)}
            placeholder="D:\models\gemma-4-12b-it-qat-q4_0.gguf"
            className={`${INPUT} mt-1`}
          />
          <p className="mt-1 text-[11px] leading-4 text-zinc-500">{t('assistantOwnFileHint')}</p>
        </div>
      )}

      {engine === 'local' && (
        <div className="space-y-2">
          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">{t('assistantBaseUrl')}</label>
          <input
            value={localBaseUrl}
            onChange={(event) => {
              setLocalBaseUrl(event.target.value);
              editLocalSettings();
            }}
            placeholder="http://127.0.0.1:1234/v1"
            className={INPUT}
          />
          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">{t('assistantModel')}</label>
          <div className="flex items-center gap-2">
            {localModels.length > 0 ? (
              <Combobox label={t('assistantModel')} value={localModel} onChange={changeLocalModel} placeholder={t('assistantPickModel')} className="min-w-0 flex-1" inputClassName={INPUT}
                options={[...(localModel && !localModels.includes(localModel) ? [{ value: localModel, label: localModel }] : []), ...localModels.map((id) => ({ value: id, label: id }))]} />
            ) : (
              <input value={localModel} onChange={(event) => changeLocalModel(event.target.value)} placeholder="gemma-3-4b-it" className={INPUT} />
            )}
            <button
              type="button"
              onClick={() => void fetchLocalModels(localBaseUrl)}
              disabled={localBusy || !localBaseUrl.trim()}
              title={t('refresh')}
              className="shrink-0 rounded-lg border border-zinc-200 px-3 py-2 text-sm font-medium text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300"
            >
              {localBusy ? <Loader2 size={16} className="animate-spin" /> : t('refresh')}
            </button>
          </div>
          <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400">{t('assistantApiKey')}</label>
          <div className="flex items-center gap-2">
            <input
              type="password"
              autoComplete="off"
              value={localKey}
              onChange={(event) => setLocalKey(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void saveLocalKey(); }}
              placeholder={localKeySet ? t('assistantKeyIsSet') : t('assistantKeyOptional')}
              className={INPUT}
            />
            <button
              type="button"
              onClick={() => void saveLocalKey()}
              disabled={!localKey.trim() && !localKeySet}
              className="shrink-0 rounded-lg border border-zinc-200 px-3 py-2 text-sm font-medium text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300"
            >
              {localKey.trim() || !localKeySet ? t('save') : t('assistantKeyClear')}
            </button>
          </div>
          <p className="text-[11px] leading-4 text-zinc-500">{t('assistantLocalHint')}</p>
        </div>
      )}

      {engine === 'open_router' && (
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Combobox label={t('assistantModel')} value={openRouterModel}
              onChange={model => setOpenRouterModelDraft(model === savedOpenRouterModel ? null : model)}
              className="min-w-0 flex-1" inputClassName={INPUT}
              options={[
                { value: '', label: t('assistantPickModel') },
                ...(openRouterModel && !catalog.some((model) => model.id === openRouterModel) ? [{ value: openRouterModel, label: openRouterModel }] : []),
                ...catalog.map((model) => ({ value: model.id, label: model.name })),
              ]} />
            <button
              type="button"
              onClick={() => void loadCatalog()}
              disabled={busy !== null}
              className="shrink-0 rounded-lg border border-zinc-200 px-3 py-2 text-sm font-medium text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300"
            >
              {busy === 'catalog' ? <Loader2 size={16} className="animate-spin" /> : t('refresh')}
            </button>
          </div>
          <p className="text-[11px] leading-4 text-zinc-500">{t('assistantOpenRouterHint')}</p>
        </div>
      )}

      <div className="flex items-center gap-3 pt-1">
        {/* The local server saves itself as its fields change, so it needs no
            button; the others still keep their explicit Save. */}
        {engine !== 'local' && (
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy !== null}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
          >
            {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            {t('save')}
          </button>
        )}
        {runtime?.loading_model && (
          <span role="status" className="inline-flex items-center gap-2 text-xs">
            <Loader2 size={13} className="animate-spin" /> {t('starting')} {runtime.loading_model}
          </span>
        )}
        {(runtime?.running_model || runtime?.loading_model) && (
          <button
            type="button"
            onClick={() => void stopSidecar()}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 dark:border-white/10 dark:text-zinc-300"
          >
            <Square size={13} /> {t('assistantUnload')}
          </button>
        )}
        {message && (
          <span className={`text-xs ${message.tone === 'ok' ? 'text-emerald-600 dark:text-emerald-300' : 'text-red-600 dark:text-red-300'}`}>
            {message.text}
          </span>
        )}
      </div>
      {runtime?.active_download?.error && (
        <div className="mt-2"><FailureNote compact failure={failureOf('component', runtime.active_download.error)} /></div>
      )}
      {runtime?.llama_note && (
        <p className="px-1 text-[11px] text-zinc-500 dark:text-zinc-400">
          {t('assistantVulkanGlibc').replace('{need}', runtime.llama_note.need).replace('{glibc}', runtime.llama_note.glibc)}
        </p>
      )}
    </div>
  );
};
