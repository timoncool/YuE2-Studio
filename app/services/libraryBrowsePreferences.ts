import { useSyncExternalStore } from 'react';
import type { Language } from '../i18n/translations';

export const PERSISTENT_FILTER_KEY = 'studio.persistentFilters';
const PREFIX = 'studio.browse.';
const EVENT = 'yue:browse-preferences';
type BrowseStorage = 'localStorage' | 'sessionStorage';

// A failed write must win over older storage data. Null masks a deleted key.
const pending = new Map<string, string | null>();
let pendingMode: boolean | undefined;

function notify() { window.dispatchEvent(new Event(EVENT)); }
function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

function stored(storage: BrowseStorage, key: string): string | null | undefined {
  try { return window[storage].getItem(key); } catch { return undefined; }
}

function store(storage: BrowseStorage, key: string, value: string | null): boolean {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
    return true;
  } catch { return false; }
}

function browseKeys(storage: BrowseStorage): string[] {
  try { return Object.keys(window[storage]).filter(key => key.startsWith(PREFIX)); } catch { return []; }
}

export function persistentFiltersEnabled(): boolean {
  return pendingMode ?? (stored('localStorage', PERSISTENT_FILTER_KEY) === '1');
}

export function setPersistentFiltersEnabled(enabled: boolean) {
  const wasEnabled = persistentFiltersEnabled();
  const target = enabled ? 'localStorage' : 'sessionStorage';
  const modeSaved = store('localStorage', PERSISTENT_FILTER_KEY, enabled ? '1' : '0');
  pendingMode = modeSaved && stored('localStorage', PERSISTENT_FILTER_KEY) !== undefined ? undefined : enabled;
  if (enabled !== wasEnabled) {
    // Promote (or demote) the active view, not stale data from the destination.
    const source = enabled ? 'sessionStorage' : 'localStorage';
    const keys = new Set([...browseKeys(source), ...browseKeys(target), ...pending.keys()]);
    for (const key of keys) {
      const before = stored(source, key);
      const current = pending.has(key) ? pending.get(key) : before;
      if (current === undefined) continue;
      if (store(target, key, current)) pending.delete(key);
      else pending.set(key, current);
      // An unreadable source is not proof that its previous value may be deleted.
      if (!enabled && before != null) store(source, key, null);
    }
  } else {
    // An explicit retry can flush values still held in memory.
    for (const [key, value] of pending) {
      if (store(target, key, value)) pending.delete(key);
    }
  }
  notify();
}

export function usePersistentFilters(): boolean {
  return useSyncExternalStore(subscribe, persistentFiltersEnabled, () => false);
}

function readRaw(key: string): string | null {
  const name = PREFIX + key;
  if (pending.has(name)) return pending.get(name) ?? null;
  const persisted = persistentFiltersEnabled() ? stored('localStorage', name) : undefined;
  const raw = persisted === undefined ? stored('sessionStorage', name) : persisted;
  if (raw == null && key === 'library.tab') {
    const legacy = stored('sessionStorage', 'studio.library.tab');
    if (legacy) return JSON.stringify(legacy);
  }
  return raw ?? null;
}

export function readBrowsePreference<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  try {
    const raw = readRaw(key);
    const value: unknown = raw === null ? fallback : JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch { return fallback; }
}

export function writeBrowsePreference<T>(key: string, value: T) {
  try {
    const raw = JSON.stringify(value);
    if (raw !== undefined) {
      const name = PREFIX + key;
      const sessionSaved = store('sessionStorage', name, raw);
      const saved = persistentFiltersEnabled() ? store('localStorage', name, raw) : sessionSaved;
      if (saved) pending.delete(name);
      else pending.set(name, raw);
    }
  } catch { /* A non-serializable value cannot be saved. */ }
  notify();
}

export function useBrowsePreference<T>(key: string, fallback: T, valid: (value: unknown) => value is T): [T, (value: T | ((previous: T) => T)) => void] {
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  let value = fallback;
  try {
    const parsed: unknown = raw === null ? fallback : JSON.parse(raw);
    if (valid(parsed)) value = parsed;
  } catch { /* Invalid saved values fall back safely. */ }
  return [value, next => {
    const previous = readBrowsePreference(key, fallback, valid);
    writeBrowsePreference(key, typeof next === 'function' ? (next as (previous: T) => T)(previous) : next);
  }];
}

export const isBrowseString = (value: unknown): value is string => typeof value === 'string';
export type CreateBrowserTab = 'songs' | 'albums' | 'playlists';
export const isCreateBrowserTab = (value: unknown): value is CreateBrowserTab =>
  value === 'songs' || value === 'albums' || value === 'playlists';
export type StartupBrowserView = 'create' | 'library';
export const isStartupBrowserView = (value: unknown): value is StartupBrowserView =>
  value === 'create' || value === 'library';
export function startupBrowserView(): StartupBrowserView {
  return persistentFiltersEnabled() ? readBrowsePreference('startup', 'create', isStartupBrowserView) : 'create';
}

export const persistentLibraryStrings: Record<Language | 'sl', { label: string; hint: string; reset: string }> = {
  en: { label: 'Persistent filter', hint: 'Remember song filters, searches, library tabs and the Create browser across restarts. Reopen the last Create or Library page.', reset: 'Clear filters and search' },
  de: { label: 'Dauerhafte Filter', hint: 'Songfilter, Suche, Bibliotheksregister und die Erstellen-Ansicht über Neustarts hinweg behalten.', reset: 'Filter und Suche zurücksetzen' },
  sl: { label: 'Trajni filtri', hint: 'Filtre pesmi, iskanje, zavihke knjižnice in pogled Ustvari ohrani med ponovnimi zagoni. Ob zagonu znova odpre zadnjo obiskano stran (Ustvari ali Knjižnica).', reset: 'Ponastavi filtre in iskanje' },
  ru: { label: 'Сохранять фильтры', hint: 'Сохранять фильтры, поиск, вкладки библиотеки и вид создания между запусками.', reset: 'Сбросить фильтры и поиск' },
  zh: { label: '持久筛选', hint: '重启后保留歌曲筛选、搜索、曲库标签和创作浏览视图。', reset: '清除筛选和搜索' },
  ja: { label: 'フィルターを保持', hint: '再起動後も曲のフィルター、検索、ライブラリタブ、作成画面の表示を保持します。', reset: 'フィルターと検索を解除' },
  ko: { label: '필터 유지', hint: '재시작 후에도 곡 필터, 검색, 라이브러리 탭 및 생성 화면을 유지합니다.', reset: '필터 및 검색 지우기' },
  pt: { label: 'Filtro persistente', hint: 'Manter filtros, pesquisas, separadores da biblioteca e a vista de criação após reiniciar.', reset: 'Limpar filtros e pesquisa' },
  hu: { label: 'Tartós szűrő', hint: 'A dalszűrők, keresések, könyvtárlapok és a létrehozási nézet megőrzése újraindítás után.', reset: 'Szűrők és keresés törlése' },
};
