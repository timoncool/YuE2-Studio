import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { failureStrings } from '../../i18n/failures';
import { toolResultStrings } from '../../i18n/toolResult';
import { AudioCompare } from './AudioCompare';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../AudioWaveform', () => ({
  AudioWaveform: ({ url, duration, currentTime, onSeek }: { url: string; duration: number; currentTime: number; onSeek: (share: number) => void }) => (
    <output onClick={() => onSeek(0.5)}>{url} {currentTime}/{duration}</output>
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { play, pause } = toolResultStrings.en;
const storageKey = 'studio.previewVolume';

it('blocks a mount-time click until both tracks have the saved zero volume', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const button = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${play}"]`)!;
  const playTrack = vi.fn(async () => {});
  const enabledLevels: number[][] = [];
  localStorage.setItem(storageKey, '0');
  try {
    await act(async () => root.render(
      <React.Profiler id="comparison" onRender={(_, phase) => {
        const tracks = Array.from(host.querySelectorAll('audio'));
        if (phase === 'mount') {
          for (const track of tracks) vi.spyOn(track, 'play').mockImplementation(playTrack);
          expect(button().disabled).toBe(true);
          button().click();
        }
        if (!button().disabled) enabledLevels.push(tracks.map(track => track.volume));
      }}>
        <AudioCompare original="a.wav" processed="b.wav" />
      </React.Profiler>
    ));
    expect(playTrack).not.toHaveBeenCalled();
    expect(enabledLevels[0]).toEqual([0, 0]);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(storageKey);
  }
});

it.each([
  ['0', 0],
  ['0.2', 0.2],
  ['invalid', 0.5],
] as const)('applies stored preview volume "%s" to both sides before play and replay', async (stored, expected) => {
  const host = document.createElement('div');
  const root = createRoot(host);
  localStorage.setItem(storageKey, stored);
  try {
    await act(async () => root.render(<AudioCompare original="a.wav" processed="b.wav" />));
    const tracks = Array.from(host.querySelectorAll('audio'));
    const levels = () => tracks.map(track => track.volume);
    expect(levels()).toEqual([expected, expected]);
    expect(host.querySelector('label')?.textContent).toContain(`Preview volume: ${expected * 100}%`);
    const atPlay: number[][] = [];
    for (const track of tracks) {
      vi.spyOn(track, 'play').mockImplementation(async () => { atPlay.push(levels()); });
    }
    for (const label of [play, pause, play]) {
      await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    }
    expect(atPlay).toEqual(Array(4).fill([expected, expected]));
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(storageKey);
  }
});

it('shares one live volume across switches, replacement and failure without restarting playback', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (original: string) => act(async () => root.render(<AudioCompare original={original} processed="b.wav" />));
  const broadcast = (detail: number) => window.dispatchEvent(new CustomEvent(storageKey, { detail }));
  await render('a.wav');
  const [before, after] = host.querySelectorAll('audio');
  try {
    expect(host.querySelectorAll('input[type=range]')).toHaveLength(1);
    const slider = host.querySelector<HTMLInputElement>('label input[type=range]')!;
    for (const track of [before, after]) {
      vi.spyOn(track, 'play').mockResolvedValue();
      vi.spyOn(track, 'pause');
      Object.defineProperties(track, { paused: { value: false }, readyState: { value: 1 }, duration: { value: 60 } });
    }
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${play}"]`)!.click());
    after.currentTime = 12;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '25');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(localStorage.getItem(storageKey)).toBe('0.25');
    expect([before.volume, after.volume]).toEqual([0.25, 0.25]);
    await act(async () => host.querySelector<HTMLButtonElement>('[role="tab"]')!.click());
    expect(before.currentTime).toBe(12);
    expect([before.muted, after.muted]).toEqual([false, true]);
    expect([before.volume, after.volume]).toEqual([0.25, 0.25]);
    act(() => {
      broadcast(0);
      expect([before.volume, after.volume]).toEqual([0, 0]);
    });
    expect(slider.value).toBe('0');
    for (const track of [before, after]) {
      expect(track.play).toHaveBeenCalledOnce();
      expect(track.pause).not.toHaveBeenCalled();
    }
    await render('replacement.wav');
    await act(async () => before.dispatchEvent(new Event('loadedmetadata')));
    expect(before.play).toHaveBeenCalledTimes(2);
    expect([before.volume, after.volume]).toEqual([0, 0]);
    await act(async () => before.dispatchEvent(new Event('error')));
    expect([before.muted, after.muted]).toEqual([true, false]);
    expect(after.volume).toBe(0);
    expect(after.play).toHaveBeenCalledOnce();
    expect(after.pause).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(storageKey);
  }
  broadcast(1);
  expect([before.volume, after.volume]).toEqual([0, 0]);
});

