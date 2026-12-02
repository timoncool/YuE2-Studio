import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiUrl } from '../../services/apiBase';
import { AUDIO_ACCEPT } from '../../services/audioFiles';
import * as person from '../../services/person';
import { SoundSource, type SoundPick } from './SoundSource';

const { useLibrarySongs } = vi.hoisted(() => ({ useLibrarySongs: vi.fn() }));
vi.mock('../../services/studioQueries', () => ({ useLibrarySongs }));
vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const fetchAudio = vi.fn(async () => Response.json({
  id: 'imported', title: 'Imported sound', metadata: { duration_seconds: 601.5 },
}));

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
  vi.restoreAllMocks();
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
  expect(onChange).toHaveBeenCalledWith({ songId: 'imported', title: 'Imported sound', origin: 'file', seconds: 601.5 });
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
const originalTake: SoundPick = { songId: 'original', title: 'Original take', origin: 'mic', seconds: 5 };
const micButton = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!;

it('keeps the original take selected and in the library when the re-record countdown is canceled', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const fetchMic = vi.fn<typeof fetch>().mockResolvedValue(Response.json(idleMic));
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], value: originalTake, onChange }));

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record again').click());
  expect(micButton('Cancel')).toBeDefined();
  act(() => micButton('Cancel').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

  expect(host.textContent).toContain(originalTake.title);
  expect(onChange).not.toHaveBeenCalled();
  expect(fetchMic).toHaveBeenCalledExactlyOnceWith(apiUrl('/v1/mic'), undefined);
});

it.each([
  ['mic_device_lost', 'The microphone disconnected during recording.'],
  ['recording_save_failed', 'Could not save the microphone recording.'],
])('shows %s from the recording poll without selecting a take', async (code, message) => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const detail = 'Raw recorder failure';
  let mic: typeof idleMic & { code?: string; error?: string } = idleMic;
  const fetchMic = vi.fn<typeof fetch>(async url => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = recordingMic;
      return Response.json({ recording: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], onChange }));
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

  mic = { ...idleMic, code, error: detail };
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });

  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(message);
  expect(alert?.textContent).not.toContain(detail);
  act(() => micButton('Details').click());
  expect(alert?.textContent).toContain(detail);
  expect(onChange).not.toHaveBeenCalled();
});

it('selects the saved take without an error when it reaches the recording limit', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const saved = { song_id: 'saved', title: 'Saved take', seconds: 2 };
  let mic = idleMic;
  const fetchMic = vi.fn<typeof fetch>(async url => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = recordingMic;
      return Response.json({ recording: true });
    }
    if (url === apiUrl('/v1/mic/stop')) {
      mic = idleMic;
      return Response.json(saved);
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], onChange }));
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

  mic = { ...recordingMic, full: true };
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });

  expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'saved', title: 'Saved take', origin: 'mic', seconds: 2 });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('discards an owned recording only after a trusted Cancel click', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  const discard = vi.fn();
  let mic = idleMic;
  const fetchMic = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = recordingMic;
      return Response.json({ recording: true });
    }
    if (url === apiUrl('/v1/mic/stop')) {
      discard(JSON.parse(options?.body as string));
      mic = idleMic;
      return Response.json({ discarded: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], value: originalTake, onChange }));
  act(() => micButton('Record again').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(fetchMic).toHaveBeenCalledExactlyOnceWith(apiUrl('/v1/mic'), undefined);
  const trusted = vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record again').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(micButton('Stop')).toBeDefined();

  await act(async () => micButton('Cancel').click());
  expect(discard).not.toHaveBeenCalled();
  trusted.mockReturnValueOnce(true);
  await act(async () => micButton('Cancel').click());
  expect(discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ discard: true }));
  expect(onChange).not.toHaveBeenCalled();
  expect(host.textContent).toContain(originalTake.title);
});

