import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Player } from './Player';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { loadLibraryTrack } from '../services/playerTempo';
import type { NativeLibrarySong, Song } from '../types';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
const viewport = vi.hoisted(() => ({ isMobile: false }));
vi.mock('../context/ResponsiveContext', () => ({ useResponsive: () => viewport }));
vi.mock('../services/studioQueries', () => ({ useKaraokeStatus: () => ({ data: { enabled: true } }) }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));
vi.mock('./player/PlayerExtraButtons', () => ({ PlayerExtraButtons: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const song = {
  id: 'karaoke',
  title: 'Karaoke track',
  audioUrl: 'https://studio.example/karaoke.wav',
  lrcContent: [
    '[00:01.00]First line',
    '[00:03.00]<00:03.10>Timed <00:04.25>words',
    '[00:06.50]Third line',
  ].join('\n'),
} as Song;

let host: HTMLDivElement;
let root: Root;
let audio: HTMLAudioElement;
let currentSrc: string;
let seekableLength: number;
const seek = vi.fn();
const togglePlay = vi.fn();
const rate = vi.fn();
const noAction = () => undefined;

function lyricsTrigger() {
  const button = host.querySelector<HTMLButtonElement>('button[aria-label*="lyricsSection"]');
  if (!button) throw new Error('No lyrics trigger');
  return button;
}

function lyricButton(name: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="lyricsSection"] button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent) === name);
  if (!button) throw new Error(`No lyric button named "${name}"`);
  return button;
}

function renderPlayer(displayedSong = song, currentTime = 3.5) {
  act(() => root.render(
    <Player currentSong={displayedSong} isPlaying onTogglePlay={togglePlay}
      currentTime={currentTime} duration={currentTime ? 10 : 0} onSeek={seek} onNext={noAction} onPrevious={noAction}
      volume={1} onVolumeChange={noAction} playbackRate={1} onPlaybackRateChange={noAction}
      audioRef={{ current: audio }} isShuffle={false} onToggleShuffle={noAction}
      repeatMode="none" onToggleRepeat={noAction} isLiked={Boolean(displayedSong.liked)} rating={displayedSong.rating}
      onToggleLike={noAction} onUnlike={noAction} onRate={rate} />,
  ));
}

