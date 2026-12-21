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
import { useGenerations } from '../services/generations';
import { mapNativeLibrarySong, renameNativeSong } from '../services/nativeLibrary';
import { formatSize } from '../services/fileSize';
import { DEFORMER_STEMS } from '../services/separationStems';
import { libraryChanged, librarySongsNow, queryClient, saveGenerationSongNote, updateLibrarySongs, useLibrarySongs } from '../services/studioQueries';
import { derivedBy } from '../services/toolsSong';
import type { NativeLibrarySong, YueJob } from '../types';
import type { RestoreRun, RestoreStatus } from './RestoreTool';
import { StudioToolsPanel } from './StudioToolsPanel';
import { toolDevicesFixture } from './toolDevicesFixture';

vi.mock('./NewsPage', () => ({ NewsPage: () => null }));
vi.mock('./CreatePanel', () => ({ CreatePanel: () => null }));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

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

it.each([false, true])('lets the user replace a removed separator (model included: %s)', async withModel => {
  const panel = restorePanel();
  const page = toolsPageStrings.en;
  const engines = { htdemucs: { ready: true }, roformer: { ready: false }, deformer_s: { ready: true } };
  let settings = { engine: 'deformer_m', runtime: 'cpu', stems: ['vocals'], overlap_seconds: 0, num_overlap: 2 };
  const save = vi.fn((body: typeof settings) => {
    settings = body;
    return Response.json(settings);
  });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') {
      if (settings.engine === 'deformer_s') return Response.json({
        ...separationReady, engines, engine: settings.engine, settings, stems: DEFORMER_STEMS,
        model: { id: settings.engine, label: 'DeFormer S', installed: true, bytes: 100, note: '' },
      });
      return Response.json({
        engine: settings.engine, settings, engines, error: 'Choose another separator.', stems: ['vocals'],
        ready: false, assets: [], runtime_installed: false, download: null, run: null,
        model: withModel ? { id: settings.engine, label: 'DeFormer M', installed: false, bytes: 0, note: '' } : undefined,
      });
    }
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(panel.host.textContent).toContain(page.unavailable);
    expect(panel.host.textContent).toContain('DeFormer M');
    expect(panel.host.textContent).not.toContain('Choose another separator.');
    expect(panel.host.textContent).not.toContain(en.updateWhyAudiocppServer);
    expect(panel.button(en.download)).toBeUndefined();
    expect(panel.button(en.stemsStart)).toBeUndefined();
    expect(save).not.toHaveBeenCalled();
    const cards = [...panel.host.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${page.model}"] [role="radio"]`)];
    expect(cards).toHaveLength(3);
    expect(cards.some(card => card.getAttribute('aria-checked') === 'true')).toBe(false);
    const next = { ...settings, engine: 'deformer_s' };
    await act(async () => cards.find(card => card.textContent?.includes('DeFormer S'))!.click());
    expect(save).toHaveBeenCalledExactlyOnceWith(next);
    expect(panel.host.textContent).not.toContain(page.unavailable);
    expect(panel.button(en.stemsStart)?.disabled).toBe(false);
  } finally {
    await panel.close();
  }
});

it('offers only DeFormer variants with boolean readiness and keeps legacy settings intact', async () => {
  const panel = restorePanel();
  const page = toolsPageStrings.en;
  let engines: Record<string, unknown> | undefined;
  let settings = separationReady.settings;
  const save = vi.fn((body: typeof settings) => {
    settings = body;
    return Response.json(settings);
  });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return Response.json({ ...separationReady, engines, engine: settings.engine, settings });
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const cards = () => [...panel.host.querySelectorAll<HTMLButtonElement>(`[role="radiogroup"][aria-label="${page.model}"] [role="radio"]`)];
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(cards()).toHaveLength(2);
    expect(panel.host.textContent).not.toContain(page.sepOverlap);
    await act(async () => cards()[0].click());
    expect(save).toHaveBeenCalledExactlyOnceWith({ engine: 'htdemucs', stems: ['vocals'], runtime: 'cpu' });
    expect(panel.host.querySelector('[role="spinbutton"]')).toBeNull();

    engines = { deformer_s: { ready: 'false' }, deformer_m: null, bs_roformer_sw: { ready: 'true' } };
    await panel.tick(1000);
    expect(cards()).toHaveLength(2);
    engines = { deformer_s: { ready: false }, deformer_m: {} };
    await panel.tick(1000);
    expect(cards()).toHaveLength(3);
    expect(cards()[2].textContent).toContain('DeFormer S');
    engines = { deformer_m: { ready: true } };
    await panel.tick(1000);
    expect(cards()).toHaveLength(3);
    expect(cards()[2].textContent).toContain('DeFormer M');
  } finally {
    await panel.close();
  }
});

