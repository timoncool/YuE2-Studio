import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { apiUrl } from '../../services/apiBase';
import { MIC_FAILURE_EVENT } from '../../services/mic';
import * as person from '../../services/person';
import { MicIndicator } from './MicIndicator';
import { SoundSource, type MicState } from './SoundSource';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../LibrarySongPicker', () => ({ LibrarySongPicker: () => null, useFinishedSongs: () => ({ songs: [], loaded: true }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const text = soundSourceStrings.en;
const startedMic = { recording: true, recording_id: 'take-1', limit_seconds: 600 };
const fetchMock = vi.fn<typeof fetch>();
let host: HTMLDivElement;
let root: Root;
let mic: MicState & { code?: string; error?: string };

beforeEach(() => {
  vi.useFakeTimers();
  mic = { devices: [{ id: 'test-input', name: 'Test microphone' }], recording: false, recording_id: null, seconds: null, level: 0.3, full: false };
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

  expect(fetchMock).toHaveBeenCalledWith(apiUrl('/v1/mic'), { signal: expect.any(AbortSignal) });
  expect(host.childElementCount).toBe(0);
});

it('shows recording, elapsed time and a stop button when the next poll finds a take', async () => {
  await mount(<MicIndicator />);
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await advance(1000);

  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toBe(text.recording);
  expect(status?.classList.contains('sr-only')).toBe(true);
  expect(status?.contains(button(text.micStop) ?? null)).toBe(false);
  expect(host.textContent).toContain('0:07');
  expect(button(text.micStop)?.disabled).toBe(false);
});

it('ignores an untrusted click on the pill Stop button', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await mount(<MicIndicator />);

  const stop = button(text.micStop)!;
  expect(stop.hasAttribute('data-person-only')).toBe(true);
  await act(async () => { stop.click(); });

  expect(fetchMock.mock.calls.some(([url]) => url === apiUrl('/v1/mic/stop'))).toBe(false);
});

it('shows the limit message instead of the timer or pulse when the take is full', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7, full: true };
  await mount(<MicIndicator />);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.limitReached);
  expect(host.querySelector('span[aria-hidden="true"]')?.textContent).toBe(text.limitReached);
  expect(host.textContent).not.toContain('0:07');
  expect(host.querySelector('.animate-pulse')).toBeNull();
  expect(button(text.micStop)?.disabled).toBe(false);
});

it('stops and keeps the take, then refreshes the library and shows a success toast', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, recording_id: null, seconds: null };
    return Response.json({ song_id: 's1', title: 'x', seconds: 7 });
  });

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => { button(text.micStop)!.click(); });

  const [url, request] = fetchMock.mock.calls[1];
  expect(url).toBe(apiUrl('/v1/mic/stop'));
  expect(request?.method).toBe('POST');
  expect(JSON.parse(String(request?.body))).toEqual({
    recording_id: startedMic.recording_id, title: expect.stringMatching(/^Recording · .+/),
  });
  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:library-changed')).toBe(true);
  const toast = dispatch.mock.calls.find(([event]) => event.type === 'yue:toast')?.[0] as CustomEvent;
  expect(toast.detail).toEqual({ message: text.micSaved, type: 'success' });
  expect(host.childElementCount).toBe(0);
});

