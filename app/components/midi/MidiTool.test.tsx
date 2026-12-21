import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../context/I18nContext';
import { en } from '../../i18n/en';
import { errorNoteStrings } from '../../i18n/errorNote';
import { midiEditorStrings } from '../../i18n/midiEditor';
import { musicSourceStrings } from '../../i18n/musicSource';
import { muscriptorStrings } from '../../i18n/muscriptor';
import { toolsPageStrings } from '../../i18n/toolsPage';
import { toolResultStrings } from '../../i18n/toolResult';
import { formatSize } from '../../services/fileSize';
import { toolDevicesFixture } from '../toolDevicesFixture';
import { MidiTool } from './MidiTool';

it('sends validated MuScriptor settings only for the selected track and non-vocal model', async () => {
  const strings = muscriptorStrings.en;
  const requests: unknown[] = [];
  let accept: (() => void) | undefined;
  let run: object | null = null;
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({
      runtime_build: 'cpu', tool_installed: true, default_size: 'medium', download: null, run,
      sizes: ['medium', 'large', 'vocal'].map(id => ({ id, installed: true, missing_bytes: 0 })),
    });
    if (url === '/v1/midi/transcribe' && init?.method === 'POST') {
      requests.push(JSON.parse(String(init.body)));
      return new Promise<Response>(resolve => { accept = () => resolve(Response.json({ started: true })); });
    }
    return new Response(null, { status: 404 });
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const selectTrack = (songId: string) => act(async () => {
    root.render(<I18nProvider><MidiTool songId={songId} songTitle={songId} /></I18nProvider>);
  });
  const start = () => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === en.midiStart)!;
  const selectModel = (name: string) => act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(item => item.textContent?.startsWith(name))!.click();
  });
  const field = (name: string) => [...host.querySelectorAll('label')]
    .find(label => label.textContent?.trim() === name)!.querySelector('input')!;
  const temperature = (text: string) => act(() => {
    const input = field(strings.temperature);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const expectLocked = () => {
    expect(start().disabled).toBe(true);
    expect(field(strings.temperature).disabled).toBe(true);
    expect(field(strings.names.drums).disabled).toBe(true);
  };
  try {
    localStorage.setItem('language', 'en');
    await selectTrack('first');
    await act(async () => start().click());
    expect(requests).toStrictEqual([{ song_id: 'first', size: 'medium' }]);
    expectLocked();
    await act(async () => accept!());

    act(() => [...host.querySelectorAll('summary')].find(item => item.textContent === strings.advanced)!.click());
    act(() => field(strings.names.drums).closest('details')!.querySelector('summary')!.click());
    act(() => field(strings.names.drums).click());
    temperature('-1');
    expect(start().disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(strings.temperature);
    await act(async () => start().click());
    expect(requests).toHaveLength(1);

    await selectModel(en.midiSize_vocal);
    expect(host.textContent).not.toContain(strings.advanced);
    await act(async () => start().click());
    expect(requests[1]).toStrictEqual({ song_id: 'first', size: 'vocal' });
    await act(async () => accept!());
    await selectModel(en.midiSize_large);
    expect(field(strings.temperature).value).toBe('-1');
    expect(start().disabled).toBe(true);
    temperature('0');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => start().click());
    expect(requests[2]).toStrictEqual({
      song_id: 'first', size: 'large', muscriptor: { instruments: ['drums'], temperature: 0 },
    });
    await act(async () => accept!());
    run = { song_id: 'first', stage: 'preparing', size: 'large', done: false, batch: null };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expectLocked();
    run = { ...run, song_id: 'other', batch: { done: 0, total: 2, queued: ['first'], failed: [] } };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expectLocked();

    run = null;
    await selectTrack('second');
    expect(field(strings.temperature).value).toBe('');
    expect(field(strings.names.drums).checked).toBe(false);
    await act(async () => start().click());
    expect(requests[3]).toStrictEqual({ song_id: 'second', size: 'large' });
  } finally {
    await act(async () => {
      accept?.();
      root.unmount();
    });
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('names the initiating MIDI size through weights, shared runtime, and a changed selection', async () => {
  const page = toolsPageStrings.en;
  const weights = { asset_id: 'set', scope: 'midi', model_id: 'small', downloaded_bytes: 250,
    total_bytes: 1000, done: false, error: null };
  const runtime = { ...weights, asset_id: 'audio.cpp', downloaded_bytes: 1000, total_bytes: 4000 };
  let download: (Omit<typeof weights, 'error' | 'model_id'> & { error: string | null; model_id?: string; waiting_for_runtime?: boolean }) | null = null;
  let weightsInstalled = false;
  const install = vi.fn((size: string) => {
    download = size === 'small' ? weights : { ...weights, model_id: size, downloaded_bytes: 0 };
    return Response.json({ started: true, size });
  });
  const cancel = vi.fn(() => {
    download = { ...runtime, done: true, error: 'cancelled' };
    return Response.json({ cancelled: true });
  });
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({
      runtime_build: 'cpu', tool_installed: false,
      sizes: [
        { id: 'small', params: 'small', bytes: 1000, installed: weightsInstalled, missing_bytes: weightsInstalled ? 4000 : 5000 },
        { id: 'medium', params: 'medium', bytes: 2000, installed: false, missing_bytes: 6000 },
        { id: 'large', params: 'large', bytes: 3000, installed: false, missing_bytes: 7000 },
        { id: 'vocal', params: 'vocal', bytes: 4000, installed: false, missing_bytes: 8000 },
      ],
      default_size: weightsInstalled ? 'small' : 'medium', download, run: null, error: null,
      license: 'MuScriptor by Kyutai & Mirelo (arXiv:2607.08168): code MIT, weights CC BY-NC 4.0 - non-commercial use. Run by audio.cpp.',
    });
    if (url === '/v1/midi/install' && init?.method === 'POST') return install(JSON.parse(String(init.body)).size);
    if (url === '/v1/midi/cancel' && init?.method === 'POST') return cancel();
    return new Response(null, { status: 404 });
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const header = () => host.querySelector('section > header')?.textContent;
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  const model = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find(item => item.textContent?.startsWith(label));
  const nextStatus = () => act(async () => vi.advanceTimersByTimeAsync(1000));
  const expectProgress = (name: string, progress: typeof weights) => {
    expect(header()).toContain(page.downloading(name, formatSize(progress.downloaded_bytes, 'en'), formatSize(progress.total_bytes, 'en')));
  };
  try {
    localStorage.setItem('language', 'en');
    await act(async () => root.render(<I18nProvider><MidiTool songId="test-track" songTitle="Test track" /></I18nProvider>));
    download = { ...runtime, model_id: undefined };
    await nextStatus();
    expect(host.textContent).not.toContain(muscriptorStrings.en.advanced);
    expect(header()).toContain(`${musicSourceStrings.en.transferStages.downloading} · ${formatSize(runtime.downloaded_bytes, 'en')} / ${formatSize(runtime.total_bytes, 'en')}`);
    expect(button(en.cancelDownload)).toBeDefined();
    download = null;
    await nextStatus();
    await act(async () => model(en.midiSize_small)!.click());
    const downloadSmall = button(page.download('MuScriptor (fast)', formatSize(5000, 'en')));
    expect(downloadSmall?.disabled).toBe(false);
    expect(host.textContent?.toLowerCase()).not.toContain(page.nonCommercial.toLowerCase());
    expect(host.textContent).not.toContain('CC BY-NC 4.0');
    await act(async () => downloadSmall!.click());
    expect(install).toHaveBeenLastCalledWith('small');
    await nextStatus();
    expectProgress('MuScriptor (fast)', weights);

    weightsInstalled = true;
    download = { ...runtime, downloaded_bytes: 0, total_bytes: 0, waiting_for_runtime: true };
    await nextStatus();
    const waitingLabel = `MuScriptor (fast) · ${en.midiStage_waiting_for_runtime}`;
    expect(header()).toContain(waitingLabel);
    expect(host.querySelector(`[role="progressbar"][aria-label="${waitingLabel}"]`)?.getAttribute('aria-valuenow')).toBeNull();

    download = runtime;
    await nextStatus();
    expectProgress('MuScriptor (fast)', runtime);
    const large = model(en.midiSize_large);
    await act(async () => large!.click());
    expect(large?.getAttribute('aria-checked')).toBe('true');
    expectProgress('MuScriptor (fast)', runtime);
    expect(large?.textContent).not.toContain(page.needsDownload(formatSize(7000, 'en')));

    await act(async () => button(en.cancelDownload)!.click());
    expect(cancel).toHaveBeenCalledOnce();
    await nextStatus();
    expect(header()).toContain(page.needsDownload(formatSize(7000, 'en')));
    expect(button(en.cancelDownload)).toBeUndefined();

    await act(async () => button(page.download('MuScriptor (best)', formatSize(7000, 'en')))!.click());
    expect(install).toHaveBeenLastCalledWith('large');
    await nextStatus();
    expectProgress('MuScriptor (best)', { ...weights, downloaded_bytes: 0 });
    download = { ...weights, model_id: 'large', done: true, error: 'not enough disk space' };
    await nextStatus();
    expect(header()).toContain(page.needsDownload(formatSize(7000, 'en')));
    await act(async () => button(errorNoteStrings.en.details)!.click());
    expect(host.textContent).toContain('not enough disk space');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('shows download percentage for a transcription only when the transfer identifies its model', async () => {
  const songId = 'downloading-track';
  const run = { song_id: songId, title: 'Downloading track', size: 'small', stage: 'downloading',
    chunks_done: 0, chunks_total: 0, notes: 0, started_ms: 1000, done: false,
    error: null, file: null, progress: 0, batch: null };
  const transfer = { asset_id: 'set', scope: 'midi', downloaded_bytes: 250, total_bytes: 1000, done: false, error: null };
  let download: typeof transfer & { model_id?: string } = transfer;
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ runtime_build: 'cpu', tool_installed: false,
      sizes: [{ id: 'small', bytes: 1000, installed: false, missing_bytes: 1000 }], default_size: 'small', download, run });
    return new Response(null, { status: 404 });
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const progress = () => host.querySelector(`[role="progressbar"][aria-label="${en.midiStage_downloading}"]`);
  try {
    localStorage.setItem('language', 'en');
    await act(async () => root.render(<I18nProvider><MidiTool songId={songId} songTitle={run.title} /></I18nProvider>));
    expect(progress()).not.toBeNull();
    expect(progress()?.getAttribute('aria-valuenow')).toBeNull();

    download = { ...transfer, model_id: 'large' };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(progress()?.getAttribute('aria-valuenow')).toBeNull();

    download = { ...transfer, model_id: 'small' };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(progress()?.getAttribute('aria-valuenow')).toBe('25');

    download = { ...download, asset_id: 'audio.cpp', downloaded_bytes: 500 };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(progress()?.getAttribute('aria-valuenow')).toBe('50');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('loads the finished MIDI even when the in-flight status response was stale', async () => {
  const songId = 'quick-track';
  const active = { song_id: songId, title: 'Quick track', size: 'medium', stage: 'transcribing',
    chunks_done: 0, chunks_total: 1, notes: 0, started_ms: 1000, elapsed_ms: 1,
    done: false, error: null, file: null, progress: 0, batch: null };
  const notes = [{ pitch: 60, start: 299, end: 300, instrument: 'piano' }];
  const finished = { ...active, stage: 'done', done: true, chunks_done: 1, notes: notes.length, progress: 1, file: 'quick-track.mid' };
  let run: typeof active | typeof finished | null = null;
  const pending: { releaseStatus?: () => void; acceptTranscription?: () => void } = {};
  let midiReads = 0;
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi/transcribe' && init?.method === 'POST') {
      run = active;
      return new Promise<Response>(resolve => { pending.acceptTranscription = () => resolve(Response.json({ started: true, song_id: songId, size: 'medium' })); });
    }
    if (url === '/v1/midi') {
      const response = Response.json({ runtime_build: 'cpu', tool_installed: true,
        sizes: [{ id: 'medium', params: 'medium', bytes: 2000, installed: true, missing_bytes: 0 }],
        default_size: 'medium', download: null, run, error: null, license: 'MuScriptor weights CC BY-NC 4.0' });
      if (run !== active) return response;
      return new Promise<Response>(resolve => { pending.releaseStatus = () => resolve(response); });
    }
    if (url === `/v1/library/songs/${songId}/midi`) {
      midiReads += 1;
      if (run === finished) return Response.json({ file: finished.file, size: 'medium', instruments: ['piano'], notes });
    }
    return new Response(null, { status: 404 });
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  const pollStatus = () => act(async () => vi.advanceTimersByTimeAsync(1000));
  try {
    localStorage.setItem('language', 'en');
    await act(async () => root.render(<I18nProvider><MidiTool songId={songId} songTitle="Quick track" /></I18nProvider>));
    expect(midiReads).toBe(1);
    await act(async () => button(en.midiStart)!.click());
    await pollStatus();
    expect(pending.releaseStatus).toBeDefined();
    await act(async () => pending.acceptTranscription!());
    run = finished;
    await act(async () => pending.releaseStatus!());
    await pollStatus();
    const canvas = host.querySelector('canvas')!;
    expect(canvas.width).toBeGreaterThan(10000);
    const roll = canvas.parentElement!;
    const player = roll.parentElement!;
    const result = player.parentElement!;
    expect(roll.classList.contains('overflow-x-auto')).toBe(true);
    expect(player.classList.contains('min-w-0')).toBe(true);
    expect(result.matches('.grid.min-w-0.grid-cols-1')).toBe(true);
    for (const label of [toolResultStrings.en.songFromNotes, midiEditorStrings.en.midiEdEdit, en.midiSave, toolsPageStrings.en.midiDelete]) {
      const action = button(label);
      expect(action?.disabled).toBe(false);
      expect(action?.closest('.flex-wrap')?.parentElement).toBe(result);
    }
    expect(midiReads).toBe(2);
    await pollStatus();
    expect(midiReads).toBe(2);
  } finally {
    await act(async () => {
      root.unmount();
      pending.releaseStatus?.();
      pending.acceptTranscription?.();
    });
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