it('keeps BS-RoFormer-SW distinct during installation and shares channel choices only with HT-Demucs', async () => {
  const panel = restorePanel();
  const page = toolsPageStrings.en;
  const name = 'BS-RoFormer-SW';
  const six = ['bass', 'drums', 'other', 'vocals', 'guitar', 'piano'];
  const channels = { htdemucs: six, bs_roformer_sw: six, roformer: ['vocals', 'instrumental'], deformer_s: DEFORMER_STEMS };
  type Settings = { engine: keyof typeof channels; stems: string[]; runtime: string; overlap_seconds: number };
  const initial: Settings = { engine: 'htdemucs', stems: ['guitar'], runtime: 'auto', overlap_seconds: 1.2 };
  let settings = initial;
  const save = vi.fn((body: Settings) => {
    settings = { ...body, stems: body.stems.length ? body.stems : [...channels[body.engine]] };
    return Response.json(settings);
  });
  let installed = false;
  const transfer = { engine: 'bs_roformer_sw', asset_id: 'set', downloaded_bytes: 100, total_bytes: 400, done: false };
  let download: typeof transfer | null = null;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') {
      const { engine } = settings;
      const ready = engine !== 'bs_roformer_sw' || installed;
      return Response.json({
        ...separationReady, engine, settings, ready, download, stems: channels[engine],
        engines: { htdemucs: { ready: true }, bs_roformer_sw: { ready: installed }, roformer: { ready: true }, deformer_s: { ready: true } },
        model: { ...separationReady.model, id: engine, label: engine === 'bs_roformer_sw' ? name : 'Other separator', installed: ready },
        missing_bytes: ready ? 0 : 400,
      });
    }
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === '/v1/separation/install' && init?.method === 'POST') {
      download = transfer;
      return Response.json({ started: true });
    }
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const card = (label: string) => [...panel.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find(button => button.textContent?.startsWith(label))!;
  const choose = async (label: string, engine: Settings['engine'], stems: string[]) => {
    await act(async () => card(label).click());
    expect(save).toHaveBeenLastCalledWith({ ...initial, engine, stems });
    expect(card(label).getAttribute('aria-checked')).toBe('true');
  };
  const boxes = () => [...panel.host.querySelectorAll('main [role="checkbox"]')];
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(card(name).textContent).toContain(page.sepSix);
    expect(card(name).textContent).toContain(page.needsDownloadShort);
    expect(card(page.sepVocal).textContent).toContain(page.modelInstalled);
    expect(card(page.sepSix).textContent).toContain(page.modelInstalled);
    await choose(name, 'bs_roformer_sw', ['guitar']);
    expect(boxes().map(box => box.textContent)).toEqual(['Bass', 'Drums', en.stem_other, 'Vocals', 'Guitar', 'Piano']);
    expect(panel.host.textContent).toContain(`${page.sepSix}: ${boxes().map(box => box.textContent).join(', ')}`);
    expect(panel.host.textContent).not.toContain(en.stemsHint);
    await act(async () => panel.button(page.download(name, formatSize(400, 'en')))!.click());
    await choose(page.sepSix, 'htdemucs', ['guitar']);
    expect(panel.host.querySelector('main section > header')?.textContent)
      .toContain(page.downloading(name, formatSize(100, 'en'), formatSize(400, 'en')));
    installed = true;
    download = null;
    await panel.tick(1000);
    expect(card(name).textContent).toContain(page.modelInstalled);
    await choose(name, 'bs_roformer_sw', ['guitar']);
    expect(panel.button(en.stemsStart)?.disabled).toBe(false);
    await choose(page.sepVocal, 'roformer', []);
    expect(boxes()).toHaveLength(2);
    await choose(name, 'bs_roformer_sw', []);
    expect(boxes()).toHaveLength(6);
    expect(boxes().every(box => box.getAttribute('aria-checked') === 'true')).toBe(true);
    await choose('DeFormer S', 'deformer_s', []);
    await choose(name, 'bs_roformer_sw', []);
    expect(panel.host.querySelector('[role="spinbutton"]')).toBeNull();
    expect(panel.host.textContent).not.toContain(page.sepOverlap);
    await choose('DeFormer S', 'deformer_s', []);
    expect(panel.host.querySelector<HTMLInputElement>('[role="spinbutton"]')?.value).toBe('1.2');
  } finally {
    await panel.close();
  }
});

it('only offers supported SW overlap counts and waits for status before unlocking the profiles', async () => {
  const panel = restorePanel();
  const initial = { engine: 'bs_roformer_sw', runtime: 'cpu', stems: ['guitar'], overlap_seconds: 0 };
  let settings: typeof initial & { num_overlap?: unknown } = initial;
  const status = () => Response.json({
    ...separationReady, settings, engine: settings.engine,
    engines: { bs_roformer_sw: { ready: true }, deformer_s: { ready: true } },
    stems: settings.engine === 'deformer_s' ? DEFORMER_STEMS : ['guitar', 'vocals'],
  });
  const read = vi.fn(async () => status());
  let finishPut!: (response: Response) => void;
  const put = new Promise<Response>(resolve => { finishPut = resolve; });
  const save = vi.fn(async (body: typeof settings) => {
    settings = body;
    return Response.json(settings);
  }).mockReturnValueOnce(put);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return read();
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const profiles = () => [...panel.host.querySelectorAll<HTMLButtonElement>(
    '[role="radiogroup"][aria-label="Segment overlap"] [role="radio"]')];
  const selected = () => profiles().find(button => button.getAttribute('aria-checked') === 'true')?.textContent;
  const card = (name: string) => [...panel.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find(button => button.textContent?.startsWith(name))!;
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(profiles()).toHaveLength(0);
    for (const num_overlap of [null, '2', 0, 1.5, 3, 16]) {
      settings = { ...initial, num_overlap };
      await panel.tick(1000);
      expect(profiles()).toHaveLength(0);
    }
    settings = { ...initial, num_overlap: 2 };
    await panel.tick(1000);
    expect(profiles().map(button => button.textContent)).toEqual(['1×', '2×', '4×', '8×']);
    expect(selected()).toBe('2×');
    expect(panel.host.querySelector('[role="spinbutton"]')).toBeNull();
    await act(async () => profiles()[1].click());
    expect(save).not.toHaveBeenCalled();
    await act(async () => profiles()[2].click());
    const edited = { ...initial, num_overlap: 4 };
    expect(save).toHaveBeenCalledExactlyOnceWith(edited);
    expect(profiles().every(button => button.disabled)).toBe(true);
    expect(selected()).toBe('2×');
    expect(panel.button('Guitar')!.disabled).toBe(true);
    await act(async () => profiles()[3].click());

    let finishRead!: (response: Response) => void;
    read.mockClear().mockReturnValueOnce(new Promise<Response>(resolve => { finishRead = resolve; }));
    await act(async () => finishPut(Response.json(edited)));
    expect(read).toHaveBeenCalledOnce();
    expect(selected()).toBe('2×');
    expect(profiles().every(button => button.disabled)).toBe(true);
    await act(async () => profiles()[0].click());
    expect(save).toHaveBeenCalledOnce();
    settings = edited;
    await act(async () => finishRead(status()));
    expect(selected()).toBe('4×');
    expect(profiles().every(button => !button.disabled)).toBe(true);

    await act(async () => card('DeFormer S').click());
    expect(save).toHaveBeenLastCalledWith({ ...edited, engine: 'deformer_s', stems: [] });
    expect(profiles()).toHaveLength(0);
    expect(panel.host.querySelector<HTMLInputElement>('[role="spinbutton"]')?.value).toBe('0.0');
    await act(async () => card('BS-RoFormer-SW').click());
    expect(save).toHaveBeenLastCalledWith({ ...edited, stems: [] });
    expect(selected()).toBe('4×');
    expect(panel.host.querySelector('[role="spinbutton"]')).toBeNull();
  } finally {
    await panel.close();
  }
});

