import type { FailureKey } from '../i18n/failures';
import { readJson } from './studioQueries';

export type CapabilityId = 'music_generation' | 'speech_to_text' | 'prompt_enhancement' | 'cover_art';

export interface ProviderSelection {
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

export interface OpenRouterCatalog {
  models: CatalogModel[];
  suggested: Partial<Record<CapabilityId, string | null>>;
}

export interface OpenRouterSettings {
  configured: boolean;
  source: 'environment' | 'local_store' | null;
  environment_variable: string;
}

export async function loadOpenRouterCatalog(refresh: boolean) {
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

export async function readCoverSelection() {
  const { selections } = await readJson<{ selections: ProviderSelection[] }>('/v1/configuration');
  if (!Array.isArray(selections)) throw new Error('Invalid provider configuration');
  const cover = selections.find(selection => selection.capability === 'cover_art');
  if (!cover) throw new Error('Missing cover model configuration');
  return cover;
}

export async function saveProviderSelection(selection: ProviderSelection) {
  const response = await fetch('/v1/configuration', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selections: [selection] }),
  });
  if (!response.ok) throw new Error(`Saving the configuration failed (${response.status})`);
}

type ReportFailure = (operation: FailureKey, reason: unknown) => void;

export async function initializeCloudModels(refresh: boolean, onError: ReportFailure) {
  let operation: FailureKey = 'openRouterCatalog';
  let changed = false;
  try {
    const { suggested } = await loadOpenRouterCatalog(refresh);
    // Only the status routes own the live provider for karaoke and the assistant.
    const statusRoutes = [
      { url: '/v1/karaoke/status', model: suggested.speech_to_text },
      { url: '/v1/assistant/status', model: suggested.prompt_enhancement },
    ];
    for (const { url, model } of statusRoutes) {
      if (!model) continue;
      operation = 'settingsRead';
      const status = await readJson<{ provider: string; openrouter_model?: string | null }>(url);
      if (typeof status.provider !== 'string') throw new Error(`Invalid provider status from ${url}`);
      if (status.provider !== 'open_router' || status.openrouter_model?.trim()) continue;

      operation = 'settingsSave';
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ openrouter_model: model }),
      });
      if (!response.ok) throw new Error(`Saving the model at ${url} failed (${response.status})`);
      changed = true;
    }

    if (suggested.cover_art) {
      operation = 'settingsRead';
      const cover = await readCoverSelection();
      if (cover.mode === 'open_router' && !cover.cloud_model?.trim()) {
        operation = 'settingsSave';
        await saveProviderSelection({ ...cover, cloud_model: suggested.cover_art });
        changed = true;
      }
    }
  } catch (reason) {
    onError(operation, reason);
  } finally {
    if (refresh || changed) window.dispatchEvent(new Event('yue:settings-changed'));
  }
}

export async function saveOpenRouterKey(
  value: string | null,
  onStored: (settings: OpenRouterSettings) => void,
  onDefaultsError: ReportFailure,
) {
  const response = await fetch('/v1/openrouter/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: value }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Storing the key failed (${response.status})`);
  }
  onStored(await response.json());
  if (value) await initializeCloudModels(true, onDefaultsError);
  else window.dispatchEvent(new Event('yue:settings-changed'));
}
