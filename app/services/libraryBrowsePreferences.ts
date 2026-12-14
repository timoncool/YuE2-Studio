import { useSyncExternalStore } from 'react';
import type { Language } from '../i18n/translations';

export const PERSISTENT_FILTER_KEY = 'studio.persistentFilters';
const PREFIX = 'studio.browse.';
const EVENT = 'yue:browse-preferences';

function notify() { window.dispatchEvent(new Event(EVENT)); }
function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

export function persistentFiltersEnabled(): boolean {
  try { return window.localStorage.getItem(PERSISTENT_FILTER_KEY) === '1'; } catch { return false; }
}

export function setPersistentFiltersEnabled(enabled: boolean) {
  try {
    const local = window.localStorage;
    const session = window.sessionStorage;
    local.setItem(PERSISTENT_FILTER_KEY, enabled ? '1' : '0');
    if (enabled) {
      // Promote this session's choices, not stale settings from an older session.
      for (const key of Object.keys(session)) {
        if (key.startsWith(PREFIX)) {
          const value = session.getItem(key);
          if (value !== null) local.setItem(key, value);
        }
      }
    } else {
      for (const key of Object.keys(local)) {
        if (key.startsWith(PREFIX)) {
          const value = local.getItem(key);
          if (value !== null) session.setItem(key, value);
          local.removeItem(key);
        }
      }
    }
  } catch { /* A restricted WebView can still run without persistence. */ }
  notify();
}

export function usePersistentFilters(): boolean {
  return useSyncExternalStore(subscribe, persistentFiltersEnabled, () => false);
}

function readRaw(key: string): string | null {
  try {
    const stored = (persistentFiltersEnabled() ? window.localStorage : window.sessionStorage).getItem(PREFIX + key);
    if (stored === null && key === 'library.tab') {
      const legacy = window.sessionStorage.getItem('studio.library.tab');
      if (legacy) return JSON.stringify(legacy);
    }
    return stored;
  } catch { return null; }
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
    window.sessionStorage.setItem(PREFIX + key, raw);
    if (persistentFiltersEnabled()) window.localStorage.setItem(PREFIX + key, raw);
  } catch { /* Optional browsing preference. */ }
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

export const persistentLibraryStrings: Record<Language, { label: string; hint: string; reset: string }> = {
  en: { label: 'Persistent filter', hint: 'Remember song filters, searches, library tabs and the Create browser across restarts. Reopen the last Create or Library page.', reset: 'Clear filters and search' },
  de: { label: 'Dauerhafte Filter', hint: 'Songfilter, Suche, Bibliotheksregister und die Erstellen-Ansicht über Neustarts hinweg behalten.', reset: 'Filter und Suche zurücksetzen' },
  ru: { label: 'Сохранять фильтры', hint: 'Сохранять фильтры, поиск, вкладки библиотеки и вид создания между запусками.', reset: 'Сбросить фильтры и поиск' },
  zh: { label: '持久筛选', hint: '重启后保留歌曲筛选、搜索、曲库标签和创作浏览视图。', reset: '清除筛选和搜索' },
  ja: { label: 'フィルターを保持', hint: '再起動後も曲のフィルター、検索、ライブラリタブ、作成画面の表示を保持します。', reset: 'フィルターと検索を解除' },
  ko: { label: '필터 유지', hint: '재시작 후에도 곡 필터, 검색, 라이브러리 탭 및 생성 화면을 유지합니다.', reset: '필터 및 검색 지우기' },
  pt: { label: 'Filtro persistente', hint: 'Manter filtros, pesquisas, separadores da biblioteca e a vista de criação após reiniciar.', reset: 'Limpar filtros e pesquisa' },
  hu: { label: 'Tartós szűrő', hint: 'A dalszűrők, keresések, könyvtárlapok és a létrehozási nézet megőrzése újraindítás után.', reset: 'Szűrők és keresés törlése' },
};