it.each(['stayed on the form', 'navigated away', 'navigated away during start'])(
  'keeps a form recording stopped from the indicator when the user %s', async navigation => {
    const onChange = vi.fn();
    const otherOnChange = vi.fn();
    const saveRequest = vi.fn();
    let completeStart!: (response: Response) => void;
    let completeSave!: (response: Response) => void;
    const starting = new Promise<Response>(resolve => { completeStart = resolve; });
    const saving = new Promise<Response>(resolve => { completeSave = resolve; });
    fetchMock.mockImplementation(async (url, request) => {
      if (url === apiUrl('/v1/mic')) return Response.json(mic);
      if (url === apiUrl('/v1/mic/start')) return starting;
      if (url === apiUrl('/v1/mic/stop')) {
        saveRequest(JSON.parse(String(request?.body)));
        mic = { ...mic, recording: false, recording_id: null, seconds: null };
        return saving;
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const screen = (showImport: boolean) => <>
      <MicIndicator />
      {showImport && <SoundSource place="library-record" label="Import recording" sources={['mic']} value={null} onChange={onChange} />}
      <SoundSource place="other-form" label="Other form" sources={['mic']} value={null} onChange={otherOnChange} />
    </>;
    await mount(screen(true));
    const trusted = vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
    act(() => button(text.record)!.click());
    await advance(3000);
    expect(fetchMock).toHaveBeenCalledWith(apiUrl('/v1/mic/start'), expect.objectContaining({ method: 'POST' }));
    if (navigation === 'navigated away during start') await mount(screen(false));
    await act(async () => {
      mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
      completeStart(Response.json(startedMic));
    });
    if (navigation === 'navigated away') await mount(screen(false));
    await advance(1000);
    expect(saveRequest).not.toHaveBeenCalled();
    expect(host.textContent).toContain('0:07');

    const refresh = vi.fn();
    window.addEventListener('yue:library-changed', refresh, { once: true });
    trusted.mockReturnValueOnce(true);
    await act(async () => button(text.micStop)!.click());
    expect(saveRequest).toHaveBeenCalledExactlyOnceWith({
      recording_id: startedMic.recording_id, title: expect.stringMatching(/^Recording · .+/),
    });
    await advance(150);
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => completeSave(Response.json({ song_id: 'take', title: 'Saved take', seconds: 7 })));

    expect(refresh).toHaveBeenCalledOnce();
    if (navigation === 'stayed on the form') {
      expect(onChange).toHaveBeenCalledExactlyOnceWith({ songId: 'take', title: 'Saved take', origin: 'mic', seconds: 7 });
      expect(button(text.record)?.disabled).toBe(false);
    } else {
      expect(onChange).not.toHaveBeenCalled();
    }
    expect(otherOnChange).not.toHaveBeenCalled();
  },
);

it('refreshes the library without a toast if the take was already stopped elsewhere', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, recording_id: null, seconds: null };
    return Response.json({ code: 'not_recording', error: 'No take' }, { status: 409 });
  });

  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  await act(async () => { button(text.micStop)!.click(); });

  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:library-changed')).toBe(true);
  expect(dispatch.mock.calls.some(([event]) => event.type === 'yue:toast')).toBe(false);
  expect(host.childElementCount).toBe(0);
});

it.each([
  { stays: false, code: 'mic_device_lost', message: text.micDeviceLost },
  { stays: false, code: 'recording_save_failed', message: text.micSaveFailed },
  { stays: true, code: 'recording_save_failed', message: text.micSaveFailed },
])('reports $code exactly once (owner remains mounted: $stays)', async ({ stays, code, message }) => {
  const onChange = vi.fn();
  const detail = 'Recorder callback failed';
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  const screen = (showPicker: boolean) => <>
    <MicIndicator />
    {showPicker && <div id="owner"><SoundSource place="owner" label="Owner" sources={['mic']} value={null} onChange={onChange} /></div>}
  </>;
  await mount(screen(true));
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  fetchMock.mockImplementation(async url => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 4 };
      return Response.json(startedMic);
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  act(() => button(text.record)!.click());
  await advance(3000);
  if (!stays) await mount(screen(false));

  mic = { ...mic, recording: false, recording_id: null, seconds: null, code, error: detail };
  await advance(1000);
  const alerts = host.querySelectorAll('[role="alert"]');
  expect(alerts).toHaveLength(1);
  expect(alerts[0].textContent).toContain(message);
  expect(Boolean(alerts[0].closest('#owner'))).toBe(stays);
  expect(button(text.micStop)).toBeUndefined();
  if (stays) await mount(screen(false));
  await advance(4000);

  expect(dispatch.mock.calls.filter(([event]) => event.type === MIC_FAILURE_EVENT)).toHaveLength(stays ? 0 : 1);
  expect(onChange).not.toHaveBeenCalled();
});

it('shows the same silent recording error as the recorder', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await mount(<MicIndicator />);
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  fetchMock.mockImplementationOnce(async () => {
    mic = { ...mic, recording: false, recording_id: null, seconds: null };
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
    expect(JSON.parse(String(request?.body))).toEqual({ device: 'test-input', limit_seconds: 25, min_seconds: 1 });
    mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 4 };
    return Response.json({ ...startedMic, limit_seconds: 25 });
  });
  vi.spyOn(person, 'byPerson').mockReturnValueOnce(true);
  act(() => { button(text.record)!.click(); });
  await advance(3000);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.canSave('0:04', '0:10'));

  mic = { ...mic, recording: false, recording_id: null, seconds: null };
  await advance(150);

  expect(button(text.record)?.disabled).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => url === apiUrl('/v1/mic/stop'))).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});

it('returns to Record once polling sees that the elsewhere take has stopped', async () => {
  mic = { ...mic, recording: true, recording_id: startedMic.recording_id, seconds: 7 };
  await mount(<SoundSource place="mic-indicator-test" label="Source" sources={['mic']} value={null} onChange={vi.fn()} />);

  expect(host.querySelector('[role="status"]')?.textContent).toBe(text.busyElsewhere('0:07'));
  expect(button(text.record)).toBeUndefined();
  mic = { ...mic, recording: false, recording_id: null, seconds: null };
  await advance(1000);

  expect(button(text.record)?.disabled).toBe(false);
  const requests = fetchMock.mock.calls.length;
  await advance(1000);
  expect(fetchMock).toHaveBeenCalledTimes(requests);
});
