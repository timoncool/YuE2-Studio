import React, { useCallback, useEffect, useState } from 'react';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { openRouterSettingsChanged, readJson } from '../services/studioQueries';
import { Check, Cloud, Cpu, Eye, EyeOff, Loader2, RefreshCw } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { musicSourceStrings } from '../i18n/musicSource';
import { settingsTails } from '../i18n/settingsTails';
import { ProxySettings } from './ProxySettings';
import { Select } from './kit/Select';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import Combobox from './kit/Combobox';

/**
 * Provider matrix.
 *
 * Music provider and model are selected per job in the generation editor.
 * Cover art, transcription and the writing assistant have separate settings.
 *
 *   * a capability can only be set to a provider that actually implements it —
 *     local engines come from `/v1/capabilities`, cloud models from the live
 *     OpenRouter catalog, and nothing is hardcoded in this file;
 *   * the API key is stored by the native server, never in browser storage,
 *     and the UI only ever learns whether one is configured.
 */

type CapabilityId = 'music_generation' | 'speech_to_text' | 'prompt_enhancement' | 'cover_art';

interface EngineDescriptor {
  id: string;
  display_name: string;
  capabilities: CapabilityId[];
  execution_mode: 'local' | 'open_router';
  installed: boolean;
}

interface ProviderSelection {
  capability: CapabilityId;
  mode: 'local' | 'open_router';
  local_engine: string | null;
  cloud_model: string | null;
}

interface CatalogModel {
  id: string;
  name: string;
  capabilities: CapabilityId[];
}

interface OpenRouterCatalog {
  models: CatalogModel[];
  suggested: Partial<Record<CapabilityId, string | null>>;
}

interface OpenRouterSettings {
  configured: boolean;
  source: 'environment' | 'local_store' | null;
  environment_variable: string;
}

const CONTROL = FIELD_CONTROL;

async function loadOpenRouterCatalog(refresh: boolean) {
  if (refresh) {
    const response = await fetch('/v1/openrouter/catalog/refresh', { method: 'POST' });
    if (!response.ok) {
      const body = await response.json();
      throw new Error(body?.error || `OpenRouter catalog request failed (${response.status})`);
    }
  }
  const catalog = await readJson<OpenRouterCatalog>('/v1/openrouter/catalog');
  if (!Array.isArray(catalog.models) || !catalog.suggested || !('cover_art' in catalog.suggested)) {
    throw new Error('Invalid OpenRouter catalog');
  }
  return catalog;
}

async function saveProviderSelections(selections: ProviderSelection[]) {
  const response = await fetch('/v1/configuration', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selections }),
  });
  if (!response.ok) throw new Error(`Saving the configuration failed (${response.status})`);
}

