import React, { useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { karaokeStatusChanged, useKaraokeStatus } from '../services/studioQueries';
import { Check, Loader2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import Combobox from './kit/Combobox';
import { loadNativeOpenRouterCatalog, refreshNativeOpenRouterCatalog, type NativeOpenRouterModel } from '../services/nativeOpenRouter';

/**
 * The parts of karaoke timing that are not the download.
 *
 * Which recogniser, what it runs on, which model, and the button that installs
 * or removes the set are `OptionalGroup` on the models page. What is left is
 * whether timings are wanted at all, and - for the cloud recogniser - which
 * model on OpenRouter does the listening.
 *
 * This was a page with its own recogniser tabs, its own device picker and an
 * `OptionalGroup` underneath repeating both.
 */

const INPUT =
  FIELD_CONTROL;

export const KaraokeExtras: React.FC<{ engine: string }> = ({ engine }) => {
  const { t } = useI18n();

  const [enabled, setEnabled] = useState(false);
  const [openRouterModelDraft, setOpenRouterModelDraft] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<NativeOpenRouterModel[]>([]);
  const [busy, setBusy] = useState<'save' | 'catalog' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok'; text: string } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const catalogRequest = useRef(0);
  const catalogRefresh = useRef<number | null>(null);

  useEffect(() => {
    if (engine !== 'open_router') return;
    const readCatalog = async () => {
      if (catalogRefresh.current === catalogRequest.current) return;
      const request = ++catalogRequest.current;
      try {
        const models = await loadNativeOpenRouterCatalog();
        if (request === catalogRequest.current) {
          setCatalog(models.filter(model => model.capabilities.includes('speech_to_text')));
        }
      } catch (reason) {
        if (request === catalogRequest.current) {
          setFailure(failureOf('openRouterCatalog', reason));
        }
      }
    };
    void readCatalog();
    window.addEventListener('yue:settings-changed', readCatalog);
    return () => {
      catalogRequest.current++;
      window.removeEventListener('yue:settings-changed', readCatalog);
    };
  }, [engine]);

  const { data: status } = useKaraokeStatus();
  const savedOpenRouterModel = status?.openrouter_model ?? '';
  const openRouterModel = openRouterModelDraft ?? savedOpenRouterModel;
  useEffect(() => {
    setOpenRouterModelDraft(draft => draft === savedOpenRouterModel ? null : draft);
  }, [savedOpenRouterModel]);

  const enabledSeeded = useRef(false);
  useEffect(() => {
    if (!status) return;
    if (enabledSeeded.current) return;
    enabledSeeded.current = true;
    setEnabled(Boolean(status.enabled));
  }, [status]);

  /// The recogniser and the device belong to the control above; sending them
  /// from here would overwrite whatever it just saved.
  const write = async (body: object) => {
    const response = await fetch('/v1/karaoke/status', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      throw new Error(failure?.error || String(response.status));
    }
    karaokeStatusChanged();
  };

  const toggle = async (next: boolean) => {
    enabledSeeded.current = true;
    setEnabled(next);
    setMessage(null);
    setFailure(null);
    await write({ enabled: next }).catch((reason: unknown) => setFailure(failureOf('settingsSave', reason)));
  };

  const save = async () => {
    setBusy('save');
    setMessage(null);
    setFailure(null);
    try {
      await write({ openrouter_model: openRouterModel.trim() || null });
      setMessage({ tone: 'ok', text: t('assistantSaved') });
    } catch (reason) {
      setFailure(failureOf('settingsSave', reason));
    } finally {
      setBusy(null);
    }
  };

  const loadCatalog = async () => {
    const request = ++catalogRequest.current;
    catalogRefresh.current = request;
    setBusy('catalog');
    setMessage(null);
    setFailure(null);
    try {
      const models = await refreshNativeOpenRouterCatalog();
      if (request === catalogRequest.current) {
        setCatalog(models.filter(model => model.capabilities.includes('speech_to_text')));
      }
    } catch (reason) {
      if (request === catalogRequest.current) {
        setFailure(failureOf('openRouterCatalog', reason));
      }
    } finally {
      catalogRefresh.current = null;
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      <label className="flex w-fit cursor-pointer items-center gap-2 rounded-lg px-1 py-0.5 text-xs font-medium text-zinc-700 transition-colors hover:text-pink-600 dark:text-zinc-200 dark:hover:text-pink-400">
        <input type="checkbox" checked={enabled} onChange={(event) => void toggle(event.target.checked)} className="h-4 w-4 accent-pink-500" />
        {t('karaokeEnable')}
      </label>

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
            <button
              type="button"
              onClick={() => void save()}
              disabled={busy !== null}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/15 dark:text-zinc-200"
            >
              {busy === 'save' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
              {t('save')}
            </button>
          </div>
          <p className="text-[11px] leading-4 text-zinc-500">{t('karaokeOpenRouterHint')}</p>
        </div>
      )}

      {message && (
        <span className="text-xs text-emerald-600 dark:text-emerald-300">
          {message.text}
        </span>
      )}
      {failure && <FailureNote compact failure={failure} />}
    </div>
  );
};
