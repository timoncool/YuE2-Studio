import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { soundSourceStrings } from '../i18n/soundSource';
import { apiUrl } from '../services/apiBase';
import type { Song } from '../types';
import { SoundSource } from './kit/SoundSource';
import { LibraryView } from './LibraryView';

let language: 'en' | 'ru';
vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language, songCount: (n: number) => String(n), t: (key: string) => key }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...(await original<typeof import('../services/studioQueries')>()),
  useLibrarySongs: () => ({ data: [], isSuccess: true }),
  useLibraryTrashedSongs: () => ({}),
}));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));
vi.mock('./LegacyLibraryPreview', () => ({ LegacyLibraryPreview: () => null }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null, AlbumCover: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const tabKey = 'studio.library.tab';
const songs: Song[] = [
  { id: 'take', title: 'Microphone take', fromPerson: true, recorded: true, createdAt: new Date(2026, 0, 2) },
  { id: 'file', title: 'Added audio', fromPerson: true, createdAt: new Date(2026, 0, 3) },
  { id: 'generated', title: 'Generated song', createdAt: new Date(2026, 0, 4) },
].map(song => ({ ...song, audioUrl: '/music.wav', style: '', lyrics: '', coverUrl: '', duration: '0:10', tags: [] }));
const noAction = () => undefined;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  language = 'en';
  sessionStorage.removeItem(tabKey);
  sessionStorage.removeItem('studio.browse.library.tab');
  localStorage.removeItem(tabKey);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sessionStorage.removeItem(tabKey);
  sessionStorage.removeItem('studio.browse.library.tab');
  localStorage.removeItem(tabKey);
  vi.unstubAllGlobals();
});

async function renderLibrary(tracks: Song[]) {
  await act(async () => root.render(
    <AuthProvider>
      <LibraryView allSongs={tracks} likedSongs={[]} playlists={[]} onReorderAlbums={async () => undefined}
        onCreateAlbum={noAction} onCreatePlaylist={noAction} onPlaySong={noAction} onPlayPlaylist={noAction}
        currentSong={null} isPlaying={false} onSelectPlaylist={noAction} onError={noAction} onToast={noAction}
        likedSongIds={new Set()} onToggleLike={noAction} onAddToPlaylist={noAction} onDeleteMany={noAction}
        onMidiMany={noAction} selectedSong={null} onSelect={noAction} onShowDetails={noAction} detailsSongId={null} />
    </AuthProvider>,
  ));
}

function tab(label: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')]
    .find(item => item.textContent?.startsWith(label));
  if (!button) throw new Error(`Missing library tab: ${label}`);
  return button;
}

it('lists both kinds of recordings, newest first, and counts only those songs', async () => {
  await renderLibrary(songs);
  const recordings = tab(soundSourceStrings.en.recordingsTab);
  act(() => recordings.click());
  expect(recordings.getAttribute('aria-selected')).toBe('true');
  expect(recordings.querySelector('span')?.textContent).toBe('2');
  const rows = [...host.querySelectorAll('[data-mcp-context^="song "]')];
  expect(rows.map(row => row.getAttribute('data-mcp-context'))).toEqual([
    'song file: Added audio',
    'song take: Microphone take',
  ]);
});

it('shows a localized empty state when there are no recordings', async () => {
  language = 'ru';
  await renderLibrary(songs.filter(song => !song.fromPerson));
  act(() => tab(soundSourceStrings.ru.recordingsTab).click());
  expect(host.textContent).toContain('Здесь появятся записи с микрофона и добавленные вами аудиофайлы.');
});

it('reopens the Recordings tab when it was the last one open', async () => {
  sessionStorage.setItem(tabKey, 'recordings');
  await renderLibrary(songs);
  expect(tab(soundSourceStrings.en.recordingsTab).getAttribute('aria-selected')).toBe('true');
});

it('opens All songs in a fresh session even when local storage kept Recordings', async () => {
  localStorage.setItem(tabKey, 'recordings');
  await renderLibrary(songs);
  expect(tab('allSongs').getAttribute('aria-selected')).toBe('true');
});

it('shows the microphone recorder below the import drop zone', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    expect(url).toBe(apiUrl('/v1/mic'));
    return Response.json({ devices: ['Test microphone'], recording: false, seconds: null, level: 0, full: false });
  }));
  await renderLibrary(songs);
  await act(async () => tab('importAudioTab').click());
  const chooseFiles = [...host.querySelectorAll('button')].find(button => button.textContent === 'chooseFiles');
  const label = [...host.querySelectorAll('span')].find(item => item.textContent === soundSourceStrings.en.recordFromMic);
  if (!chooseFiles || !label) throw new Error('Missing the import drop zone or microphone recorder');
  expect(chooseFiles.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect([...host.querySelectorAll('button')].find(button => button.textContent === soundSourceStrings.en.record)?.disabled).toBe(false);
});

it('announces a file saved through SoundSource to the library cache', async () => {
  const fetchImport = vi.fn(async () => Response.json({ id: 's1', title: 'a' }));
  vi.stubGlobal('fetch', fetchImport);
  const changed = vi.fn();
  const onChange = vi.fn();
  window.addEventListener('yue:library-changed', changed);
  try {
    await act(async () => root.render(
      <SoundSource place="test-file" label="Audio file" sources={['file']} value={null} onChange={onChange} />,
    ));
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = new DataTransfer();
    files.items.add(new File(['sample'], 'a.wav', { type: 'audio/wav' }));
    await act(async () => {
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(fetchImport).toHaveBeenCalledWith(apiUrl('/v1/library/import'), { method: 'POST', body: expect.any(FormData) });
    expect(onChange).toHaveBeenCalledWith({ songId: 's1', title: 'a', origin: 'file' });
    expect(changed).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('yue:library-changed', changed);
  }
});
