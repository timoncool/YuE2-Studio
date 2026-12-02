import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { LANGUAGE_NAMES } from '../i18n/translations';
import type { Song } from '../types';
import { SongList } from './SongList';

vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each(Object.keys(LANGUAGE_NAMES))('keeps Q8 unchanged and uses localized own labels in %s', language => {
  const previousLanguage = localStorage.getItem('language');
  const previousDocumentLanguage = document.documentElement.lang;
  const previousTitle = document.title;
  localStorage.setItem('language', language);
  const host = document.createElement('div');
  const root = createRoot(host);
  const ownSong: Song = {
    id: 'own-song',
    title: 'Custom song',
    lyrics: '',
    style: '',
    coverUrl: '',
    tags: [],
    duration: '1:00',
    createdAt: new Date(0),
    ditModel: 'local',
    lmModel: 'own',
  };
  const q8Song: Song = { ...ownSong, id: 'q8-song', title: 'Quantized song', lmModel: 'quality-q8' };
  const noop = () => undefined;

  try {
    act(() => root.render(
      <I18nProvider>
        <SongList songs={[ownSong, q8Song]} currentSong={null} selectedSong={null} likedSongIds={new Set()}
          isPlaying={false} onPlay={noop} onSelect={noop} onToggleLike={noop} onAddToPlaylist={noop} />
      </I18nProvider>,
    ));

    expect(host.querySelector('span[title*="LM: quality-q8"]')?.textContent).toBe('Q8');
    const ownBadge = host.querySelector('span[title*="LM: own"]');
    if (language === 'ru') expect(ownBadge?.textContent).toBe('Своя');
    if (language === 'en') expect(ownBadge?.textContent).toBe('Own');
  } finally {
    act(() => root.unmount());
    if (previousLanguage === null) localStorage.removeItem('language');
    else localStorage.setItem('language', previousLanguage);
    document.documentElement.lang = previousDocumentLanguage;
    document.title = previousTitle;
  }
});