it('does not stop a recording it did not start when unmounted', async () => {
  const fetchMic = vi.fn<typeof fetch>(async () => Response.json(recordingMic));
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'] }));
  expect(micButton('Stop')).toBeDefined();
  await act(async () => root.render(null));
  expect(fetchMic).toHaveBeenCalledExactlyOnceWith(apiUrl('/v1/mic'), undefined);
});

it('discards a pending start that succeeds after explicit cancellation', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  let finishStart!: (response: Response) => void;
  const start = new Promise<Response>(resolve => { finishStart = resolve; });
  const discard = vi.fn();
  const fetchMic = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) return Response.json(idleMic);
    if (url === apiUrl('/v1/mic/start')) return start;
    if (url === apiUrl('/v1/mic/stop')) {
      discard(JSON.parse(options?.body as string));
      return Response.json({ discarded: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], value: originalTake, onChange }));
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record again').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(fetchMic).toHaveBeenCalledWith(apiUrl('/v1/mic/start'), expect.objectContaining({ method: 'POST' }));

  act(() => micButton('Cancel').click());
  expect(discard).not.toHaveBeenCalled();
  await act(async () => finishStart(Response.json({ recording: true })));
  expect(discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ discard: true }));
  expect(onChange).not.toHaveBeenCalled();
  expect(micButton('Stop')).toBeUndefined();
  expect(host.textContent).toContain(originalTake.title);
});

it('moves the original take to the bin only after saving the replacement', async () => {
  vi.useFakeTimers();
  const onChange = vi.fn();
  let finishSave!: (response: Response) => void;
  const save = new Promise<Response>(resolve => { finishSave = resolve; });
  const originalUrl = apiUrl(`/v1/library/songs/${originalTake.songId}`);
  let mic = idleMic;
  const fetchMic = vi.fn<typeof fetch>(async (url) => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = recordingMic;
      return Response.json({ recording: true });
    }
    if (url === apiUrl('/v1/mic/stop')) return save;
    if (url === originalUrl) return Response.json({ trashed: true });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], value: originalTake, onChange }));

  const trusted = vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => micButton('Record again').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  trusted.mockReturnValueOnce(true);
  await act(async () => micButton('Stop').click());

  expect(fetchMic).toHaveBeenCalledWith(apiUrl('/v1/mic/stop'), expect.objectContaining({ method: 'POST' }));
  expect(fetchMic).not.toHaveBeenCalledWith(originalUrl, { method: 'DELETE' });
  expect(onChange).not.toHaveBeenCalled();

  mic = idleMic;
  await act(async () => finishSave(Response.json({ song_id: 'new', title: 'New take', seconds: 2 })));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'new', title: 'New take', origin: 'mic', seconds: 2 });
  expect(fetchMic).toHaveBeenCalledWith(originalUrl, { method: 'DELETE' });
});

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

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => micButton('Stop').click());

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

  const trusted = vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => micButton('Stop').click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not save take');

  trusted.mockReturnValueOnce(true);
  await act(async () => micButton('Stop').click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'take', title: 'Saved take', origin: 'mic', seconds: 2 });
  expect(host.querySelector('[role=alert]')).toBeNull();
});

it('ignores untrusted inline Stop clicks but saves on a trusted click', async () => {
  const onChange = vi.fn();
  const fetchMic = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(recordingMic))
    .mockResolvedValueOnce(Response.json({ song_id: 'take', title: 'Saved take', seconds: 2 }))
    .mockResolvedValueOnce(Response.json(idleMic));
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => mount({ sources: ['mic'], onChange }));

  expect(micButton('Stop').hasAttribute('data-person-only')).toBe(true);
  await act(async () => micButton('Stop').click());
  expect(fetchMic).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => micButton('Stop').click());
  expect(fetchMic).toHaveBeenNthCalledWith(2, apiUrl('/v1/mic/stop'), expect.objectContaining({ method: 'POST' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'take', title: 'Saved take', origin: 'mic', seconds: 2 });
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