it('keeps the twelve-stem selection, committed overlap and initiating DeFormer across model changes', async () => {
  const panel = restorePanel();
  const page = toolsPageStrings.en;
  const channels = {
    htdemucs: ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
    roformer: ['vocals', 'instrumental'],
    deformer_s: DEFORMER_STEMS,
    deformer_m: DEFORMER_STEMS,
  };
  type Settings = { engine: keyof typeof channels; runtime: string; stems: string[]; overlap_seconds?: number };
  let settings: Settings = { engine: 'htdemucs', runtime: 'cpu', stems: ['guitar'] };
  const save = vi.fn((body: Settings) => {
    settings = { ...body, stems: body.stems.length ? body.stems : [...channels[body.engine]] };
    return Response.json(settings);
  });
  const transfer = { engine: 'deformer_s', asset_id: 'set', downloaded_bytes: 100, total_bytes: 400, done: false };
  let download: typeof transfer | null = null;
  let pausePoll = false;
  let releasePoll!: () => void;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') {
      const { engine } = settings;
      const ready = engine !== 'deformer_s';
      const response = Response.json({
        ...separationReady, engine, settings, stems: channels[engine], download, ready,
        engines: { htdemucs: { ready: true }, roformer: { ready: true }, deformer_s: { ready: false }, deformer_m: { ready: true } },
        model: { ...separationReady.model, label: ready ? 'Installed separator' : 'DeFormer S', installed: ready },
        missing_bytes: ready ? 0 : 400,
      });
      if (!pausePoll) return response;
      pausePoll = false;
      return new Promise<Response>(resolve => { releasePoll = () => resolve(response); });
    }
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === '/v1/separation/install' && init?.method === 'POST') {
      download = transfer;
      return Response.json({ started: true });
    }
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const card = (name: string) => [...panel.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find(button => button.textContent?.startsWith(name))!;
  const overlap = () => panel.host.querySelector<HTMLInputElement>(`[role="spinbutton"][aria-label="${page.sepOverlap}"]`);
  const typeOverlap = async (text: string) => {
    const input = overlap()!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(card('DeFormer S').textContent).toContain(page.sepSmallHint);
    expect(card('DeFormer S').textContent).toContain(page.needsDownloadShort);
    expect(card('DeFormer M').textContent).toContain(page.sepMediumHint);
    expect(card('DeFormer M').textContent).toContain(page.modelInstalled);
    await act(async () => card('DeFormer S').click());
    expect(save).toHaveBeenCalledExactlyOnceWith({ engine: 'deformer_s', runtime: 'cpu', stems: [] });
    expect(panel.host.textContent).not.toContain(en.stemsHint);
    const stems = [...panel.host.querySelectorAll<HTMLButtonElement>('main [role="checkbox"]')];
    expect(stems.map(button => button.textContent)).toEqual([
      'Drums', 'Bass', 'Vocals', 'Piano', 'Acoustic guitar', 'Electric guitar',
      'Wind instruments', 'Pitched percussion', 'Keyboards', 'Sitar', 'Sound effects', 'Strings',
    ]);
    expect(stems.every(button => button.getAttribute('aria-checked') === 'true')).toBe(true);
    await act(async () => stems[4].click());
    const subset = DEFORMER_STEMS.filter(stem => stem !== 'ac_guitar');
    const small = { engine: 'deformer_s', runtime: 'cpu', stems: subset };
    expect(save).toHaveBeenLastCalledWith(small);
    expect(overlap()?.value).toBe('2.0');
    await typeOverlap('0');
    expect(save).toHaveBeenCalledTimes(2);
    await act(async () => overlap()!.blur());
    expect(save).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenLastCalledWith({ ...small, overlap_seconds: 0 });
    expect(overlap()?.value).toBe('0.0');

    await act(async () => panel.button(page.download('DeFormer S', formatSize(400, 'en')))!.click());
    await act(async () => card('DeFormer M').click());
    const medium = { ...small, engine: 'deformer_m', overlap_seconds: 0 };
    expect(save).toHaveBeenLastCalledWith(medium);
    expect(card('DeFormer M').getAttribute('aria-checked')).toBe('true');
    expect(stems[4].getAttribute('aria-checked')).toBe('false');
    expect(stems[5].getAttribute('aria-checked')).toBe('true');
    expect(panel.host.querySelector('main section > header')?.textContent)
      .toContain(page.downloading('DeFormer S', formatSize(100, 'en'), formatSize(400, 'en')));

    pausePoll = true;
    await panel.tick(1000);
    await typeOverlap('4');
    await typeOverlap('4.5');
    expect(save).toHaveBeenCalledTimes(4);
    await act(async () => overlap()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(save).toHaveBeenCalledTimes(5);
    expect(save).toHaveBeenLastCalledWith({ ...medium, overlap_seconds: 3.9 });
    await act(async () => releasePoll());
    expect(overlap()?.value).toBe('3.9');
    await act(async () => card(page.sepVocal).click());
    expect(save).toHaveBeenLastCalledWith({ ...medium, engine: 'roformer', stems: [], overlap_seconds: 3.9 });
    expect(overlap()).toBeNull();
    expect(panel.host.textContent).not.toContain(page.sepOverlap);
  } finally {
    await panel.close();
  }
});

