/**
 * LoRA adapters: the library the studio keeps, and what a request carries.
 *
 * The engine declares its slots, the parts of the model an adapter can change,
 * each with a role (composition, sound) the interface names. A request carries
 * one strength per slot; the service spells it the engine's way.
 */

import { useQuery } from '@tanstack/react-query';
import { formatSize } from './fileSize';
import type { Language } from '../i18n/translations';
import { queryClient, SELF_READ } from './studioQueries';

export type AdapterText = string | Partial<Record<Language, string>>;

/** The two DiT widths an adapter can be trained for; `lm` marks one of the planner. */
export type DitFamily = '2b' | 'xl' | 'lm';

export const familyLabel = (family: DitFamily) => (family === 'xl' ? 'XL' : family === '2b' ? '2B' : 'LM');

export interface AdapterSlot {
  id: string;
  role: string;
}

export interface InstalledAdapter {
  id: string;
  engine: string;
  name: AdapterText;
  description: AdapterText;
  kind: string;
  trigger?: string | null;
  author?: string | null;
  page?: string | null;
  scales: Record<string, number>;
  range?: [number, number] | null;
  /** The DiT width the weights fit, when known. */
  model?: DitFamily | null;
  slots: string[];
  origin: { type: 'catalog' | 'imported' | 'trained' | 'hub'; catalog_id?: string; repo?: string; revision?: string; file?: string; training_base?: { id: string } };
  training_base_matches?: boolean;
  created_at: string;
  bytes: number;
  error?: string | null;
}

export interface OfferedAdapter {
  id: string;
  name: AdapterText;
  description: AdapterText;
  kind: string;
  author?: string | null;
  page?: string | null;
  trigger?: string | null;
  slots: string[];
  bytes: number;
  installed: boolean;
  model?: DitFamily | null;
  likes: number;
  downloads: number;
  /** Download providers declared by the active catalogue; optional for older servers. */
  sources?: ('hugging_face' | 'kaggle')[];
}

export interface AdapterDownload {
  asset_id: string;
  downloaded_bytes: number;
  total_bytes: number;
  done: boolean;
  error?: string | null;
}

export const ADAPTER_FAMILIES = ['yue2-cpp', 'acestep-cpp', 'minimaxmusic-cpp'] as const;
export type AdapterFamily = typeof ADAPTER_FAMILIES[number];

export interface AdapterState {
  family?: AdapterFamily;
  hub_families?: Record<string, string>;
  catalogue_sequence?: number;
  slots: AdapterSlot[];
  installed: InstalledAdapter[];
  catalog: OfferedAdapter[];
  /** The width of the DiT the studio renders with now. */
  model?: DitFamily | null;
  engine_checked: boolean;
  download: AdapterDownload | null;
  /** The catalogue entries of the download running now. */
  installing: string[];
}

/** One adapter of a song: its folder and a strength per slot. */
export interface AdapterUse {
  id: string;
  scales: Record<string, number>;
  disabled?: boolean;
}

/** The summed Composition strength past which the model mostly cannot write a score (the service's
 * `SCORE_STRENGTH_LIMIT`): in the studio's own runs one LoRA at 1.2 wrote it and at 1.5 did not, and two at 1.0 each
 * lost the key every time. */
export const SCORE_STRENGTH_LIMIT = 1.2;

/** The summed strength of the LoRA in use on the slots whose role is composition. */
export function scoreStrength(uses: AdapterUse[], slots: AdapterSlot[]): number {
  const composition = new Set(slots.filter(slot => slot.role === 'composition').map(slot => slot.id));
  return uses
    .filter(use => !use.disabled)
    .reduce((sum, use) => sum + Object.entries(use.scales).filter(([slot]) => composition.has(slot)).reduce((total, [, scale]) => total + scale, 0), 0);
}

export function localized(text: AdapterText | undefined, language: Language): string {
  if (!text) return '';
  if (typeof text === 'string') return text;
  return text[language] || text.en || Object.values(text).find(Boolean) || '';
}

function libraryPath(family: AdapterFamily): string {
  return family === 'yue2-cpp' ? '/v1/adapters' : `/v1/adapters/families/${family}`;
}

export async function fetchAdapters(family: AdapterFamily = 'yue2-cpp'): Promise<AdapterState> {
  const response = await fetch(libraryPath(family), { headers: SELF_READ });
  if (!response.ok) throw new Error(`LoRA list: HTTP ${response.status}`);
  const state: AdapterState = await response.json();
  if ((family !== 'yue2-cpp' || state.family !== undefined) && state.family !== family) {
    throw new Error(`LoRA: ${state.family} ≠ ${family}`);
  }
  return state;
}

