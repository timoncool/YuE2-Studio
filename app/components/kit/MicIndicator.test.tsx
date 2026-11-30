import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { apiUrl } from '../../services/apiBase';
import { MicIndicator } from './MicIndicator';
import { SoundSource, type MicState } from './SoundSource';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));
vi.mock('../LibrarySongPicker', () => ({ LibrarySongPicker: () => null, useFinishedSongs: () => ({ songs: [], loaded: true }) }));
vi.mock('../../services/person', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/person')>(),
  byPerson: () => true,
}));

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
  expect(status?.textContent).toContain(text.recording);
  expect(status?.textContent).toContain('0:07');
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

it('shows the same silent recording error as the recorder', async () => {
  mic = { ...mic, recording: true, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, seconds: null };
    return Response.json({ code: 'silent', error: 'Silent take' }, { status: 400 });
  });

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
  fetchMock.mockImplementationOnce(async (url) => {
    expect(url).toBe(apiUrl('/v1/mic/start'));
    mic = { ...mic, recording: true, seconds: 4 };
    return Response.json({ recording: true });
  });
  act(() => { button(text.record)!.click(); });
  await advance(3000);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.canSave('0:04', '0:10'));

  mic = { ...mic, recording: false, seconds: null };
  await advance(150);

  expect(button(text.record)?.disabled).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => url === apiUrl('/v1/mic/stop'))).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});
