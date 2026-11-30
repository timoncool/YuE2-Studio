import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Player } from './Player';
import type { Song } from '../types';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('../context/ResponsiveContext', () => ({ useResponsive: () => ({ isMobile: false }) }));
vi.mock('../services/studioQueries', () => ({ useKaraokeStatus: () => ({ data: { enabled: true } }) }));
vi.mock('./AlbumCover', () => ({ SongCover: () => null }));
vi.mock('./SongDropdownMenu', () => ({ SongDropdownMenu: () => null }));
vi.mock('./player/PlayerExtraButtons', () => ({ PlayerExtraButtons: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const song = {
  id: 'karaoke',
  title: 'Karaoke track',
  lrcContent: [
    '[00:01.00]First line',
    '[00:03.00]<00:03.10>Timed <00:04.25>words',
    '[00:06.50]Third line',
  ].join('\n'),
} as Song;

let host: HTMLDivElement;
let root: Root;
const seek = vi.fn();
const togglePlay = vi.fn();
const noAction = () => undefined;

function lyricButton(name: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="lyricsSection"] button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent) === name);
  if (!button) throw new Error(`No lyric button named "${name}"`);
  return button;
}

beforeEach(() => {
  seek.mockClear();
  togglePlay.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(
    <Player currentSong={song} isPlaying onTogglePlay={togglePlay}
      currentTime={3.5} duration={10} onSeek={seek} onNext={noAction} onPrevious={noAction}
      volume={1} onVolumeChange={noAction} playbackRate={1} onPlaybackRateChange={noAction}
      audioRef={createRef<HTMLAudioElement>()} isShuffle={false} onToggleShuffle={noAction}
      repeatMode="none" onToggleRepeat={noAction} isLiked={false} onToggleLike={noAction} />,
  ));
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="lyricsSection"]')!.click());
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('seeks to the start of the third line without toggling playback', () => {
  const thirdLine = lyricButton('Third line');
  thirdLine.focus();
  expect(document.activeElement).toBe(thirdLine);

  act(() => thirdLine.click());

  expect(seek).toHaveBeenCalledExactlyOnceWith(6.5);
  expect(togglePlay).not.toHaveBeenCalled();
});

it('seeks to the clicked word within an enhanced LRC line', () => {
  act(() => lyricButton('words').click());

  expect(seek).toHaveBeenCalledExactlyOnceWith(4.25);
});

it('does not seek when the current line is clicked', () => {
  const currentLine = lyricButton('Timed words');
  expect(currentLine.getAttribute('aria-current')).toBe('true');

  act(() => currentLine.click());

  expect(seek).not.toHaveBeenCalled();
});
