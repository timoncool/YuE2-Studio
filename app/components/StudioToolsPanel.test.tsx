import React, { act } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import App from '../App';
import { AuthProvider } from '../context/AuthContext';
import { I18nProvider } from '../context/I18nContext';
import { ResponsiveProvider } from '../context/ResponsiveContext';
import { toolsPageStrings } from '../i18n/toolsPage';
import { toolResultStrings } from '../i18n/toolResult';
import { en } from '../i18n/en';
import { restoreToolStrings } from '../i18n/restoreTool';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { formatSize } from '../services/fileSize';
import { libraryChanged, queryClient } from '../services/studioQueries';
import type { NativeLibrarySong } from '../types';
import { StudioToolsPanel } from './StudioToolsPanel';
import { toolDevicesFixture } from './toolDevicesFixture';

vi.mock('./NewsPage', () => ({ NewsPage: () => null }));
vi.mock('./CreatePanel', () => ({ CreatePanel: () => null }));

it('keeps the initiating separator in the header across the audio.cpp handoff and a selection change', async () => {
  const page = toolsPageStrings.en;
  const weights = { asset_id: 'htdemucs-6s', scope: 'separation', engine: 'htdemucs', downloaded_bytes: 250,
    total_bytes: 1000, done: false, error: null };
  const runtime = { ...weights, asset_id: 'set', downloaded_bytes: 1000, total_bytes: 4000 };
  let download: (Omit<typeof weights, 'error' | 'engine'> & { error: string | null; engine?: string }) | null = null;
  let engine = 'htdemucs';
  let weightsInstalled = false;
  const song: NativeLibrarySong = { id: 'stems-test', title: 'Test track', audio_path: 'test.wav', caption: '', lyrics: '',
    engine_id: 'imported-audio', created_at: '2026-01-01', updated_at: '2026-01-01' };
  const separating = { song_id: song.id, progress: 0.38, started_ms: 1000, elapsed_ms: 2000, done: false, error: null, stems: [] };
  let run: typeof separating | null = null;
  const pendingStatus: { pause: boolean; release?: () => void } = { pause: false };
  const separatorStatus = () => ({
    model: engine === 'htdemucs'
      ? { id: 'htdemucs-6s', label: 'HT-Demucs 6 stems', bytes: 1000, note: '', installed: weightsInstalled }
      : { id: 'roformer', label: 'Mel-Band RoFormer voc_fv6 (Q8_0)', bytes: 2000, note: '', installed: Boolean(run) },
    runtime_installed: Boolean(run), card: null, card_runtime_installed: false, card_missing_bytes: 0,
    missing_bytes: engine === 'htdemucs' ? 4000 + (weightsInstalled ? 0 : 1000) : 5000,
    ready: Boolean(run), engines: { htdemucs: { ready: false }, roformer: { ready: Boolean(run) } }, engine,
    stems: engine === 'htdemucs' ? ['vocals', 'bass', 'drums', 'other', 'guitar', 'piano'] : ['vocals', 'instrumental'],
    download, settings: { engine, stems: ['vocals'], runtime: 'cpu' }, run,
  });
  const cancel = vi.fn(() => {
    download = { ...runtime, done: true, error: 'cancelled' };
    return Response.json({ cancelled: true });
  });
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([song]);
    if (url === `/v1/library/songs/${song.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/separation/status') {
      const response = Response.json(separatorStatus());
      if (!pendingStatus.pause) return response;
      pendingStatus.pause = false;
      return new Promise<Response>(resolve => { pendingStatus.release = () => resolve(response); });
    }
    if (url === '/v1/separation/install' && init?.method === 'POST') {
      download = weights;
      return Response.json({ started: true });
    }
    if (url === '/v1/separation/settings' && init?.method === 'PUT') {
      engine = JSON.parse(String(init.body)).engine;
      return Response.json(separatorStatus().settings);
    }
    if (url === '/v1/separation/runtime/cancel' && init?.method === 'POST') return cancel();
    return new Response(null, { status: 404 });
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  const header = () => [...host.querySelectorAll('section > header')].find(item => item.querySelector('h2')?.textContent === en.stemsTitle);
  const expectProgress = (progress: typeof weights) => {
    expect(header()?.textContent).toContain(page.downloading('HT-Demucs 6 stems', formatSize(progress.downloaded_bytes, 'en'), formatSize(progress.total_bytes, 'en')));
  };
  const { engine: _, ...directWeights } = weights;
  try {
    localStorage.setItem('language', 'en');
    await act(async () => root.render(<QueryClientProvider client={queryClient}><I18nProvider>
      <StudioToolsPanel initialTool="stems" initialSongId={song.id} />
    </I18nProvider></QueryClientProvider>));
    download = directWeights;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expectProgress(weights);
    download = null;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => button(page.download('HT-Demucs 6 stems', formatSize(5000, 'en')))!.click());
    expectProgress(weights);

    weightsInstalled = true;
    download = runtime;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expectProgress(runtime);
    expect(header()?.textContent).not.toContain(page.unavailable);

    const modelCards = host.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${page.model}"] [role="radio"]`);
    const [htdemucs, roformer] = modelCards;
    htdemucs.focus();
    pendingStatus.pause = true;
    await act(async () => {
      htdemucs.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(roformer);
    expect(roformer.getAttribute('aria-disabled')).toBe('true');
    expect(Array.from(modelCards, card => card.tabIndex)).toEqual([0, -1]);
    await act(async () => pendingStatus.release!());
    expect(roformer?.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(roformer);
    expect(Array.from(modelCards, card => card.tabIndex)).toEqual([-1, 0]);
    expectProgress(runtime);
    expect(header()?.textContent).not.toContain('RoFormer');

    pendingStatus.pause = true;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(pendingStatus.release).toBeDefined();
    await act(async () => button(en.cancelDownload)!.click());
    expect(cancel).toHaveBeenCalledOnce();
    await act(async () => pendingStatus.release!());
    expect(header()?.textContent).toContain(page.needsDownload(formatSize(5000, 'en')));
    expect(button(en.cancelDownload)).toBeUndefined();

    run = separating;
    download = runtime;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expectProgress(runtime);
    expect(button(en.cancelDownload)).toBeDefined();
    const runProgress = host.querySelector(`[role="progressbar"][aria-label="${en.stemsRunning}"]`);
    expect(runProgress?.getAttribute('aria-valuenow')).toBe('38');
  } finally {
    await act(async () => {
      pendingStatus.release?.();
      root.unmount();
    });
    host.remove();
    queryClient.clear();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('restores each Recognise entry’s last picked track and transcript with Back and Forward', async () => {
  const tracks = ['First recording', 'Second recording'].map((title, index): NativeLibrarySong => ({
    id: `recognise-history-${index}`,
    title,
    audio_path: `recording-${index}.wav`,
    caption: '',
    lyrics: '',
    engine_id: 'imported-audio',
    created_at: '2026-01-01',
    updated_at: '2026-01-01',
  }));
  const [first, second] = tracks;
  const recognise = vi.fn((id: string) => Response.json({ text: `Transcript for ${id}`, source: id === first.id ? 'mix' : 'vocals' }));
  const mixNotice = (track: typeof first) => expect(host.textContent?.includes(toolResultStrings.en.heardFromMix)).toBe(track === first);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json(tracks);
    if (url === '/v1/library/playlists') return Response.json([]);
    if (url === '/v1/music/jobs' || url === '/v1/music/jobs/ended') return Response.json([]);
    if (url === '/setup/status') return Response.json({ ready: true, engine_ready: true });
    if (url === '/setup/update') return Response.json({ plan: { show: false, added: [], updated: [] } });
    if (url.startsWith('/v1/hub/state?')) return Response.json({ items: [], telemetry: { acknowledged: true } });
    if (url === '/v1/mic') return Response.json({ recording: false, devices: [] });
    if (url === '/v1/karaoke/status') return Response.json({ provider: 'whisper' });
    if (url === '/v1/separation/status') return Response.json({ ready: true, model: { installed: true } });
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/lyrics/recognise') return recognise(JSON.parse(String(init?.body)).song_id);
    return Response.json({});
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const originalUrl = window.location.href;
  const originalState = window.history.state;
  const trackInput = () => host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${toolsPageStrings.en.track}"]`);
  const recogniseButton = () => [...host.querySelectorAll<HTMLButtonElement>('main button')]
    .find(button => button.textContent?.trim() === toolsPageStrings.en.recognise);
  const pick = async (track: typeof first) => {
    const entryCount = window.history.length;
    await act(async () => trackInput()!.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(item => item.textContent?.startsWith(track.title));
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(window.history.length).toBe(entryCount);
    const button = recogniseButton();
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
    expect(host.querySelector('textarea')?.value).toBe(`Transcript for ${track.id}`);
    mixNotice(track);
  };
  const traverse = (direction: 'back' | 'forward') => act(async () => {
    const popped = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }));
    window.history[direction]();
    await popped;
  });
  const expectTrack = (track: typeof first) => {
    expect(trackInput()?.value).toBe(track.title);
    expect(host.querySelector('textarea')?.value).toBe(`Transcript for ${track.id}`);
    mixNotice(track);
  };

  try {
    localStorage.setItem('language', 'en');
    localStorage.setItem('studio.soundSource.tools-track', 'library');
    window.history.pushState({ toolsSongId: first.id, recogniseSongId: first.id }, '', '/tools/recognise');
    await act(async () => root.render(<AuthProvider><ResponsiveProvider><App /></ResponsiveProvider></AuthProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await pick(second);

    await act(async () => host.querySelector<HTMLButtonElement>('button[title="Search"]')!.click());
    expect(window.location.pathname).toBe('/search');
    await traverse('back');
    expectTrack(second);

    await act(async () => window.dispatchEvent(new CustomEvent('yue:open-stems', {
      detail: { songId: second.id, tool: 'recognise' },
    })));
    await pick(first);
    await traverse('back');
    expectTrack(second);
    await traverse('forward');
    expectTrack(first);
    expect(recognise.mock.calls).toEqual([[second.id], [first.id]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    window.history.replaceState(originalState, '', originalUrl);
    localStorage.removeItem('language');
    localStorage.removeItem('studio.soundSource.tools-track');
    vi.unstubAllGlobals();
  }
});

it.each(['after lookup', 'during lookup', 'cached replacement', 'file restoration', 'stem of file restoration'] as const)(
  'checks Restore availability and replacement status: %s', async scenario => {
  const track: NativeLibrarySong = {
    id: 'restored-from-bin', title: 'Returned from Bin', audio_path: 'restored.wav',
    caption: '', lyrics: '', engine_id: 'imported-audio', created_at: '2026-01-01', updated_at: '2026-01-01',
  };
  let finishFirstLookup!: () => void;
  const firstLookup = new Promise<void>(resolve => { finishFirstLookup = resolve; });
  const fileRestoration = { ...track, id: 'file-restoration', metadata: { derived: { tool: 'restore', from_file: 'raw.wav' } } };
  const stem = { ...track, id: 'stem', metadata: { derived: { tool: 'stems', from: fileRestoration.id, settings: { stem: 'vocals' } } } };
  const replacement = { ...track, id: 'replacement', metadata: { derived: { tool: 'restore', from: track.id } } };
  const selectedId = scenario === 'file restoration' ? fileRestoration.id : scenario === 'stem of file restoration' ? stem.id : track.id;
  let library = scenario === 'cached replacement' ? [track, replacement]
    : scenario === 'file restoration' || scenario === 'stem of file restoration' ? [fileRestoration, stem] : [];
  let listReads = 0;
  const start = vi.fn((_request: RequestInit | undefined) => Response.json({}));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') {
      listReads++;
      const tracks = library;
      await firstLookup;
      return Response.json(tracks);
    }
    if (url === '/v1/restore') return Response.json({
      model: { id: 'apollo', label: 'Apollo', bytes: 1, note: '', installed: true },
      runtime_installed: true, ready: true, missing_bytes: 0, error: null, download: null, run: null,
    });
    if (url === '/v1/restore/start') return start(init);
    if (url === '/v1/separation/status') return Response.json({ ready: true, model: { installed: true } });
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    return Response.json({});
  });

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const restoreButton = () => [...host.querySelectorAll<HTMLButtonElement>('main button')]
    .find(button => button.textContent?.trim() === en.restoreStart);
  const trackInput = () => host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${toolsPageStrings.en.track}"]`);
  const until = (assertion: () => void) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assertion();
  }, { timeout: 2500 });

  try {
    localStorage.setItem('language', 'en');
    localStorage.setItem('studio.soundSource.tools-track', 'library');
    if (scenario === 'cached replacement') queryClient.setQueryData(['library', 'songs'], [mapNativeLibrarySong(track)]);
    await act(async () => root.render(<QueryClientProvider client={queryClient}><I18nProvider>
      <StudioToolsPanel initialSongId={selectedId} initialTool="restore" />
    </I18nProvider></QueryClientProvider>));
    expect(host.textContent).toContain(en.loadingSong);
    expect(restoreButton()?.disabled).toBe(true);

    if (scenario === 'cached replacement') {
      expect(trackInput()?.value).toBe(track.title);
      await act(async () => finishFirstLookup());
      const restoreAgain = () => [...host.querySelectorAll<HTMLButtonElement>('main button')]
        .find(button => button.textContent?.trim() === en.restoreAgain);
      await until(() => expect(restoreAgain()?.disabled).toBe(false));
      await act(async () => restoreAgain()!.click());
      expect(document.body.textContent).toContain(en.restoreReplaceTitle);
      expect(start).not.toHaveBeenCalled();
      return;
    }
    if (scenario === 'file restoration' || scenario === 'stem of file restoration') {
      await act(async () => finishFirstLookup());
      if (scenario === 'file restoration') {
        await until(() => expect(host.textContent).toContain(en.restoreOfRestored));
        expect(restoreButton()?.disabled).toBe(true);
      } else {
        await until(() => expect(restoreButton()?.disabled).toBe(false));
        expect(host.textContent).toContain(restoreToolStrings.en.stemText);
        expect(host.textContent).not.toContain(restoreToolStrings.en.chooseSource);
      }
      return;
    }

    if (scenario === 'after lookup') {
      await act(async () => finishFirstLookup());
      await until(() => {
        expect(host.textContent).toContain(en.songNotFound);
        expect(restoreButton()?.disabled).toBe(true);
      });
    }
    if (scenario === 'during lookup') {
      const initialReads = listReads;
      await act(async () => libraryChanged());
      expect(listReads).toBeGreaterThan(initialReads);
      const replacementReads = listReads;
      library = [track];
      await act(async () => libraryChanged());
      expect(listReads).toBeGreaterThan(replacementReads);
      await act(async () => finishFirstLookup());
    } else {
      library = [track];
      await act(async () => window.dispatchEvent(new Event('yue:library-changed')));
    }
    await until(() => {
      expect(trackInput()?.value).toBe(track.title);
      expect(host.textContent).not.toContain(en.songNotFound);
      expect(restoreButton()?.disabled).toBe(false);
    });
    await act(async () => restoreButton()!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'POST', body: JSON.stringify({ song_id: track.id }),
    }));
  } finally {
    finishFirstLookup();
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
    localStorage.removeItem('language');
    localStorage.removeItem('studio.soundSource.tools-track');
    vi.unstubAllGlobals();
  }
});