it.each([false, true])('locks DeFormer settings through device save and refresh (remount: %s)', async remount => {
  const panel = restorePanel();
  const settings = { engine: 'deformer_s', runtime: 'auto', stems: ['ac_guitar'], overlap_seconds: 2 };
  const status = {
    ...separationReady, engine: settings.engine, engines: { deformer_s: { ready: true } },
    stems: DEFORMER_STEMS, settings,
  };
  let finishDeviceSave!: (response: Response) => void;
  const deviceSave = new Promise<Response>(resolve => { finishDeviceSave = resolve; });
  let finishRefresh!: (response: Response) => void;
  const refresh = new Promise<Response>(resolve => { finishRefresh = resolve; });
  let deviceSaved = false;
  const saveSettings = vi.fn((body: typeof settings) => {
    status.settings = body;
    return Response.json(body);
  });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return deviceSaved ? refresh : Response.json(status);
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return saveSettings(JSON.parse(String(init.body)));
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/tools/devices/stems' && init?.method === 'PUT') {
      const response = await deviceSave;
      deviceSaved = true;
      return response;
    }
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    const overlap = () => panel.host.querySelector<HTMLInputElement>(`[role="spinbutton"][aria-label="${toolsPageStrings.en.sepOverlap}"]`)!;
    const stem = () => panel.button('Acoustic guitar')!;
    const nudge = () => act(async () => {
      overlap().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(overlap().disabled).toBe(false);
    expect(stem().disabled).toBe(false);
    await act(async () => panel.button(en.separationRuntimeCpu)!.click());
    if (remount) {
      await panel.open(undefined, false);
      await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    }
    await panel.tick(1000);
    expect(overlap().disabled).toBe(true);
    expect(stem().disabled).toBe(true);
    await nudge();
    expect(saveSettings).not.toHaveBeenCalled();

    await act(async () => finishDeviceSave(Response.json({ tools: { stems: { ...toolDevicesFixture.tools.stems, device: 'cpu' } } })));
    expect(deviceSaved).toBe(true);
    expect(overlap().disabled).toBe(true);
    expect(stem().disabled).toBe(true);
    await nudge();
    expect(saveSettings).not.toHaveBeenCalled();

    status.settings = { ...settings, runtime: 'cpu' };
    deviceSaved = false;
    await act(async () => finishRefresh(Response.json(status)));
    expect(overlap().disabled).toBe(false);
    expect(stem().disabled).toBe(false);
    await nudge();
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith({ ...settings, runtime: 'cpu', overlap_seconds: 2.1 });
  } finally {
    await panel.close();
  }
});