export const ProviderSettings: React.FC = () => {
  const { t } = useI18n();
  const [settings, setSettings] = useState<OpenRouterSettings | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const initializeCloudModels = useCallback(async (refresh: boolean) => {
    let operation: Failure['key'] = 'openRouterCatalog';
    try {
      const { suggested } = await loadOpenRouterCatalog(refresh);
      operation = 'settingsRead';
      const { selections } = await readJson<{ selections: ProviderSelection[] }>('/v1/configuration');
      if (!Array.isArray(selections)) throw new Error('Invalid provider configuration');

      const updates: ProviderSelection[] = [];
      for (const selection of selections) {
        const model = suggested[selection.capability];
        if (selection.mode === 'open_router' && !selection.cloud_model && model) {
          updates.push({ ...selection, cloud_model: model });
        }
      }
      operation = 'settingsSave';
      if (updates.length > 0) await saveProviderSelections(updates);
    } catch (reason) {
      setError(failureOf(operation, reason));
    }
  }, []);

  useEffect(() => {
    readJson<OpenRouterSettings>('/v1/openrouter/settings')
      .then(current => {
        setSettings(current);
        if (current.configured) void initializeCloudModels(false);
      })
      .catch(reason => setError(failureOf('settingsRead', reason)));
  }, [initializeCloudModels]);

  const saveKey = async (value: string | null) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/v1/openrouter/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: value }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || `Storing the key failed (${response.status})`);
      setSettings(body);
      setApiKey('');
      setNotice(value ? t('keyStored') : t('keyRemoved'));
      if (value) await initializeCloudModels(true);
      openRouterSettingsChanged();
    } catch (reason) {
      setError(failureOf('apiKey', reason));
    } finally {
      setBusy(false);
    }
  };

  const cloudReady = settings?.configured === true;

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-zinc-200 p-4 dark:border-white/10">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
              <Cloud size={16} className="text-pink-500" /> OpenRouter
            </h4>
            <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
              {t('openRouterIntro')}
            </p>
          </div>
          <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold ${cloudReady ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-zinc-500/10 text-zinc-500'}`}>
            {cloudReady ? (settings?.source === 'environment' ? t('keyFromEnvironment') : t('keyConfigured')) : t('noKey')}
          </span>
        </div>

        {settings?.source !== 'environment' && (
          <div className="mt-3 flex flex-wrap gap-2">
            <div className="relative min-w-[220px] flex-1">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={event => setApiKey(event.target.value)}
                placeholder={cloudReady ? t('providerKeyReplace') : 'sk-or-…'}
                autoComplete="off"
                className={`${CONTROL} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowKey(value => !value)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-pink-500"
                aria-label={t(showKey ? 'providerKeyHide' : 'providerKeyShow')}
                title={t(showKey ? 'providerKeyHide' : 'providerKeyShow')}
              >
                {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
            <button
              type="button"
              disabled={!apiKey.trim() || busy}
              onClick={() => void saveKey(apiKey)}
              className="rounded-lg bg-linear-to-r from-orange-500 to-pink-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : t('saveKey')}
            </button>
            {cloudReady && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveKey(null)}
                className="rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-600 hover:border-rose-400 hover:text-rose-600 dark:border-white/15 dark:text-zinc-300"
              >
                {t('removeKey')}
              </button>
            )}
          </div>
        )}
        {settings?.source === 'environment' && (
          <p className="mt-3 rounded-lg bg-zinc-500/10 px-3 py-2 text-xs text-zinc-600 dark:text-zinc-300">
            {settings.environment_variable} is set for this process and takes priority. Unset it to manage the key here.
          </p>
        )}
      </section>

      <ProxySettings />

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

type CoverCatalog =
  | { status: 'loading' | 'failed' }
  | { status: 'ready'; data: OpenRouterCatalog };

export const CoverModelChoice: React.FC<{ cloudReady: boolean | undefined }> = ({ cloudReady }) => {
  const { t, language } = useI18n();
  const [engines, setEngines] = useState<EngineDescriptor[]>([]);
  const [selection, setSelection] = useState<ProviderSelection | null>(null);
  const [catalog, setCatalog] = useState<CoverCatalog>({ status: 'loading' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Failure | null>(null);

  useEffect(() => {
    void Promise.all([
      readJson<{ engines: EngineDescriptor[] }>('/v1/capabilities'),
      readJson<{ selections: ProviderSelection[] }>('/v1/configuration'),
    ]).then(([capabilities, configuration]) => {
      if (!Array.isArray(capabilities.engines) || !Array.isArray(configuration.selections)) {
        throw new Error('Invalid cover model configuration');
      }
      const cover = configuration.selections.find(entry => entry.capability === 'cover_art');
      if (!cover) throw new Error('Missing cover model configuration');
      setEngines(capabilities.engines);
      setSelection(cover);
    }).catch(reason => setError(failureOf('settingsRead', reason)));
  }, []);

  const loadCatalog = useCallback(async (refresh: boolean) => {
    setCatalog({ status: 'loading' });
    try {
      const data = await loadOpenRouterCatalog(refresh);
      setCatalog({ status: 'ready', data });
    } catch (reason) {
      setCatalog({ status: 'failed' });
      setError(failureOf('openRouterCatalog', reason));
    }
  }, []);

  useEffect(() => {
    if (cloudReady) void loadCatalog(false);
  }, [cloudReady, loadCatalog]);

  const persist = useCallback(async (patch: Partial<ProviderSelection>) => {
    if (!selection) return;
    const next = { ...selection, ...patch };
    setSaving(true);
    setError(null);
    try {
      await saveProviderSelections([next]);
      setSelection(next);
    } catch (reason) {
      setError(failureOf('settingsSave', reason));
    } finally {
      setSaving(false);
    }
  }, [selection]);

  const local = engines.filter(engine => engine.execution_mode === 'local' && engine.capabilities.includes('cover_art'));
  const cloud = catalog.status === 'ready' ? catalog.data.models.filter(model => model.capabilities.includes('cover_art')) : [];
  const suggested = catalog.status === 'ready' ? catalog.data.suggested.cover_art : null;
  const loadingCatalog = catalog.status === 'loading';
  const needsSuggestion = cloudReady && selection?.mode === 'open_router' && !selection.cloud_model;

  // Save the suggested model so the generation service uses what the chooser shows.
  useEffect(() => {
    if (needsSuggestion && suggested) void persist({ cloud_model: suggested });
  }, [needsSuggestion, persist, suggested]);

  return (
    <section className="space-y-3">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white">
        <Cpu size={16} className="text-pink-500" /> {settingsTails[language].coverModel}
      </h4>
      {cloudReady && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { setError(null); void loadCatalog(true); }}
            disabled={loadingCatalog}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
          >
            <RefreshCw size={13} className={loadingCatalog ? 'animate-spin' : ''} /> {t('refreshCatalog')}
          </button>
          {catalog.status === 'ready' && <span className="text-xs text-zinc-500">{catalog.data.models.length}</span>}
        </div>
      )}
      {selection && (
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-zinc-800 dark:text-zinc-100">{t('coverArt')}</span>
            <div className="flex rounded-lg border border-zinc-200 p-0.5 dark:border-white/10">
              {(['local', 'open_router'] as const).map(mode => {
                const disabled = mode === 'local' ? local.length === 0 : !cloudReady;
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={disabled || saving}
                    aria-pressed={selection.mode === mode}
                    title={disabled ? t(mode === 'local' ? 'noLocalEngineForCapability' : 'configureKeyFirst') : undefined}
                    onClick={() => void persist({
                      mode,
                      local_engine: mode === 'local' ? (selection.local_engine ?? local[0]?.id ?? null) : null,
                      cloud_model: mode === 'open_router' ? selection.cloud_model : null,
                    })}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      selection.mode === mode ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900' : 'text-zinc-500'
                    }`}
                  >
                    {mode === 'local' ? t('modeLocal') : 'OpenRouter'}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-2.5">
            {selection.mode === 'local' ? (
              local.length > 0 ? (
                <Select<string>
                  label={t('coverArt')}
                  value={selection.local_engine ?? ''}
                  disabled={saving}
                  onChange={id => { if (id !== selection.local_engine) void persist({ local_engine: id }); }}
                  inputClassName={CONTROL}
                  options={local.map(engine => ({ value: engine.id, label: `${engine.display_name}${engine.installed ? '' : ` — ${t('notInstalledSuffix')}`}` }))}
                />
              ) : (
                <Notice variant="plain" role={null} text={t('noLocalEngineForCapability')} />
              )
            ) : cloudReady === false ? (
              <Notice
                variant="plain"
                role={null}
                text={settingsTails[language].coverNeedsKey}
                action={{
                  label: musicSourceStrings[language].openCloudSettings,
                  run: () => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'cloud' })),
                }}
              />
            ) : cloudReady && loadingCatalog ? (
              <Notice variant="plain" tone="info" text={settingsTails[language].coverLoading} />
            ) : cloudReady && cloud.length > 0 ? (
              <Combobox
                label={t('coverArt')}
                value={selection.cloud_model ?? suggested ?? ''}
                disabled={saving}
                onChange={id => { if (id !== (selection.cloud_model ?? suggested ?? '')) void persist({ cloud_model: id || null }); }}
                inputClassName={CONTROL}
                options={[{ value: '', label: t('chooseCatalogModel') }, ...cloud.map(model => ({ value: model.id, label: model.name }))]}
              />
            ) : cloudReady && catalog.status === 'ready' ? (
              <Notice variant="plain" role={null} text={t('noCatalogModelForCapability')} />
            ) : null}
          </div>
        </div>
      )}
      {error && (
        <FailureNote compact failure={error} onClose={() => setError(null)} />
      )}
    </section>
  );
};
