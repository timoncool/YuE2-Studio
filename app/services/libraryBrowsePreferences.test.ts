// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { isBrowseString, isCreateBrowserTab, persistentFiltersEnabled, readBrowsePreference, setPersistentFiltersEnabled, startupBrowserView, writeBrowsePreference } from './libraryBrowsePreferences';

const read = (key: string) => readBrowsePreference(key, '', isBrowseString);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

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
});