it.each(['saved', 'rejected'])('waits for fresh settings after a DeFormer PUT across remounts: %s', async outcome => {
  const panel = restorePanel();
  const initial = { engine: 'deformer_s', runtime: 'auto', stems: ['ac_guitar'], overlap_seconds: 2 };
  const edited = { ...initial, overlap_seconds: 0 };
  const status = {
    ...separationReady, engine: initial.engine, settings: initial, stems: DEFORMER_STEMS,
    engines: { deformer_s: { ready: true }, deformer_m: { ready: true } },
  };
  let finishPut!: (response: Response) => void;
  const put = new Promise<Response>(resolve => { finishPut = resolve; });
  let finishRefresh!: (response: Response) => void;
  const refresh = new Promise<Response>(resolve => { finishRefresh = resolve; });
  const read = vi.fn(async () => Response.json(status));
  const save = vi.fn(async (body: typeof initial) => {
    status.engine = body.engine;
    status.settings = body;
    return Response.json(body);
  }).mockReturnValueOnce(put);
  const saveDevice = vi.fn(() => Response.json(toolDevicesFixture));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return read();
    if (url === '/v1/separation/settings' && init?.method === 'PUT') return save(JSON.parse(String(init.body)));
    if (url === `/v1/library/songs/${sourceTrack.id}/stems`) return Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/tools/devices/stems' && init?.method === 'PUT') return saveDevice();
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const open = () => panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
  const overlap = () => panel.host.querySelector<HTMLInputElement>(`[role="spinbutton"][aria-label="${toolsPageStrings.en.sepOverlap}"]`)!;
  const medium = () => [...panel.host.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    .find(button => button.textContent?.startsWith('DeFormer M'))!;
  const commitZero = async () => {
    const input = overlap();
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.blur());
  };
  const expectLocked = async () => {
    expect(overlap().disabled).toBe(true);
    expect(medium().getAttribute('aria-disabled')).toBe('true');
    expect(panel.button('Acoustic guitar')!.disabled).toBe(true);
    expect(panel.button(en.separationRuntimeCpu)!.closest('fieldset')!.disabled).toBe(true);
    await act(async () => {
      medium().click();
      panel.button('Acoustic guitar')!.click();
      panel.button(en.separationRuntimeCpu)!.click();
      overlap().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(saveDevice).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledExactlyOnceWith(edited);
  };
  try {
    await open();
    await commitZero();
    await expectLocked();
    await panel.open(undefined, false);
    await open();
    expect(overlap().value).toBe('2.0');
    await expectLocked();

    read.mockClear().mockReturnValueOnce(refresh);
    if (outcome === 'saved') status.settings = edited;
    await act(async () => finishPut(outcome === 'saved' ? Response.json(edited) : new Response(null, { status: 503 })));
    expect(read).toHaveBeenCalledTimes(1);
    await expectLocked();
    if (outcome === 'rejected') {
      expect(panel.host.querySelector('[role="alert"]')).not.toBeNull();
      await act(async () => finishRefresh(new Response(null, { status: 503 })));
      await expectLocked();
      await panel.tick(1000);
      expect(overlap().disabled).toBe(false);
      await commitZero();
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenLastCalledWith(edited);
      expect(panel.host.querySelector('[role="alert"]')).toBeNull();
    } else {
      await act(async () => finishRefresh(Response.json(status)));
      expect(read).toHaveBeenCalledTimes(1);
    }
    expect(overlap().value).toBe('0.0');
    expect(panel.button(en.separationRuntimeCpu)!.closest('fieldset')!.disabled).toBe(false);
    await act(async () => medium().click());
    expect(save).toHaveBeenLastCalledWith({ ...edited, engine: 'deformer_m' });
  } finally {
    await panel.close();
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
    if (url === '/v1/separation/status') return Response.json(separationReady);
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

const sourceTrack: NativeLibrarySong = {
  id: 'original-a', title: 'Original A', audio_path: 'a.wav', caption: '', lyrics: '',
  engine_id: 'imported-audio', created_at: '2026-01-01', updated_at: '2026-01-01',
};
const secondTrack = { ...sourceTrack, id: 'track-b', title: 'New track B', audio_path: 'b.wav' };
const restoreReady: RestoreStatus = {
  model: { id: 'apollo', label: 'Apollo', bytes: 1, note: '', installed: true },
  runtime_installed: true, ready: true, missing_bytes: 0, error: null, download: null, run: null,
};
const separationReady = {
  model: { id: 'roformer', label: 'Separator', bytes: 1, installed: true, note: '' },
  runtime_installed: true, ready: true, missing_bytes: 0, engine: 'roformer',
  card: null, card_runtime_installed: false, card_missing_bytes: 0, download: null, run: null,
  stems: ['vocals'], settings: { stems: ['vocals'], runtime: 'cpu', engine: 'roformer' },
};

function LibraryReader() {
  useLibrarySongs();
  return null;
}

function restorePanel(language: 'en' | 'ru' = 'en') {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const previousPath = window.location.pathname;
  const previousTool = localStorage.getItem('yue2.tools.tool');
  localStorage.setItem('language', language);
  localStorage.setItem('studio.soundSource.tools-track', 'library');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const trackInput = () => host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${toolsPageStrings.en.track}"]`);
  const tick = (ms = 10) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  return {
    host, trackInput, tick,
    button: (label: string) => [...host.querySelectorAll<HTMLButtonElement>('main button')]
      .find(button => button.textContent?.trim() === label),
    open: async (extra?: React.ReactNode, showRestore = true) => {
      await act(async () => root.render(<QueryClientProvider client={queryClient}><I18nProvider>
        {showRestore && <StudioToolsPanel initialSongId={sourceTrack.id} initialTool="restore" />}{extra}
      </I18nProvider></QueryClientProvider>));
      await tick();
    },
    pick: async (track: NativeLibrarySong) => {
      await act(async () => trackInput()!.click());
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(item => item.textContent?.startsWith(track.title));
      expect(option).toBeDefined();
      await act(async () => option!.click());
      expect(trackInput()?.value).toBe(track.title);
    },
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      queryClient.clear();
      localStorage.removeItem('language');
      localStorage.removeItem('studio.soundSource.tools-track');
      if (previousTool === null) localStorage.removeItem('yue2.tools.tool');
      else localStorage.setItem('yue2.tools.tool', previousTool);
      window.history.replaceState(window.history.state, '', previousPath);
      vi.unstubAllGlobals();
      vi.useRealTimers();
    },
  };
}

it('saves only the selected song’s current stem revision and keeps the source selected after conflict and success', async () => {
  const panel = restorePanel();
  const path = `/v1/library/songs/${sourceTrack.id}/stems`;
  const derived = { ...secondTrack, metadata: { derived: { tool: 'stems', from: sourceTrack.id, settings: { stem: 'vocals' } } } };
  let library = [sourceTrack, derived];
  const list = vi.fn(() => Response.json(library));
  const active = { song_id: sourceTrack.id, stems: ['vocals'], revision: 'first' };
  let snapshot: { song_id?: string; stems: string[]; revision?: string } = { ...active, stems: [] };
  let running = false;
  let failed = false;
  let pending: Promise<Response> | undefined;
  const save = vi.fn((_body: unknown) => {
    const master = { ...sourceTrack, id: 'master', title: 'Saved mix' };
    library = [master, ...library];
    return Response.json(master, { status: 201 });
  }).mockImplementationOnce(() => Response.json({ error: 'revision changed' }, { status: 409 }));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return list();
    if (url === '/v1/separation/status') return Response.json({
      ...separationReady, run: running ? { song_id: sourceTrack.id, done: false, progress: 0.5, stems: [] } : null,
    });
    if (url === path) return failed ? new Response(null, { status: 503 }) : pending || Response.json(snapshot);
    if (url === `/v1/library/songs/${derived.id}/stems`) return Response.json({ ...active, song_id: derived.id });
    if (url.endsWith('/stems/master') && init?.method === 'POST') {
      return save({ url, ...JSON.parse(String(init.body)) });
    }
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const button = () => panel.button('Save mix as a new track');
  const volume = () => panel.host.querySelector<HTMLInputElement>(`input[type="range"][max="2"][aria-label$=": ${en.stem_vocals}"]`);
  const click = () => act(async () => button()!.click());
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(button()).toBeUndefined();
    for (snapshot of [
      { stems: active.stems }, { ...active, revision: ' ' }, { ...active, song_id: secondTrack.id },
      { stems: active.stems, revision: 'missing-id' },
    ]) {
      await panel.tick(1000);
      expect(volume()).not.toBeNull();
      expect(button()).toBeUndefined();
    }
    snapshot = active;
    running = true;
    await panel.tick(1000);
    expect(button()?.disabled).toBe(true);
    await click();
    running = false;
    let finish!: (response: Response) => void;
    pending = new Promise(resolve => { finish = resolve; });
    await panel.tick(1000);
    expect(button()?.disabled).toBe(true);
    await click();
    pending = undefined;
    await act(async () => finish(Response.json(active)));
    expect(button()?.disabled).toBe(false);
    failed = true;
    await panel.tick(1000);
    expect(button()?.disabled).toBe(true);
    await click();
    expect(save).not.toHaveBeenCalled();
    failed = false;
    await panel.tick(1000);
    await act(async () => {
      const input = volume()!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '0.42');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click();
    const url = `${path}/master`;
    expect(save).toHaveBeenCalledExactlyOnceWith({ url, revision: 'first', levels: { vocals: 0.42 }, pans: { vocals: 0 } });
    expect(panel.host.textContent).toContain('Could not save the mix.');
    expect(panel.trackInput()?.value).toBe(sourceTrack.title);
    const reads = list.mock.calls.length;
    snapshot = { ...active, revision: 'second' };
    await panel.tick(1000);
    expect(volume()?.value).toBe('1');
    expect(panel.host.textContent).not.toContain('Could not save the mix.');
    await click();
    expect(save).toHaveBeenLastCalledWith({ url, revision: 'second', levels: { vocals: 1 }, pans: { vocals: 0 } });
    expect(panel.host.textContent).toContain('Mix saved as a new track.');
    expect(list.mock.calls.length).toBeGreaterThan(reads);
    expect(panel.trackInput()?.value).toBe(sourceTrack.title);
    snapshot = { ...active, revision: 'third', stems: ['drums', 'bass'] };
    await panel.tick(1000);
    await click();
    expect(save).toHaveBeenLastCalledWith({ url, revision: 'third', levels: { drums: 1, bass: 1 }, pans: { drums: 0, bass: 0 } });
    await panel.pick(derived);
    expect(button()).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(3);
  } finally {
    await panel.close();
  }
});

it('keeps the old mix locked when polling overtakes the refresh after separating again', async () => {
  const panel = restorePanel();
  const path = `/v1/library/songs/${sourceTrack.id}/stems`;
  const status = vi.fn(async () => Response.json(separationReady));
  const separate = vi.fn(() => Response.json({ started: true }));
  const save = vi.fn((_body: unknown) => Response.json({ id: 'new-master' }, { status: 201 }));
  let revision = 'old';
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return status();
    if (url === path) return init?.method === 'POST' ? separate()
      : Response.json({ song_id: sourceTrack.id, stems: ['vocals'], revision });
    if (url === `${path}/master`) return save(JSON.parse(String(init?.body)));
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const button = () => panel.button('Save mix as a new track')!;
  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    expect(button().disabled).toBe(false);
    let finishRefresh!: (response: Response) => void;
    let finishPoll!: (response: Response) => void;
    status.mockClear()
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishRefresh = resolve; }))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishPoll = resolve; }));
    await act(async () => panel.button(en.stemsAgain)!.click());
    const confirm = [...document.querySelectorAll('button')].find(item => item.textContent?.trim() === en.replaceStemsConfirm);
    await act(async () => confirm!.click());
    expect(separate).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledTimes(1);
    await panel.tick(1000);
    expect(status).toHaveBeenCalledTimes(2);
    await act(async () => finishRefresh(Response.json(separationReady)));
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    expect(save).not.toHaveBeenCalled();
    revision = 'new';
    await act(async () => finishPoll(Response.json(separationReady)));
    expect(button().disabled).toBe(false);
    await act(async () => button().click());
    expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 'new', levels: { vocals: 1 }, pans: { vocals: 0 } });
  } finally {
    await panel.close();
  }
});

