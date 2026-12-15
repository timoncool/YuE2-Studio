// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isBrowseString, isCreateBrowserTab, persistentFiltersEnabled, readBrowsePreference, setPersistentFiltersEnabled, startupBrowserView, useBrowsePreference, writeBrowsePreference } from './libraryBrowsePreferences';

const read = (key: string) => readBrowsePreference(key, '', isBrowseString);
const isFilters = (value: unknown): value is string[] => Array.isArray(value) && value.every(isBrowseString);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function overrideStorage(name: 'localStorage' | 'sessionStorage', overrides: Partial<Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>>) {
  const original = window[name];
  return vi.spyOn(window, name, 'get').mockReturnValue(new Proxy(original, {
    get(target, key) {
      if (key === 'getItem' || key === 'setItem' || key === 'removeItem') return overrides[key] ?? target[key].bind(target);
      return Reflect.get(target, key, target);
    },
  }));
}

describe('persistent library browsing', () => {
  it('defaults to session-only browsing and Create on restart', () => {
    expect(persistentFiltersEnabled()).toBe(false);
    writeBrowsePreference('startup', 'library');
    writeBrowsePreference('library.tab', 'albums');
    expect(read('library.tab')).toBe('albums');
    expect(startupBrowserView()).toBe('create');
    sessionStorage.clear();
    expect(read('library.tab')).toBe('');
  });

  it('promotes current choices when enabled and restores them after restart', () => {
    writeBrowsePreference('library.tab', 'albums');
    writeBrowsePreference('startup', 'library');
    writeBrowsePreference('search.create', 'guitar');
    setPersistentFiltersEnabled(true);
    sessionStorage.clear();
    expect(startupBrowserView()).toBe('library');
    expect(read('library.tab')).toBe('albums');
    expect(read('search.create')).toBe('guitar');
  });

  it('keeps library and Create searches and collection selections independent', () => {
    setPersistentFiltersEnabled(true);
    writeBrowsePreference('search.library', 'jazz');
    writeBrowsePreference('search.create', 'rock');
    writeBrowsePreference('create.tab', 'playlists');
    writeBrowsePreference('create.collection', 'playlist-123');
    sessionStorage.clear();
    expect(read('search.library')).toBe('jazz');
    expect(read('search.create')).toBe('rock');
    expect(read('create.collection')).toBe('playlist-123');
    expect(readBrowsePreference('create.tab', 'songs', isCreateBrowserTab)).toBe('playlists');
  });

  it('turning persistence off retains the current session but clears restart state', () => {
    setPersistentFiltersEnabled(true);
    writeBrowsePreference('library.tab', 'albums');
    sessionStorage.clear();
    setPersistentFiltersEnabled(false);
    expect(read('library.tab')).toBe('albums');
    sessionStorage.clear();
    expect(read('library.tab')).toBe('');
    expect(startupBrowserView()).toBe('create');
  });

  it('rejects malformed or unsupported saved tabs', () => {
    setPersistentFiltersEnabled(true);
    localStorage.setItem('studio.browse.create.tab', '{broken');
    expect(readBrowsePreference('create.tab', 'songs', isCreateBrowserTab)).toBe('songs');
    writeBrowsePreference('create.tab', 'unknown');
    expect(readBrowsePreference('create.tab', 'songs', isCreateBrowserTab)).toBe('songs');
  });

  it('notifies the mounted hook of functional updates under SecurityError and quota, then releases the fallback', () => {
    const rawKey = 'studio.browse.filters.quota';
    sessionStorage.setItem(rawKey, '["old"]');
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    const session = window.sessionStorage;
    const quota = overrideStorage('sessionStorage', {
      setItem(key, value) {
        if (key === rawKey) throw new DOMException('Full', 'QuotaExceededError');
        session.setItem(key, value);
      },
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    function Filters() {
      const [filters, setFilters] = useBrowsePreference<string[]>('filters.quota', [], isFilters);
      return createElement('button', { onClick: () => setFilters(previous => [...previous, 'new']) }, filters.join(','));
    }
    try {
      act(() => root.render(createElement(Filters)));
      act(() => {
        host.querySelector('button')!.click();
        host.querySelector('button')!.click();
      });
      expect(host.textContent).toBe('old,new,new');
      expect(session.getItem(rawKey)).toBe('["old"]');
      quota.mockRestore();
      act(() => host.querySelector('button')!.click());
      expect(session.getItem(rawKey)).toBe('["old","new","new","new"]');
      session.setItem(rawKey, '["ordinary storage"]');
      expect(readBrowsePreference('filters.quota', [], isFilters)).toEqual(['ordinary storage']);
    } finally {
      act(() => root.unmount());
    }
  });

  it('writes to opted-in local storage even when session storage is inaccessible', () => {
    setPersistentFiltersEnabled(true);
    const blocked = vi.spyOn(window, 'sessionStorage', 'get')
      .mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    writeBrowsePreference('search.local-only', 'guitar');
    expect(read('search.local-only')).toBe('guitar');
    expect(localStorage.getItem('studio.browse.search.local-only')).toBe('"guitar"');
    blocked.mockRestore();
  });

  it('demotes readable keys independently and promotes actual reset values instead of stale filters', () => {
    const filter = 'studio.browse.filters.reset';
    const search = 'studio.browse.search.reset';
    const local = window.localStorage;
    const session = window.sessionStorage;
    const unrelated = 'other.product.preference';
    local.setItem(unrelated, 'keep local');
    session.setItem(unrelated, 'keep session');
    setPersistentFiltersEnabled(true);
    writeBrowsePreference('filters.reset', ['liked']);
    writeBrowsePreference('search.reset', 'piano');
    const blocked = overrideStorage('localStorage', {
      getItem(key) {
        if (key === filter) throw new DOMException('Blocked', 'SecurityError');
        return local.getItem(key);
      },
    });
    overrideStorage('sessionStorage', {
      setItem(key, value) {
        if (key === filter) throw new DOMException('Full', 'QuotaExceededError');
        session.setItem(key, value);
      },
    });
    setPersistentFiltersEnabled(false);
    expect(read('search.reset')).toBe('piano');
    expect(local.getItem(search)).toBeNull();
    expect(local.getItem(filter)).toBe('["liked"]');

    writeBrowsePreference('filters.reset', ['alternate']);
    expect(readBrowsePreference('filters.reset', ['default'], isFilters)).toEqual(['alternate']);
    // The two values written by SongList.clearFilters, in its actual order.
    writeBrowsePreference('filters.reset', []);
    writeBrowsePreference('search.reset', '');
    expect(readBrowsePreference('filters.reset', ['default'], isFilters)).toEqual([]);
    expect(readBrowsePreference('search.reset', 'default', isBrowseString)).toBe('');
    expect(session.getItem(filter)).toBe('["liked"]');

    blocked.mockRestore();
    setPersistentFiltersEnabled(true);
    expect(local.getItem(filter)).toBe('[]');
    expect(local.getItem(search)).toBe('""');
    expect(readBrowsePreference('filters.reset', ['default'], isFilters)).toEqual([]);
    expect(local.getItem(unrelated)).toBe('keep local');
    expect(session.getItem(unrelated)).toBe('keep session');
    local.setItem(filter, '["ordinary storage"]');
    expect(readBrowsePreference('filters.reset', [], isFilters)).toEqual(['ordinary storage']);
  });
});
