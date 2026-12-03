import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { apiUrl } from '../../services/apiBase';
import * as person from '../../services/person';
import { queryClient, SELF_READ } from '../../services/studioQueries';
import { SettingsModal } from '../SettingsModal';
import { MicIndicator } from './MicIndicator';
import { SoundSource, type MicState } from './SoundSource';

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { username: 'test' }, setDisplayName: vi.fn() }) }));
vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../LibrarySongPicker', () => ({ LibrarySongPicker: () => null, useFinishedSongs: () => ({ songs: [], loaded: true }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const words = soundSourceStrings.en;
const recordingId = '019331e8-34d0-7530-84a3-600626392561';
const otherId = '019331e8-34d0-7530-84a3-600626392562';
const idle: MicState = { devices: [{ id: 'test-input', name: 'Test microphone' }], recording: false, recording_id: null, seconds: null, level: 0, full: false };
const recording: MicState = { ...idle, recording: true, recording_id: recordingId, seconds: 4 };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label)!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it.each(['saved', 'recording_mismatch'])('uses the ID returned by start when SoundSource stop answers %s', async result => {
  vi.useFakeTimers();
  vi.spyOn(person, 'byPerson').mockReturnValue(true);
  const onChange = vi.fn();
  const stop = vi.fn();
  let mic = idle;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/start')) {
      mic = { ...recording, recording_id: otherId };
      return Response.json({ recording: true, recording_id: recordingId });
    }
    if (url === apiUrl('/v1/mic/stop')) {
      stop(JSON.parse(String(options?.body)));
      if (result === 'recording_mismatch') {
        mic = { ...recording, recording_id: otherId, seconds: 9, full: true };
        return Response.json({ code: 'recording_mismatch', error: 'different recording' }, { status: 409 });
      }
      mic = idle;
      return Response.json({ song_id: 'take', seconds: 4 });
    }
    throw new Error(`Unexpected request: ${url}`);
  }));
  await act(async () => root.render(<SoundSource place="r7-mic-id" label="Reference" sources={['mic']} value={null} onChange={onChange} />));
  act(() => button(words.record).click());
  await advance(3000);
  await act(async () => button(words.stop).click());

  if (result === 'recording_mismatch') {
    expect(host.querySelector('[role="status"]')?.textContent).toBe(words.busyElsewhere('0:09'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('A different take is now recording. It was not stopped.');
    expect(onChange).not.toHaveBeenCalled();
    await advance(1000);
  } else {
    expect(onChange).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ songId: 'take', origin: 'mic' }));
  }
  expect(stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recording_id: recordingId, discard: false }));
});

it('discards with the ID from start when cancelled while start is pending', async () => {
  vi.useFakeTimers();
  vi.spyOn(person, 'byPerson').mockReturnValue(true);
  const onChange = vi.fn();
  const stop = vi.fn();
  let finishStart!: (response: Response) => void;
  const start = new Promise<Response>(resolve => { finishStart = resolve; });
  const fetchMic = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) return Response.json(idle);
    if (url === apiUrl('/v1/mic/start')) return start;
    if (url === apiUrl('/v1/mic/stop')) {
      stop(JSON.parse(String(options?.body)));
      return Response.json({ discarded: true });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => root.render(<SoundSource place="r7-mic-id" label="Reference" sources={['mic']} value={null} onChange={onChange} />));
  act(() => button(words.record).click());
  await advance(3000);
  expect(fetchMic).toHaveBeenCalledWith(apiUrl('/v1/mic/start'), expect.objectContaining({ method: 'POST' }));
  act(() => button(words.cancel).click());
  expect(stop).not.toHaveBeenCalled();

  await act(async () => finishStart(Response.json({ recording: true, recording_id: recordingId })));

  expect(stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recording_id: recordingId, discard: true }));
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  ['recording_mismatch', 'A different take is now recording. It was not stopped.'],
  ['not_recording', 'The microphone is no longer recording.'],
])('refreshes the indicator after %s without stopping the new snapshot', async (code, message) => {
  vi.useFakeTimers();
  vi.spyOn(person, 'byPerson').mockReturnValue(true);
  const stop = vi.fn();
  let mic = recording;
  const fetchMic = vi.fn<typeof fetch>(async (url, options) => {
    if (url === apiUrl('/v1/mic')) return Response.json(mic);
    if (url === apiUrl('/v1/mic/stop')) {
      stop(JSON.parse(String(options?.body)));
      mic = code === 'recording_mismatch' ? { ...recording, recording_id: otherId, seconds: 9 } : idle;
      return Response.json({ code, error: code }, { status: 409 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMic);
  await act(async () => root.render(<MicIndicator />));
  fetchMic.mockClear();

  await act(async () => button(words.micStop).click());

  expect(fetchMic.mock.calls.slice(0, 2).map(([url]) => url)).toEqual([apiUrl('/v1/mic/stop'), apiUrl('/v1/mic')]);
  if (code === 'recording_mismatch') {
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(host.textContent).toContain('0:09');
  } else {
    // The take was already stopped and saved elsewhere: nothing went wrong, so nothing is reported.
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button(words.micStop)).toBeUndefined();
  }
  await advance(1000);
  expect(stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recording_id: recordingId }));
});

it('shows the settings-file error and backup path from the health response', async () => {
  const backup = 'C:\\Studio\\settings.json.corrupt';
  const fetchHealth = vi.fn<typeof fetch>(async url => {
    if (url === '/health') return Response.json({
      settings_error: { code: 'settings_corrupt', error: 'invalid JSON', backup_path: backup, backup_error: null },
    });
    if (url === '/setup/status') return Response.json({});
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchHealth);
  await act(async () => root.render(<SettingsModal isOpen target="account" onNavigate={vi.fn()} onClose={vi.fn()} theme="light" onToggleTheme={vi.fn()} />));
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());

  const alert = host.querySelector('[role="alert"]')!;
  expect(fetchHealth).toHaveBeenCalledWith('/health', { headers: SELF_READ });
  expect(alert.textContent).toContain('The settings file is corrupt. The studio is using built-in settings and cannot save changes to the file.');
  expect(alert.textContent).toContain(backup);
});