it('explains a stem request blocked by training in Russian and allows a successful retry', async () => {
  const panel = restorePanel('ru');
  const separate = vi.fn(() => Response.json({ started: true }))
    .mockImplementationOnce(() => Response.json({ code: 'card_busy_training', error: 'trainer active' }, { status: 409 }))
    .mockImplementationOnce(() => Response.json({ code: 'separation_busy', error: 'a track is already being separated' }, { status: 409 }));
  const stemsPath = `/v1/library/songs/${sourceTrack.id}/stems`;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return Response.json([sourceTrack]);
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (url === stemsPath) return init?.method === 'POST' ? separate() : Response.json({ stems: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });

  const button = () => panel.button('Разделить');
  const alert = () => panel.host.querySelector('[role="alert"]')?.textContent;
  const trainingReason = 'Видеокарта занята обучением. Повторите, когда обучение завершится или вы его остановите.';
  const httpConflict = 'Служба ответила с кодом 409.';
  const retry = async () => {
    expect(button()?.disabled).toBe(false);
    await act(async () => button()!.click());
    await panel.tick();
  };

  try {
    await panel.open(<StudioToolsPanel initialSongId={sourceTrack.id} initialTool="stems" />, false);
    await retry();
    expect(alert()).toContain(trainingReason);
    expect(alert()).not.toContain(httpConflict);
    expect(alert()).not.toContain('trainer active');

    await retry();
    expect(alert()).toContain(httpConflict);
    expect(alert()).not.toContain(trainingReason);

    await retry();
    expect(separate).toHaveBeenCalledTimes(3);
    expect(alert()).toBeUndefined();
    expect(button()?.disabled).toBe(false);
  } finally {
    await panel.close();
  }
});

it('R26-RST-LIVE: generated track is restorable from the current library picker', async () => {
  const panel = restorePanel();
  let finishLibraryRead!: (value: Response) => void;
  const libraryRead = new Promise<Response>(resolve => { finishLibraryRead = resolve; });
  const take = { id: secondTrack.id, audio_url: '/take-b.wav', song: { ...secondTrack, metadata: { job_id: 'job-b' } } };
  const job: YueJob = {
    id: 'job-b', engine_id: 'audio.cpp', submitted_at: Date.now(), status: 'running', phase: 'encoding',
    message: '', style: '', lyrics: '', duration_seconds: 30, generation_settings: { lm_batch_size: 1 },
  };
  const currentTrack = { ...secondTrack, metadata: { derived: { tool: 'stems', from: sourceTrack.id, settings: { stem: 'vocals' } } } };
  let listReads = 0;
  let jobRunning = true;
  const onFinished = vi.fn();
  const start = vi.fn((_request: RequestInit | undefined) => Response.json({}));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return ++listReads === 1 ? Response.json([sourceTrack]) : libraryRead;
    if (url === '/v1/music/jobs') return Response.json(jobRunning ? [job] : []);
    if (url === `/v1/music/jobs/${job.id}`) return Response.json({ ...job, status: 'completed', songs: [take] });
    if (url === '/v1/music/jobs/ended') return Response.json([]);
    if (url === '/v1/restore') return Response.json(restoreReady);
    if (url === '/v1/restore/start') return start(init);
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    return Response.json({});
  });
  function Generations() {
    const { activeJobCount } = useGenerations({ enabled: true, notify: vi.fn(), onFinished });
    return <output data-active-jobs={activeJobCount} />;
  }

  try {
    await panel.open(<Generations />);
    expect(panel.trackInput()?.value).toBe(sourceTrack.title);
    expect(panel.button(en.restoreStart)?.disabled).toBe(false);
    expect(listReads).toBe(1);
    expect(panel.host.querySelector('[data-active-jobs]')?.getAttribute('data-active-jobs')).toBe('1');

    jobRunning = false;
    await act(async () => window.dispatchEvent(new Event('studio:jobs-changed')));
    await panel.tick();
    await panel.tick();
    expect(onFinished).toHaveBeenCalledExactlyOnceWith(expect.any(String), [expect.objectContaining({ id: secondTrack.id })]);
    await panel.pick(secondTrack);
    expect(listReads).toBe(2);
    expect(panel.host.textContent).toContain(en.loadingSong);
    expect(panel.button(en.restoreStart)?.disabled).toBe(true);
    await act(async () => panel.button(en.restoreStart)!.click());
    expect(start).not.toHaveBeenCalled();

    await act(async () => finishLibraryRead(Response.json([currentTrack, sourceTrack])));
    await panel.tick();
    expect(panel.trackInput()?.value).toBe(secondTrack.title);
    expect(panel.button(en.restoreStart)?.disabled).toBe(false);
    expect(panel.host.textContent).toContain(restoreToolStrings.en.stemTitle(en.stem_vocals));
    await act(async () => panel.button(restoreToolStrings.en.chooseSource)!.click());
    expect(panel.trackInput()?.value).toBe(sourceTrack.title);
    await panel.pick(secondTrack);
    await act(async () => panel.button(en.restoreStart)!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'POST', body: JSON.stringify({ song_id: secondTrack.id }),
    }));
  } finally {
    await panel.close();
  }
});