it.each([[30, 50], [50, 30]])('plays the full active take with %ss and %ss sources', async (aLength, bLength) => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const button = (name: string) => Array.from(host.querySelectorAll('button'))
    .find(element => element.textContent === name || element.getAttribute('aria-label') === name)!;
  const click = (name: string) => act(async () => button(name).click());
  const shortSide = aLength < bLength ? 'A' : 'B';
  const longSide = aLength < bLength ? 'B' : 'A';
  try {
    await act(async () => root.render(<AudioCompare original="a.wav" processed="b.wav" labels={['A', 'B']} />));
    const [a, b] = Array.from(host.querySelectorAll('audio'));
    const [short, long] = aLength < bLength ? [a, b] : [b, a];
    const pauseLong = vi.spyOn(long, 'pause');
    for (const [audio, length] of [[a, aLength], [b, bLength]] as const) {
      Object.defineProperties(audio, { duration: { value: length }, readyState: { value: 1 } });
      vi.spyOn(audio, 'play').mockResolvedValue();
      await act(async () => audio.dispatchEvent(new Event('loadedmetadata')));
    }
    await click(longSide);
    expect(host.querySelector('output')?.textContent).toBe(`${long.getAttribute('src')} 0/50`);
    await click(play);
    short.currentTime = 30;
    long.currentTime = 40;
    await act(async () => short.dispatchEvent(new Event('ended')));
    expect(pauseLong).not.toHaveBeenCalled();
    expect(button(pause)).toBeDefined();
    await click(shortSide);
    expect(host.querySelector('output')?.textContent).toBe(`${short.getAttribute('src')} 30/30`);
    expect(short.currentTime).toBe(30);
    expect(pauseLong).toHaveBeenCalledOnce();
    expect(button(play)).toBeDefined();
    await click(play);
    expect(short.currentTime).toBe(0);
    expect(long.currentTime).toBe(0);
    await act(async () => short.dispatchEvent(new Event('ended')));
    expect(button(play)).toBeDefined();
  } finally {
    act(() => root.unmount());
  }
});

it('reports an after-side load failure and keeps the before side playing', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onSideError = vi.fn();
  try {
    await act(async () => root.render(<AudioCompare original="a.wav" processed="b.wav" labels={['Take A', 'Take B']} onSideError={onSideError} />));
    const [before, after] = host.querySelectorAll('audio');
    const playBefore = vi.spyOn(before, 'play').mockResolvedValue();
    const pauseBefore = vi.spyOn(before, 'pause');
    vi.spyOn(after, 'play').mockResolvedValue();
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${play}"]`)!.click());
    Object.defineProperty(before, 'paused', { value: false });
    Object.defineProperty(after, 'error', { value: { code: 3, message: 'bad audio data' } });
    await act(async () => after.dispatchEvent(new Event('error')));

    const note = host.querySelector('[role="alert"]');
    expect(note?.textContent).toContain(failureStrings.en.playAudio);
    expect(note?.textContent).toContain('Take B');
    const details = note?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');
    expect(details).not.toBeNull();
    await act(async () => details!.click());
    expect(note?.textContent).toContain('cannot decode (bad audio data)');
    expect(onSideError).toHaveBeenCalledExactlyOnceWith('after', { position: 0, playing: true });
    expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('Take A');
    expect(host.querySelector(`button[aria-label="${pause}"]`)).not.toBeNull();
    expect(before.muted).toBe(false);
    expect(playBefore).toHaveBeenCalledOnce();
    expect(pauseBefore).not.toHaveBeenCalled();
    expect(host.querySelector('button.bg-linear-to-r')).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

it('labels the sides, names the heard one at once and at each switch, and keeps one shared position', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onSideChange = vi.fn();
  try {
    await act(async () => root.render(<AudioCompare original="a.wav" processed="b.wav" labels={['B', 'A']} onSideChange={onSideChange} />));
    expect(Array.from(host.querySelectorAll('[role="tab"]')).map(tab => tab.textContent)).toEqual(['B', 'A']);
    expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('A');
    expect(onSideChange).toHaveBeenLastCalledWith('after');

    const [before, after] = host.querySelectorAll('audio');
    for (const audio of [before, after]) Object.defineProperties(audio, { duration: { value: 60 }, readyState: { value: 1 } });
    await act(async () => before.dispatchEvent(new Event('loadedmetadata')));
    await act(async () => after.dispatchEvent(new Event('loadedmetadata')));
    after.currentTime = 21;
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(tab => tab.textContent === 'B')!.click());
    expect(onSideChange).toHaveBeenLastCalledWith('before');
    expect(before.currentTime).toBe(21);
    expect(before.muted).toBe(false);
    expect(after.muted).toBe(true);
  } finally {
    act(() => root.unmount());
  }
});

