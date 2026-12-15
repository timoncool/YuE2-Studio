import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ArtistReferencePanel } from './ArtistReferencePanel';

const library = vi.hoisted(() => ({ loaded: false, error: null as Error | null, songs: [] }));
vi.mock('./LibrarySongPicker', () => ({ useFinishedSongs: () => library }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

it('lets the user remove a stale reference only after a successful library lookup', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const key = 'studio.experimentalYueArtists.v1';
  const profiles = ['gone', 'another'].map(id => ({ id, name: id, song_id: id, start_seconds: 0, length_seconds: 10 }));
  localStorage.setItem(key, JSON.stringify(profiles));
  const host = document.createElement('div');
  const root = createRoot(host);
  const change = vi.fn();
  const render = () => act(() => root.render(<ArtistReferencePanel value={null} onChange={change} controlClassName="" />));
  const remove = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'delete · gone');
  try {
    render();
    expect(remove()).toBeUndefined();
    library.loaded = true;
    library.error = new Error('offline');
    render();
    expect(remove()).toBeUndefined();
    library.error = null;
    render();
    act(() => remove()!.click());
    expect(remove()).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(profiles.slice(1));
    expect(change).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(key);
    library.loaded = false;
    library.error = null;
  }
});