it('only overlays an in-flight generation note when refreshing lineage', async () => {
  const panel = restorePanel();
  const edited = { ...sourceTrack, id: 'edited', metadata: { note: 'Old note' } };
  const cleared = { ...sourceTrack, id: 'cleared', metadata: { note: 'Remove me' } };
  const pendingNote = 'Keep this take';
  let finishSave!: (response: Response) => void;
  const save = new Promise<Response>(resolve => { finishSave = resolve; });
  let finishLineage!: (response: Response) => void;
  const lineage = new Promise<Response>(resolve => { finishLineage = resolve; });
  const remoteEdit = { ...edited, metadata: { note: 'Remote edit' } };
  const remoteClear = { ...cleared, metadata: {} };
  const list = vi.fn()
    .mockResolvedValueOnce(Response.json([sourceTrack, edited, cleared]))
    .mockReturnValueOnce(lineage)
    .mockResolvedValueOnce(Response.json([sourceTrack, secondTrack, remoteEdit, remoteClear]));
  const saveRequest = vi.fn((_init?: RequestInit) => save);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return list();
    if (url === '/v1/restore') return Response.json(restoreReady);
    if (url === `/v1/library/songs/${secondTrack.id}/note`) return saveRequest(init);
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });
  const noteOf = (id: string) => librarySongsNow()?.find(song => song.id === id)?.note;

  try {
    await panel.open();
    expect(noteOf(edited.id)).toBe('Old note');
    expect(noteOf(cleared.id)).toBe('Remove me');
    let writing!: Promise<unknown>;
    await act(async () => {
      writing = saveGenerationSongNote(secondTrack.id, pendingNote);
      updateLibrarySongs(songs => [{ ...mapNativeLibrarySong(secondTrack), note: pendingNote }, ...songs]);
    });
    expect(saveRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ note: pendingNote }),
    }));
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => finishLineage(Response.json([sourceTrack, secondTrack, remoteEdit, remoteClear])));
    await panel.tick();
    expect(noteOf(secondTrack.id)).toBe(pendingNote);
    expect(noteOf(edited.id)).toBe('Remote edit');
    expect(noteOf(cleared.id)).toBeUndefined();

    await act(async () => {
      finishSave(Response.json({ ...secondTrack, metadata: { note: pendingNote } }));
      await writing;
      libraryChanged();
    });
    await panel.tick();
    expect(noteOf(secondTrack.id)).toBeUndefined();
  } finally {
    await panel.close();
  }
});

it('keeps the stem refusal when switching directly from Restore to Stems before native reads finish', async () => {
  const panel = restorePanel();
  const stem = { ...sourceTrack, metadata: { derived: { tool: 'stems', from: secondTrack.id, settings: { stem: 'vocals' } } } };
  const songs = [stem, secondTrack];
  let finishNativeList!: (response: Response) => void;
  const nativeList = new Promise<Response>(resolve => { finishNativeList = resolve; });
  let finishStemAvailability!: (response: Response) => void;
  const stemAvailability = new Promise<Response>(resolve => { finishStemAvailability = resolve; });
  let finishSongAvailability!: (response: Response) => void;
  const songAvailability = new Promise<Response>(resolve => { finishSongAvailability = resolve; });
  const list = vi.fn().mockResolvedValueOnce(Response.json(songs)).mockReturnValue(nativeList);
  const separate = vi.fn(() => Response.json({}));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return list();
    if (url === '/v1/restore') return Response.json(restoreReady);
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (url === `/v1/library/songs/${stem.id}/stems`) return init?.method === 'POST' ? separate() : stemAvailability;
    if (url === `/v1/library/songs/${secondTrack.id}/stems`) return init?.method === 'POST' ? separate() : songAvailability;
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/midi') return Response.json({ run: null });
    if (url === '/v1/openrouter/catalog') return Response.json({ models: [] });
    return Response.json({});
  });

  try {
    await panel.open();
    expect(panel.button(en.restoreStart)?.disabled).toBe(false);
    const stemsNav = [...panel.host.querySelectorAll('nav button')].find(button => button.textContent?.startsWith(en.stemsTitle));
    expect(stemsNav).toBeDefined();
    await act(async () => (stemsNav as HTMLButtonElement).click());
    expect(list).toHaveBeenCalledTimes(2);
    expect(panel.host.textContent).toContain(en.stemOfStem);
    expect(panel.button(en.stemsStart)?.disabled).toBe(true);
    await act(async () => panel.button(en.stemsStart)!.click());
    expect(separate).not.toHaveBeenCalled();

    await act(async () => {
      finishStemAvailability(Response.json({ stems: [] }));
      finishNativeList(Response.json(songs));
    });
    await panel.tick();
    expect(panel.button(en.stemsStart)?.disabled).toBe(true);
    await panel.pick(secondTrack);
    expect(panel.button(en.stemsStart)?.disabled).toBe(true);
    await act(async () => finishSongAvailability(Response.json({ stems: [] })));
    await panel.tick();
    expect(panel.button(en.stemsStart)?.disabled).toBe(false);
  } finally {
    await panel.close();
  }
});

it('keeps raw Restore lineage through a native rename without reloading the library', async () => {
  const panel = restorePanel();
  const restoredFile = { ...sourceTrack, metadata: { derived: { tool: 'restore', from_file: 'original.wav' } } };
  const title = 'Renamed restoration';
  const list = vi.fn(() => Response.json([restoredFile]));
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/library/songs') return list();
    if (url === `/v1/library/songs/${restoredFile.id}/title`) return Response.json({ ...restoredFile, title });
    throw new Error(`Unexpected request: ${url}`);
  });

  try {
    await panel.open(<LibraryReader />, false);
    expect(list).toHaveBeenCalledTimes(1);
    expect(derivedBy(librarySongsNow()?.[0], 'restore')).toBe(true);
    await act(async () => {
      const renamed = await renameNativeSong(restoredFile.id, title);
      expect(renamed.derived).toBeNull();
      updateLibrarySongs(songs => songs.map(song => song.id === renamed.id ? renamed : song));
    });
    await panel.tick();
    expect(librarySongsNow()?.[0].title).toBe(title);
    expect(derivedBy(librarySongsNow()?.[0], 'restore')).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
  } finally {
    await panel.close();
  }
});