it('lets the other recording take the place and the playing of the one it replaces', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (original: string) => act(async () => root.render(<AudioCompare original={original} processed="b.wav" labels={['B', 'A']} />));
  try {
    await render('first.wav');
    const [before, after] = host.querySelectorAll('audio');
    const playBefore = vi.spyOn(before, 'play').mockResolvedValue();
    vi.spyOn(after, 'play').mockResolvedValue();
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${play}"]`)!.click());
    after.currentTime = 12;
    await act(async () => { vi.advanceTimersByTime(250); });
    playBefore.mockClear();

    await render('second.wav');
    expect(before.getAttribute('src')).toContain('second.wav');
    Object.defineProperties(before, { duration: { value: 40 } });
    await act(async () => before.dispatchEvent(new Event('loadedmetadata')));
    expect(before.currentTime).toBe(12);
    expect(playBefore).toHaveBeenCalledOnce();
    expect(host.querySelector(`button[aria-label="${pause}"]`)).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it.each(['keeps playing', 'stays paused'])('applies a seek to a loading replacement and %s', async expectedPlayback => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (processed: string) => act(async () => root.render(<AudioCompare original="a.wav" processed={processed} />));
  const clickTransport = (label: string) => act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
  const staysPaused = expectedPlayback === 'stays paused';
  try {
    await render('first.wav');
    const [before, after] = host.querySelectorAll('audio');
    vi.spyOn(before, 'play').mockResolvedValue();
    const playAfter = vi.spyOn(after, 'play').mockResolvedValue();
    Object.defineProperty(after, 'duration', { value: 40, configurable: true });
    await act(async () => after.dispatchEvent(new Event('loadedmetadata')));
    await clickTransport(play);
    after.currentTime = 12;
    await act(async () => { vi.advanceTimersByTime(250); });
    playAfter.mockClear();

    await render('second.wav');
    Object.defineProperty(after, 'duration', { value: NaN, configurable: true });
    if (staysPaused) await clickTransport(pause);
    await act(async () => host.querySelector('output')!.click());
    after.currentTime = 0;
    await act(async () => { vi.advanceTimersByTime(250); });
    expect(host.querySelector('output')?.textContent).toBe(`${after.getAttribute('src')} 20/40`);

    Object.defineProperty(after, 'duration', { value: 30 });
    await act(async () => after.dispatchEvent(new Event('loadedmetadata')));
    expect(after.currentTime).toBe(20);
    expect(host.querySelector('output')?.textContent).toBe(`${after.getAttribute('src')} 20/30`);
    expect(playAfter).toHaveBeenCalledTimes(staysPaused ? 0 : 1);
    expect(host.querySelector(`button[aria-label="${staysPaused ? play : pause}"]`)).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it('selects an ended survivor without restarting it when the heard side fails', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AudioCompare original="a.wav" processed="b.wav" labels={['A', 'B']} />));
    const [before, after] = host.querySelectorAll('audio');
    const playBefore = vi.spyOn(before, 'play').mockResolvedValue();
    vi.spyOn(after, 'play').mockResolvedValue();
    Object.defineProperty(before, 'duration', { value: 30 });
    await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${play}"]`)!.click());
    expect(playBefore).toHaveBeenCalledOnce();
    playBefore.mockClear();
    before.currentTime = 30;
    await act(async () => after.dispatchEvent(new Event('error')));

    expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe('A');
    expect(host.querySelector(`button[aria-label="${play}"]`)).not.toBeNull();
    expect(before.currentTime).toBe(30);
    expect(playBefore).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
