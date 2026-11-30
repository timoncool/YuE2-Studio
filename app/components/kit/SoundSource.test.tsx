import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiUrl } from '../../services/apiBase';
import { AUDIO_ACCEPT } from '../../services/audioFiles';
import { SoundSource } from './SoundSource';

const { useLibrarySongs } = vi.hoisted(() => ({ useLibrarySongs: vi.fn() }));
vi.mock('../../services/studioQueries', () => ({ useLibrarySongs }));
vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const fetchAudio = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'imported', title: 'Imported sound' }) }));

beforeEach(() => {
  localStorage.removeItem('studio.soundSource.sound-source-test');
  useLibrarySongs.mockReturnValue({ isSuccess: true, data: [], error: null });
  fetchAudio.mockClear();
  vi.stubGlobal('fetch', fetchAudio);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(props: Partial<React.ComponentProps<typeof SoundSource>> = {}) {
  act(() => root.render(<SoundSource place="sound-source-test" label="Reference"
    sources={['library', 'file']} value={null} onChange={vi.fn()} {...props} />));
}

function chooseFile(name: string) {
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File(['audio'], name)] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

it.each(['a.mp4', 'a.MP4'])('imports %s into the library', async name => {
  const onChange = vi.fn();
  mount({ defaultSource: 'file', onChange });
  expect(host.querySelector<HTMLInputElement>('input[type=file]')?.accept).toBe(AUDIO_ACCEPT);
  expect(host.textContent).toContain('The file is added to the library.');
  await act(async () => chooseFile(name));
  expect(fetchAudio).toHaveBeenCalledWith(apiUrl('/v1/library/import'), { method: 'POST', body: expect.any(FormData) });
  expect(onChange).toHaveBeenCalledWith({ songId: 'imported', title: 'Imported sound', origin: 'file' });
});

it('refuses a.opus without importing it', () => {
  mount({ defaultSource: 'file' });
  act(() => chooseFile('a.opus'));
  expect(host.textContent).toContain('a.opus is not a sound file.');
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('shows the library pick after switching to File and clears it with Replace', () => {
  const onChange = vi.fn();
  useLibrarySongs.mockReturnValue({ isSuccess: true, data: [{ id: 's1', title: 'Reference track', audioUrl: '/s1.wav' }], error: null });
  mount({ value: { songId: 's1', title: '', origin: 'library' }, onChange });
  act(() => host.querySelector<HTMLButtonElement>('[role=radio][data-value=file]')!.click());
  expect(host.textContent).toContain('Reference track');
  const replace = [...host.querySelectorAll('button')].find(button => button.textContent === 'Replace');
  act(() => replace!.click());
  expect(onChange).toHaveBeenCalledWith(null);
});

it('does not highlight or import a drop while disabled', () => {
  mount({ defaultSource: 'file', disabled: true });
  const zone = host.querySelector('input[type=file]')!.parentElement!;
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['audio'], 'a.wav')] } });
  act(() => { zone.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true })); });
  expect(zone.textContent).not.toContain('Release the file');
  act(() => { zone.dispatchEvent(drop); });
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('shows the library load failure and retries the query', () => {
  const refetch = vi.fn();
  useLibrarySongs.mockReturnValue({ isSuccess: false, error: new Error('Library unavailable'), refetch });
  mount();
  const alert = host.querySelector('[role=alert]')!;
  expect(alert.textContent).toContain('Could not load the songs');
  expect(host.textContent).not.toContain('The library is empty');
  const retry = [...alert.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  act(() => retry!.click());
  expect(refetch).toHaveBeenCalledOnce();
});

it('omits the excluded track from the library options', () => {
  useLibrarySongs.mockReturnValue({ isSuccess: true, error: null, data: [
    { id: 's1', title: 'Excluded track', audioUrl: '/s1.wav', ditModel: 'imported-audio' },
    { id: 's2', title: 'Other track', audioUrl: '/s2.wav', ditModel: 'imported-audio' },
  ] });
  mount({ exclude: ['s1'] });
  act(() => host.querySelector<HTMLInputElement>('[role=combobox]')!.click());
  expect([...document.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual(['Other track']);
});

const recordingMic = { devices: ['Test microphone'], recording: true, seconds: 2, level: 0.5, full: false };
const idleMic = { ...recordingMic, recording: false, seconds: null, level: 0 };

it.each([
  { status: 500, body: { code: 'unavailable', error: 'Could not save take' }, message: 'Could not save take' },
  { status: 400, body: { code: 'too_short', min_seconds: 3 }, message: 'shorter than 0:03 — that is too little. Record again, at least 0:10.' },
])('keeps the stop error for HTTP $status after refreshing mic status', async ({ status, body, message }) => {
  const fetchMic = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => recordingMic })
    .mockResolvedValueOnce({ ok: false, status, json: async () => body })
    .mockResolvedValueOnce({ ok: true, json: async () => idleMic });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], need: { min: 1, good: 10, max: 20 } }));

  const stop = [...host.querySelectorAll('button')].find(button => button.textContent === 'Stop')!;
  await act(async () => stop.click());

  expect(fetchMic).toHaveBeenNthCalledWith(2, apiUrl('/v1/mic/stop'), expect.objectContaining({ method: 'POST' }));
  expect(fetchMic).toHaveBeenNthCalledWith(3, apiUrl('/v1/mic'), undefined);
  expect(host.querySelector('[role=alert]')?.textContent).toContain(message);
});

it('clears a failed stop when retrying saves the take', async () => {
  const onChange = vi.fn();
  const fetchMic = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => recordingMic })
    .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ code: 'unavailable', error: 'Could not save take' }) })
    .mockResolvedValueOnce({ ok: true, json: async () => recordingMic })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ song_id: 'take', title: 'Saved take', seconds: 2 }) })
    .mockResolvedValueOnce({ ok: true, json: async () => idleMic });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], onChange }));

  const stop = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Stop')!;
  await act(async () => stop().click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not save take');

  await act(async () => stop().click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'take', title: 'Saved take', origin: 'mic', seconds: 2 });
  expect(host.querySelector('[role=alert]')).toBeNull();
});

it('clears a mic status error after the next successful poll', async () => {
  vi.useFakeTimers();
  const fetchMic = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => recordingMic })
    .mockRejectedValueOnce(new Error('Mic status unavailable'))
    .mockResolvedValueOnce({ ok: true, json: async () => idleMic });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'] }));

  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(host.querySelector('[role=alert]')?.textContent).toContain('The microphone did not record: Mic status unavailable');

  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(fetchMic).toHaveBeenCalledTimes(3);
  expect(host.querySelector('[role=alert]')).toBeNull();
});