it('keeps Restore blocked after a failed terminal refresh even when a song is liked', async () => {
  const panel = restorePanel();
  const replacement = { ...sourceTrack, id: 'restored-a', metadata: { derived: { tool: 'restore', from: sourceTrack.id } } };
  let run: RestoreRun = { song_id: sourceTrack.id, title: sourceTrack.title, stage: 'restoring', started_ms: Date.now(),
    done: false, error: null, used_gpu: null, library_song: null };
  const list = vi.fn()
    .mockImplementationOnce(() => Response.json([sourceTrack]))
    .mockImplementationOnce(() => new Response(null, { status: 503 }))
    .mockImplementation(() => Response.json([replacement, sourceTrack]));
  const start = vi.fn(() => Response.json({}));
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/library/songs') return list();
    if (url === '/v1/restore') return Response.json({ ...restoreReady, run });
    if (url === '/v1/restore/start') return start();
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    return Response.json({});
  });

  try {
    await panel.open();
    expect(panel.button(en.restoreStop)).toBeDefined();
    run = { ...run, stage: 'done', done: true, library_song: replacement.id };
    await panel.tick(1000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(panel.button(en.restoreStart)?.disabled).toBe(true);
    expect(queryClient.getQueryState(['library', 'songs'])?.error?.message).toBe('Native library request failed (503)');

    await act(async () => updateLibrarySongs(songs => songs.map(song => ({ ...song, liked: true }))));
    await panel.tick();
    expect(librarySongsNow()?.find(song => song.id === sourceTrack.id)?.liked).toBe(true);
    expect(queryClient.getQueryState(['library', 'songs'])?.status).toBe('error');
    expect(panel.button(en.restoreStart)?.disabled).toBe(true);
    await act(async () => panel.button(en.restoreStart)!.click());
    expect(start).not.toHaveBeenCalled();

    await act(async () => libraryChanged());
    await panel.tick();
    expect(panel.button(en.restoreAgain)?.disabled).toBe(false);
    await act(async () => panel.button(en.restoreAgain)!.click());
    expect(panel.host.textContent).toContain(en.restoreReplaceTitle);
    expect(start).not.toHaveBeenCalled();
  } finally {
    await panel.close();
  }
});

it('replaces a pre-opening library request before enabling Restore', async () => {
  const panel = restorePanel();
  const replacement = { ...sourceTrack, id: 'restored-a', metadata: { derived: { tool: 'restore', from: sourceTrack.id } } };
  let finishStaleRead!: (value: Response) => void;
  const staleRead = new Promise<Response>(resolve => { finishStaleRead = resolve; });
  let finishCurrentRead!: (value: Response) => void;
  const currentRead = new Promise<Response>(resolve => { finishCurrentRead = resolve; });
  const list = vi.fn<(_init?: RequestInit) => Promise<Response>>()
    .mockReturnValueOnce(staleRead)
    .mockReturnValueOnce(currentRead);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return list(init);
    if (url === '/v1/restore') return Response.json({ ...restoreReady, run: {
      song_id: sourceTrack.id, title: sourceTrack.title, stage: 'done', started_ms: Date.now(),
      done: true, error: null, used_gpu: null, library_song: replacement.id,
    } });
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    return Response.json({});
  });
  try {
    await panel.open(<LibraryReader />, false);
    expect(list).toHaveBeenCalledTimes(1);
    await panel.open(<LibraryReader />);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list.mock.calls[0][0]?.signal?.aborted).toBe(true);
    await act(async () => finishStaleRead(Response.json([sourceTrack])));
    await panel.tick();
    expect(panel.button(en.restoreStart)?.disabled).toBe(true);

    await act(async () => finishCurrentRead(Response.json([replacement, sourceTrack])));
    await panel.tick();
    expect(panel.button(en.restoreAgain)?.disabled).toBe(false);
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    await panel.close();
  }
});

it('R26-RST-TERMINAL: switching tracks at completion refreshes the original once', async () => {
  const panel = restorePanel();
  const replacementB = { ...secondTrack, id: 'restored-b', title: 'Restored B', metadata: { derived: { tool: 'restore', from: secondTrack.id } } };
  const replacementA = { ...sourceTrack, id: 'restored-a', title: 'Restored A', metadata: { derived: { tool: 'restore', from: sourceTrack.id } } };
  let library = [secondTrack, sourceTrack, replacementB];
  let run: RestoreRun | null = null;
  const list = vi.fn(() => Response.json(library));
  const status = vi.fn(() => Response.json({ ...restoreReady, run }));
  const start = vi.fn((_request: RequestInit | undefined) => Response.json({}));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/library/songs') return list();
    if (url === '/v1/restore') return status();
    if (url === '/v1/restore/start') return start(init);
    if (url === '/v1/separation/status') return Response.json(separationReady);
    if (/^\/v1\/library\/songs\/[^/]+\/stems$/.test(url)) return Response.json({ stems: [] });
    return Response.json({});
  });

  try {
    await panel.open();
    expect(panel.button(en.restoreStart)?.disabled).toBe(false);
    run = { song_id: sourceTrack.id, title: sourceTrack.title, stage: 'restoring', started_ms: Date.now(),
      done: false, error: null, used_gpu: null, library_song: null };
    await panel.tick(1000);
    expect(panel.button(en.restoreStop)).toBeDefined();
    expect(status).toHaveBeenCalledTimes(2);
    const readsBeforeCompletion = list.mock.calls.length;

    await panel.tick(980);
    await panel.pick(secondTrack);
    expect(panel.button(en.restoreAgain)?.disabled).toBe(true);
    library = [replacementA, ...library];
    run = { ...run, stage: 'done', done: true, library_song: replacementA.id };
    await panel.tick(20);
    expect(panel.button(en.restoreStop)).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(readsBeforeCompletion + 1);
    expect(status).toHaveBeenCalledTimes(3);
    await panel.tick(1000);
    expect(status).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenCalledTimes(readsBeforeCompletion + 1);

    await panel.pick(sourceTrack);
    const restoreAgain = panel.button(en.restoreAgain);
    expect(restoreAgain?.disabled).toBe(false);
    await act(async () => restoreAgain!.click());
    expect(panel.host.textContent).toContain(en.restoreReplaceTitle);
    expect(start).not.toHaveBeenCalled();
    const confirm = [...panel.host.querySelectorAll('button')].find(button =>
      button !== restoreAgain && button.textContent?.trim() === en.restoreReplaceConfirm);
    expect(confirm).toBeDefined();
    await act(async () => confirm!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'POST', body: JSON.stringify({ song_id: sourceTrack.id }),
    }));
  } finally {
    await panel.close();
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
    if (url === '/v1/separation/status') return Response.json(separationReady);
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