beforeEach(() => {
  viewport.isMobile = false;
  seek.mockClear();
  togglePlay.mockClear();
  rate.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  audio = new Audio(song.audioUrl);
  currentSrc = audio.src;
  seekableLength = 1;
  vi.spyOn(audio, 'currentSrc', 'get').mockImplementation(() => currentSrc);
  vi.spyOn(audio, 'duration', 'get').mockReturnValue(10);
  vi.spyOn(audio, 'readyState', 'get').mockReturnValue(1);
  vi.spyOn(audio, 'seekable', 'get').mockImplementation(() => ({ length: seekableLength, start: () => 0, end: () => 10 }));
  renderPlayer();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it('keeps the open rating menu for a rating update but closes it when switching liked songs', () => {
  const likedSong = { ...song, liked: true, rating: 3 };
  renderPlayer(likedSong);
  const heart = host.querySelector<HTMLButtonElement>('button[aria-label^="like"]')!;
  act(() => heart.click());
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  renderPlayer({ ...likedSong, rating: 4 });
  expect(heart.isConnected).toBe(true);
  expect(heart.getAttribute('aria-expanded')).toBe('true');

  renderPlayer({ ...likedSong, id: 'another-liked-song', rating: 4 });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(host.querySelector('button[aria-label^="like"]')?.getAttribute('aria-expanded')).toBe('false');
  expect(rate).not.toHaveBeenCalled();
  expect(togglePlay).not.toHaveBeenCalled();
});

it.each([
  { isMobile: false, fullscreen: false },
  { isMobile: false, fullscreen: true },
  { isMobile: true, fullscreen: false },
  { isMobile: true, fullscreen: true },
])('hides reactions during generation (mobile=$isMobile, fullscreen=$fullscreen)', ({ isMobile, fullscreen }) => {
  viewport.isMobile = isMobile;
  const saved = { ...song, liked: true, audioUrl: undefined };
  renderPlayer(saved, 0);
  if (fullscreen) {
    const expand = host.querySelector<HTMLElement>(isMobile ? 'h4' : 'button[aria-label="expandPlayer"]');
    act(() => expand!.click());
  }
  const heart = () => host.querySelector<HTMLButtonElement>('button[aria-label^="like"]');
  act(() => heart()!.click());
  expect(document.querySelector('[role="menu"]')).not.toBeNull();

  renderPlayer({ ...song, isGenerating: true, streaming: true, liked: true });
  expect(heart()).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();

  renderPlayer({ ...saved, id: 'ready', liked: false }, 0);
  expect(heart()).not.toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(rate).not.toHaveBeenCalled();
});

it('seeks to the start of the third line without toggling playback', () => {
  act(() => lyricsTrigger().click());
  const thirdLine = lyricButton('Third line');
  thirdLine.focus();
  expect(document.activeElement).toBe(thirdLine);

  act(() => thirdLine.click());

  expect(seek).toHaveBeenCalledExactlyOnceWith(6.5);
  expect(togglePlay).not.toHaveBeenCalled();
});

it('seeks to the clicked word within an enhanced LRC line', () => {
  act(() => lyricsTrigger().click());
  act(() => lyricButton('words').click());

  expect(seek).toHaveBeenCalledExactlyOnceWith(4.25);
});

it('does not seek when the current line is clicked', () => {
  act(() => lyricsTrigger().click());
  const currentLine = lyricButton('Timed words');
  expect(currentLine.getAttribute('aria-current')).toBe('true');

  act(() => currentLine.click());

  expect(seek).not.toHaveBeenCalled();
});

it('only seeks when the displayed track is loaded and seekable', () => {
  audio.removeAttribute('src');
  currentSrc = '';
  renderPlayer(song, 0);
  act(() => lyricsTrigger().click());

  for (const name of ['Third line', 'words']) {
    const button = lyricButton(name);
    act(() => button.click());
    expect(seek).not.toHaveBeenCalled();
    expect(button.getAttribute('aria-disabled')).toBe('true');
  }

  audio.src = song.audioUrl!;
  currentSrc = 'https://studio.example/another-track.wav';
  act(() => audio.dispatchEvent(new Event('loadedmetadata')));
  act(() => lyricButton('Third line').click());
  expect(seek).not.toHaveBeenCalled();

  currentSrc = audio.src;
  seekableLength = 0;
  act(() => audio.dispatchEvent(new Event('loadedmetadata')));
  act(() => lyricButton('words').click());
  expect(seek).not.toHaveBeenCalled();

  seekableLength = 1;
  act(() => audio.dispatchEvent(new Event('progress')));
  expect(lyricButton('words').hasAttribute('aria-disabled')).toBe(false);
  act(() => lyricButton('words').click());
  expect(seek).toHaveBeenCalledExactlyOnceWith(4.25);
});

it('keeps lyric seeks enabled after the playing library track is renamed without reloading', () => {
  const mediaUrl = 'https://studio.example/v1/library/media/karaoke';
  const originalSong = { ...song, audioUrl: `${mediaUrl}?v=1` };
  loadLibraryTrack(audio, null, originalSong);
  currentSrc = audio.src;
  renderPlayer(originalSong);
  act(() => lyricsTrigger().click());
  expect(lyricButton('Third line').hasAttribute('aria-disabled')).toBe(false);

  renderPlayer({ ...song, title: 'Renamed track', audioUrl: `${mediaUrl}?v=2` });

  expect(lyricButton('Third line').hasAttribute('aria-disabled')).toBe(false);
  expect(lyricButton('words').hasAttribute('aria-disabled')).toBe(false);
  act(() => lyricButton('Third line').click());
  act(() => lyricButton('words').click());
  expect(seek.mock.calls).toEqual([[6.5], [4.25]]);

  renderPlayer({ ...song, id: 'another-track', audioUrl: 'https://studio.example/v1/library/media/another-track?v=2' });

  expect(lyricButton('Third line').getAttribute('aria-disabled')).toBe('true');
  act(() => lyricButton('Third line').click());
  expect(seek).toHaveBeenCalledTimes(2);
});

it('reloads a version switched within the same second and enables lyric seeks only after it loads', () => {
  const record = {
    id: song.id, title: song.title, lyrics: '', caption: '', engine_id: 'local', audio_path: 'original.wav',
    created_at: '2026-01-01T12:00:00Z', updated_at: '2026-01-01T12:00:00Z', metadata: { lrc: song.lrcContent },
  };
  const renamedRecord = { ...record, title: 'Renamed track', updated_at: '2026-01-01T12:00:01Z' };
  const mapTrack = (record: NativeLibrarySong) => {
    const track = mapNativeLibrarySong(record);
    return { ...track, audioUrl: track.audioUrl! };
  };
  const originalSong = mapTrack(record);
  const renamedSong = mapTrack(renamedRecord);
  const toVersion = (activeVersion: string) => mapTrack({
    ...renamedRecord, audio_path: `${activeVersion}.wav`, metadata: { ...record.metadata, active_version: activeVersion },
  });
  const firstVersion = toVersion('first');
  const secondVersion = toVersion('second');
  const load = vi.spyOn(audio, 'load').mockImplementation(() => undefined);

  currentSrc = '';
  act(() => { expect(loadLibraryTrack(audio, null, originalSong)).toBe(true); });
  renderPlayer(originalSong);
  currentSrc = audio.src;
  act(() => audio.dispatchEvent(new Event('loadedmetadata')));
  act(() => lyricsTrigger().click());

  expect(loadLibraryTrack(audio, originalSong.id, renamedSong, originalSong.activeVersion)).toBe(false);
  renderPlayer(renamedSong);
  expect(load).toHaveBeenCalledOnce();
  expect(audio.src).toBe(currentSrc);
  expect(lyricButton('Third line').hasAttribute('aria-disabled')).toBe(false);

  renderPlayer(firstVersion);
  expect(lyricButton('Third line').getAttribute('aria-disabled')).toBe('true');
  act(() => { expect(loadLibraryTrack(audio, renamedSong.id, firstVersion, renamedSong.activeVersion)).toBe(true); });
  expect(load).toHaveBeenCalledTimes(2);
  currentSrc = audio.src;
  act(() => audio.dispatchEvent(new Event('loadedmetadata')));
  expect(lyricButton('Third line').hasAttribute('aria-disabled')).toBe(false);

  renderPlayer(secondVersion);
  act(() => { expect(loadLibraryTrack(audio, firstVersion.id, secondVersion, firstVersion.activeVersion)).toBe(true); });
  expect(load).toHaveBeenCalledTimes(3);
  act(() => audio.dispatchEvent(new Event('emptied')));

  for (const name of ['Third line', 'words']) {
    const button = lyricButton(name);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    act(() => button.click());
  }
  expect(seek).not.toHaveBeenCalled();

  const firstSource = currentSrc;
  currentSrc = audio.src;
  act(() => audio.dispatchEvent(new Event('loadedmetadata')));
  for (const name of ['Third line', 'words']) {
    const button = lyricButton(name);
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    act(() => button.click());
  }
  expect(seek.mock.calls).toEqual([[6.5], [4.25]]);
  expect(currentSrc).not.toBe(firstSource);
});

it.each(['trigger', 'Third line', 'words'])('keeps Space on the %s button from reaching the playback shortcut', (name) => {
  act(() => lyricsTrigger().click());
  const button = name === 'trigger' ? lyricsTrigger() : lyricButton(name);
  button.focus();
  const space = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
  const playbackShortcut = (event: KeyboardEvent) => {
    if (event.code === 'Space') {
      event.preventDefault();
      togglePlay();
    }
  };
  window.addEventListener('keydown', playbackShortcut);
  try {
    act(() => button.dispatchEvent(space));
  } finally {
    window.removeEventListener('keydown', playbackShortcut);
  }

  expect(togglePlay).not.toHaveBeenCalled();
  expect(space.defaultPrevented).toBe(false);
});

it.each(['compact', 'fullscreen'])('closes %s lyrics on Escape and focuses the trigger', (mode) => {
  if (mode === 'fullscreen') {
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="expandPlayer"]')!.click());
  }
  const trigger = lyricsTrigger();
  act(() => trigger.click());
  const button = lyricButton('Third line');
  button.focus();

  act(() => button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));

  expect(lyricsTrigger()).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('ul[aria-label="lyricsSection"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('names the trigger using the visible lyric, or the lyrics label before the first line', () => {
  const trigger = lyricsTrigger();
  expect(trigger.textContent).toBe('Timed words');
  expect(trigger.getAttribute('aria-label')).toContain('Timed words');

  renderPlayer(song, 0);
  expect(trigger.textContent).toBe('lyricsSection');
  expect(trigger.getAttribute('aria-label')).toBe('lyricsSection');
});

it('limits fullscreen lyrics to the space above the trigger inside the clipping area', () => {
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="expandPlayer"]')!.click());
  const trigger = lyricsTrigger();
  const clippingArea = trigger.closest('.overflow-hidden')!;
  vi.spyOn(clippingArea, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 68, 1024, 652));
  const triggerBounds = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(560, 220, 100, 18));

  act(() => trigger.click());

  const list = host.querySelector<HTMLElement>('ul[aria-label="lyricsSection"]')!;
  expect(list.style.maxHeight).toBe('clamp(0px, calc(152px - 0.5rem), 35vh)');

  triggerBounds.mockReturnValue(new DOMRect(560, 200, 100, 18));
  act(() => window.dispatchEvent(new Event('resize')));
  expect(list.style.maxHeight).toBe('clamp(0px, calc(132px - 0.5rem), 35vh)');
});
