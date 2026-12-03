import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { failureStrings } from '../../i18n/failures';
import { toolResultStrings } from '../../i18n/toolResult';
import { saveFile } from '../../services/saveFile';
import { ToolResult } from './ToolResult';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../../services/saveFile', () => ({ saveFile: vi.fn().mockResolvedValue('saved') }));
vi.mock('../AudioWaveform', () => ({ AudioWaveform: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const words = toolResultStrings.en;
const props = { songId: 'song-123', title: 'New take', resultUrl: 'result.wav', fileExt: 'wav' };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
});

it('compares by default and switches to the result player when the original fails', async () => {
  await act(async () => root.render(<ToolResult {...props} originalUrl="original.wav" />));
  const [original, result] = host.querySelectorAll('audio');
  expect(original.muted).toBe(true);
  expect(result.muted).toBe(false);
  expect(host.querySelector('[role="tablist"]')).not.toBeNull();
  expect(host.textContent).toContain('processCompareHint');

  vi.spyOn(original, 'play').mockResolvedValue();
  vi.spyOn(result, 'play').mockResolvedValue();
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${words.play}"]`)!.click());
  result.currentTime = 12;
  await act(async () => original.dispatchEvent(new Event('error')));

  expect(host.querySelector('[role="tablist"]')).toBeNull();
  expect(Array.from(host.querySelectorAll('audio'), audio => audio.getAttribute('src'))).toEqual([props.resultUrl]);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(words.noOriginal);
  const replacement = host.querySelector('audio')!;
  expect(replacement).not.toBe(result);
  const playReplacement = vi.spyOn(replacement, 'play').mockResolvedValue();
  Object.defineProperty(replacement, 'duration', { value: 30 });
  await act(async () => replacement.dispatchEvent(new Event('loadedmetadata')));
  expect(replacement.currentTime).toBe(12);
  expect(playReplacement).toHaveBeenCalledOnce();
  expect(host.querySelector(`button[aria-label="${words.pause}"]`)).not.toBeNull();
});

it('keeps the handoff paused when the listener pauses before metadata arrives', async () => {
  await act(async () => root.render(<ToolResult {...props} originalUrl="original.wav" />));
  const [original, result] = host.querySelectorAll('audio');
  vi.spyOn(original, 'play').mockResolvedValue();
  vi.spyOn(result, 'play').mockResolvedValue();
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${words.play}"]`)!.click());
  result.currentTime = 12;
  await act(async () => original.dispatchEvent(new Event('error')));

  const replacement = host.querySelector('audio')!;
  let paused = true;
  Object.defineProperty(replacement, 'paused', { get: () => paused });
  const playReplacement = vi.spyOn(replacement, 'play').mockImplementation(async () => { paused = false; });
  const pauseReplacement = vi.spyOn(replacement, 'pause').mockImplementation(() => { paused = true; });
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${words.play}"]`)!.click());
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${words.pause}"]`)!.click());
  expect(pauseReplacement).toHaveBeenCalledOnce();

  Object.defineProperty(replacement, 'duration', { value: 30 });
  await act(async () => replacement.dispatchEvent(new Event('loadedmetadata')));
  expect(replacement.currentTime).toBe(12);
  expect(playReplacement).toHaveBeenCalledOnce();
  expect(host.querySelector(`button[aria-label="${words.play}"]`)).not.toBeNull();
});

it('mounts a fresh comparison transport when the result URL changes', async () => {
  await act(async () => root.render(<ToolResult {...props} originalUrl="original.wav" />));
  const [original, result] = host.querySelectorAll('audio');
  vi.spyOn(original, 'play').mockResolvedValue();
  vi.spyOn(result, 'play').mockResolvedValue();
  await act(async () => host.querySelector<HTMLButtonElement>(`button[aria-label="${words.play}"]`)!.click());
  expect(host.querySelector(`button[aria-label="${words.pause}"]`)).not.toBeNull();

  await act(async () => root.render(<ToolResult {...props} resultUrl="new-result.wav" originalUrl="original.wav" />));
  const [, replacement] = host.querySelectorAll('audio');
  expect(replacement).not.toBe(result);
  expect(replacement.getAttribute('src')).toBe('new-result.wav');
  expect(host.querySelector(`button[aria-label="${words.pause}"]`)).toBeNull();
  expect(host.querySelector(`button[aria-label="${words.play}"]`)).not.toBeNull();
});

it('shows an error in the comparison when the result fails', async () => {
  await act(async () => root.render(<ToolResult {...props} originalUrl="original.wav" />));
  const [, result] = host.querySelectorAll('audio');
  await act(async () => result.dispatchEvent(new Event('error')));

  expect(host.querySelector('[role="tablist"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(failureStrings.en.playAudio);
  expect(host.textContent).not.toContain(words.noOriginal);
});

it('plays just the result without a notice if there is no original', async () => {
  await act(async () => root.render(<ToolResult {...props} />));
  expect(host.querySelector('[role="tablist"]')).toBeNull();
  expect(Array.from(host.querySelectorAll('audio'), audio => audio.getAttribute('src'))).toEqual([props.resultUrl]);
  expect(host.querySelector(`button[aria-label="${words.play}"]`)).not.toBeNull();
  expect(host.textContent).not.toContain(words.noOriginal);
});

it('names the save by the file it makes', async () => {
  await act(async () => root.render(<ToolResult {...props} fileExt="flac" />));
  const save = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Save FLAC');
  expect(save).toBeDefined();
  await act(async () => save!.click());
  expect(saveFile).toHaveBeenLastCalledWith(`${props.title}.flac`, { url: props.resultUrl });
});

it('opens the result in the library, places custom actions next, and saves the named WAV', async () => {
  const onShowSong = vi.fn();
  window.addEventListener('yue:show-song', onShowSong);
  try {
    await act(async () => root.render(<ToolResult {...props} actions={<button type="button">Custom action</button>} />));
    const [open, custom, save] = Array.from(host.querySelectorAll('button')).filter(button => button.textContent);
    expect([open.textContent, custom.textContent, save.textContent]).toEqual([words.openInLibrary, 'Custom action', 'Save WAV']);
    await act(async () => open.click());
    expect(onShowSong).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { songId: props.songId } }));
    await act(async () => save.click());
    expect(saveFile).toHaveBeenCalledExactlyOnceWith(`${props.title}.wav`, { url: props.resultUrl });
  } finally {
    window.removeEventListener('yue:show-song', onShowSong);
  }
});