/** Fetches catalogue entries as one download, the way the model screen fetches its components. */
export async function installCatalogAdapters(ids: string[], family: AdapterFamily = 'yue2-cpp'): Promise<void> {
  const response = await fetch(`${libraryPath(family)}/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `LoRA download: HTTP ${response.status}`);
  }
}

/** A repository of adapters on Hugging Face. */
export interface HubRepo {
  // One repository may contain several incompatible adapter families.
  repo: string;
  author: string;
  likes: number;
  downloads: number;
  updated?: string | null;
  tags: string[];
}

/** One weight file of a repository and the adapter it becomes. */
export interface HubFile {
  slots?: string[];
  path: string;
  bytes: number;
  adapter_id: string;
  installed: boolean;
  /** The decoder companion every render already merges, in some precision. */
  built_in?: boolean;
  model?: DitFamily | null;
  format?: string | null;
  /** Why the engine cannot use the file, when it cannot. */
  problem?: string | null;
}

export interface HubListing {
  repo: string;
  revision: string;
  page: string;
  files: HubFile[];
}

async function hubJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || `Hugging Face: HTTP ${response.status}`);
  return body as T;
}

export const HUB_FAMILIES = {
  'yue2-cpp': 'YuE2',
  'ace-music-v1-flash': 'ACE Music V1 Flash · HOT-Step',
  'acestep-cpp': 'ACE-Step',
  'minimaxmusic-cpp': 'MiniMax Music 3',
} as const;
export type HubFamily = string;

export async function searchHub(query: string, family: HubFamily = 'yue2-cpp'): Promise<HubRepo[]> {
  return (await hubJson<{ repos: HubRepo[] }>(`/v1/adapters/hub?q=${encodeURIComponent(query)}&family=${encodeURIComponent(family)}`)).repos;
}

/** A repository's files; `reference` may be its id or any link into it, a link to one file naming that file. */
export async function hubFiles(reference: string, family: HubFamily = 'yue2-cpp'): Promise<{ listing: HubListing; file: string | null }> {
  return hubJson(`/v1/adapters/hub/files?repo=${encodeURIComponent(reference)}&family=${encodeURIComponent(family)}`);
}

export async function installHubAdapters(repo: string, paths: string[], family: HubFamily = 'yue2-cpp', revision?: string): Promise<void> {
  await hubJson('/v1/adapters/hub/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo, paths, family, revision }),
  });
}

/** Whether typed text is a link or an `owner/name` id rather than words to search for. */
export function looksLikeHubReference(text: string): boolean {
  const value = text.trim();
  return /huggingface\.co\//i.test(value) || /^[\w.-]+\/[\w.-]+$/.test(value);
}

export async function cancelAdapterDownload(): Promise<void> {
  await fetch('/v1/adapters/cancel', { method: 'POST' });
}

export async function importAdapter(name: string, files: File[]): Promise<InstalledAdapter> {
  const form = new FormData();
  form.append('name', name);
  for (const file of files) form.append('files', file, file.name);
  const response = await fetch('/v1/adapters/import', { method: 'POST', body: form });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `LoRA import: HTTP ${response.status}`);
  return body;
}

/** LoRAs from a folder the user picks in a system dialog, linked in without a copy. */
export async function importAdapterFolder(): Promise<{ picked: boolean; imported: Array<{ id: string; name: string; copied: boolean; already?: boolean }> }> {
  const response = await fetch('/v1/adapters/import-folder', { method: 'POST' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `LoRA folder: HTTP ${response.status}`);
  return body;
}

export async function updateAdapter(id: string, patch: { name?: string; trigger?: string; scales?: Record<string, number> }, family: AdapterFamily = 'yue2-cpp'): Promise<void> {
  const response = await fetch(`${libraryPath(family)}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `LoRA update: HTTP ${response.status}`);
  }
}

export async function deleteAdapter(id: string, family: AdapterFamily = 'yue2-cpp'): Promise<void> {
  const response = await fetch(`${libraryPath(family)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 204) throw new Error(`LoRA delete: HTTP ${response.status}`);
}

/** The strengths a newly picked adapter starts at: its own, else full on every slot it touches. */
export function startingScales(adapter: InstalledAdapter, slots: AdapterSlot[]): Record<string, number> {
  const touched = adapter.slots.length ? adapter.slots : slots.map(slot => slot.id);
  const scales: Record<string, number> = {};
  for (const slot of touched) scales[slot] = adapter.scales[slot] ?? 1;
  return scales;
}

/**
 * The adapters a stored request used, read back from the engine's spelling
 * (`name` and `<slot>_scale`), so reusing a song brings its LoRA back.
 */
export function usesFromSettings(settings: Record<string, unknown>): AdapterUse[] {
  const list = settings.adapters;
  if (!Array.isArray(list)) return [];
  const uses = new Map<string, AdapterUse>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id : typeof entry.name === 'string' ? entry.name : '';
    if (!id) continue;
    // A saved prompt carries {id, scales}; a stored song the engine's {name, <slot>_scale}.
    const source =
      entry.scales && typeof entry.scales === 'object'
        ? Object.entries(entry.scales as Record<string, unknown>)
        : Object.entries(entry).flatMap(([key, value]) => (key.endsWith('_scale') ? [[key.slice(0, -'_scale'.length), value] as const] : []));
    const scales = Object.fromEntries(source.filter((entry): entry is [string, number] =>
      typeof entry[1] === 'number' && Number.isFinite(entry[1])));
    uses.set(id, { id, scales: { ...uses.get(id)?.scales, ...scales } });
  }
  return [...uses.values()];
}

export const megabytes = formatSize;

/** Installed adapters and slots, kept current while the library changes. */
export type AdapterLibrary = { installed: InstalledAdapter[]; slots: AdapterSlot[]; model: DitFamily | null };

const adaptersKey = ['adapters'] as const;
/** Until the list is read: one value, so a screen's effects do not re-run on every render. */
const NO_ADAPTERS: AdapterLibrary = { installed: [], slots: [], model: null };

if (typeof window !== 'undefined') {
  for (const event of ['yue:adapters-changed', 'yue:models-changed']) {
    window.addEventListener(event, () => void queryClient.invalidateQueries({ queryKey: adaptersKey }));
  }
}

/** The installed adapters and the engine's slots, read once for every screen that shows them. */

export function useAdapterLibrary(enabled = true): AdapterLibrary {
  return useQuery({
    queryKey: adaptersKey,
    queryFn: () => fetchAdapters(),
    enabled,
    select: (state) => ({ installed: state.installed, slots: state.slots, model: state.model ?? null }),
  }).data ?? NO_ADAPTERS;
}
