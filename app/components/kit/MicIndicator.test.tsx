import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { apiUrl } from '../../services/apiBase';
import * as person from '../../services/person';
import { MicIndicator } from './MicIndicator';
import { SoundSource, type MicState } from './SoundSource';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));
vi.mock('../LibrarySongPicker', () => ({ LibrarySongPicker: () => null, useFinishedSongs: () => ({ songs: [], loaded: true }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const text = soundSourceStrings.en;
const fetchMock = vi.fn<typeof fetch>();
let host: HTMLDivElement;
let root: Root;
let mic: MicState;

beforeEach(() => {
  vi.useFakeTimers();
  mic = { devices: ['Test microphone'], recording: false, seconds: null, level: 0.3, full: false };
  fetchMock.mockReset().mockImplementation(async (url) => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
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

const mount = (node: React.ReactNode) => act(async () => { root.render(node); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label);

it('renders nothing when the microphone is idle', async () => {
  await mount(<MicIndicator />);

  expect(fetchMock).toHaveBeenCalledWith(apiUrl('/v1/mic'));
  expect(host.childElementCount).toBe(0);
});

it('shows recording, elapsed time and a stop button when the next poll finds a take', async () => {
  await mount(<MicIndicator />);
  mic = { ...mic, recording: true, seconds: 7 };
  await advance(1000);

  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toBe(text.recording);
  expect(status?.classList.contains('sr-only')).toBe(true);
  expect(status?.contains(button(text.micStop) ?? null)).toBe(false);
  expect(host.textContent).toContain('0:07');
  expect(button(text.micStop)?.disabled).toBe(false);
});

it('ignores an untrusted click on the pill Stop button', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<MicIndicator />);

  const stop = button(text.micStop)!;
  expect(stop.hasAttribute('data-person-only')).toBe(true);
  await act(async () => { stop.click(); });

  expect(fetchMock.mock.calls.some(([url]) => url === apiUrl('/v1/mic/stop'))).toBe(false);
});

it('shows the limit message instead of the timer or pulse when the take is full', async () => {
  mic = { ...mic, recording: true, seconds: 7, full: true };
  await mount(<MicIndicator />);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.limitReached);
  expect(host.querySelector('span[aria-hidden="true"]')?.textContent).toBe(text.limitReached);
  expect(host.textContent).not.toContain('0:07');
  expect(host.querySelector('.animate-pulse')).toBeNull();
  expect(button(text.micStop)?.disabled).toBe(false);
});

it('stops and keeps the take, then refreshes the library and shows a success toast', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, seconds: null };
    return Response.json({ song_id: 's1', title: 'x', seconds: 7 });
  });

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => { button(text.micStop)!.click(); });

  const [url, request] = fetchMock.mock.calls[1];
  expect(url).toBe(apiUrl('/v1/mic/stop'));
  expect(request?.method).toBe('POST');
  expect(JSON.parse(String(request?.body))).toEqual({ title: expect.stringMatching(/^Recording · .+/) });
  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:library-changed')).toBe(true);
  const toast = dispatch.mock.calls.find(([event]) => event.type === 'yue:toast')?.[0] as CustomEvent;
  expect(toast.detail).toEqual({ message: text.micSaved, type: 'success' });
  expect(host.childElementCount).toBe(0);
});

it('refreshes the library without a toast if the take was already stopped elsewhere', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, seconds: null };
    return Response.json({ code: 'not_recording', error: 'No take' }, { status: 409 });
  });

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => { button(text.micStop)!.click(); });

  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:library-changed')).toBe(true);
  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:toast')).toBe(false);
  expect(host.childElementCount).toBe(0);
});

it('shows the same silent recording error as the recorder', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, seconds: null };
    return Response.json({ code: 'silent', error: 'Silent take' }, { status: 400 });
  });

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => { button(text.micStop)!.click(); });

  const toast = dispatch.mock.calls.find(([event]) => event.type === 'yue:toast')?.[0] as CustomEvent;
  expect(toast.detail.type).toBe('error');
  expect(Object.values(text.silentWhere).map(where => `${text.silent} ${where}.`)).toContain(toast.detail.message);
  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:library-changed')).toBe(false);
});

it('says a four-second take can be kept with a one-second minimum and a ten-second recommendation', async () => {
  const onChange = vi.fn();
  await mount(<SoundSource place="mic-indicator-test" label="Source" sources={['mic']}
    need={{ min: 1, good: 10, max: 25 }} value={null} onChange={onChange} />);
  fetchMock.mockImplementationOnce(async (url, request) => {
    expect(url).toBe(apiUrl('/v1/mic/start'));
    expect(JSON.parse(String(request?.body))).toEqual({ device: 'Test microphone', limit_seconds: 25, min_seconds: 1 });
    mic = { ...mic, recording: true, seconds: 4 };
    return Response.json({ recording: true });
  });
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => { button(text.record)!.click(); });
  await advance(3000);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.canSave('0:04', '0:10'));

  mic = { ...mic, recording: false, seconds: null };
  await advance(150);

  expect(button(text.record)?.disabled).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => url === apiUrl('/v1/mic/stop'))).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});

it('returns to Record once polling sees that the elsewhere take has stopped', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<SoundSource place="mic-indicator-test" label="Source" sources={['mic']} value={null} onChange={vi.fn()} />);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.busyElsewhere('0:07'));
  expect(button(text.record)).toBeUndefined();
  mic = { ...mic, recording: false, seconds: null };
  await advance(1000);

  expect(button(text.record)?.disabled).toBe(false);
  const requests = fetchMock.mock.calls.length;
  await advance(1000);
  expect(fetchMock).toHaveBeenCalledTimes(requests);
});
