import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import { OptionalGroup, SetupGate } from './SetupGate';
import { WHERE_IT_RUNS, WhereItRuns } from './WhereItRuns';
import { SettingsModal } from './SettingsModal';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { engineUpdateTarget } from '../i18n/enginePage';
import { queryClient, useOpenRouterSettings, useSetupStatus, useStudioConnection } from '../services/studioQueries';
import { initializeCloudModels, saveOpenRouterKey } from '../services/openRouterKey';

vi.mock('../services/openRouterKey', { spy: true });
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({
  t: (key: string) => key === 'ramShort' ? 'Have {have} GB, need {need} GB' : key,
  language: 'en',
}) }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { username: 'test' }, setDisplayName: vi.fn() }) }));
vi.mock('../services/studioQueries', async importOriginal => ({
  ...await importOriginal<typeof import('../services/studioQueries')>(),
  openRouterSettingsChanged: vi.fn(), useSetupStatus: vi.fn(() => ({})),
  useOpenRouterSettings: vi.fn(() => ({})), SELF_READ: { 'x-hub-skip': '1' },
  useStudioConnection: vi.fn(() => ({ offline: false, failedPolls: 0 })),
}));
vi.mock('./EngineSettings', () => ({ EngineSettings: () => null }));
vi.mock('./ModelPreset', () => ({ ModelPreset: () => null }));
vi.mock('./OwnModelPanel', () => ({ OwnModelPanel: () => <div data-testid="own-model-panel" /> }));
vi.mock('./AssistantSettings', () => ({ AssistantExtras: () => null }));
vi.mock('./KaraokeSettings', () => ({ KaraokeExtras: () => null }));
vi.mock('./HubTelemetryPreview', () => ({ HubTelemetryPreview: () => null }));
vi.mock('../services/studioHub', () => ({ setTelemetry: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** Opens the raw reason behind every error note's Details toggle. */
async function openDetails(host: HTMLElement) {
  for (const toggle of [...host.querySelectorAll('button')].filter(button => button.textContent === 'Details')) {
    await act(async () => toggle.click());
  }
}

it('opens upgrades from the notification target and reads per-engine readiness without starting jobs', async () => {
  const queries = await vi.importActual<typeof import('../services/studioQueries')>('../services/studioQueries');
  const setupHook = vi.mocked(useSetupStatus).mockImplementation(queries.useSetupStatus);
  const cloudHook = vi.mocked(useOpenRouterSettings).mockImplementation(queries.useOpenRouterSettings);
  let openRouterConfigured = false;
  let activeEngine = 'acestep-cpp';
  const onlyRead = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method ?? 'GET').toBe('GET');
    if (url === '/setup/status') return Response.json({ ready: true, engine_ready: true });
    if (url === '/v1/openrouter/settings') return Response.json({ configured: openRouterConfigured });
    if (url === '/v1/music/pair') return Response.json({ active: { kind: 'native', engine: activeEngine, model: 'minimal' } });
    if (url === '/engine/options') return Response.json({ executable: '/engines/yue-server' });
    if (url.includes('/acestep-cpp/profiles')) return Response.json({ engine_installed: true, profiles: [{ id: 'minimal', ready: false }] });
    if (url.includes('/acestep-cpp/runtime')) return Response.json({
      supported: true, installed: false, installed_revision: '6e0e414ec113', revision: 'd058cd86564a',
    });
    if (url.includes('/minimaxmusic-cpp/profiles')) return Response.json({
      engine_installed: true, profiles: [], selected_executable: { source: 'local', path: '/external/mm-server' },
    });
    if (url.includes('/minimaxmusic-cpp/runtime')) return Response.json({
      supported: true, installed: true, installed_revision: 'managed12345', revision: 'managed12345',
    });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: true, models: [{ id: 'yue2', ready: true }] });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({ engine_installed: false, profiles: [
      { id: 'unknown-compatible-id', label: 'New compatible model', ready: false, install_path: '/v1/music/native/hotstep/new-model/install' },
      { id: 'bad', label: 'Invalid install target', ready: false, install_path: 'https://example.invalid/install' },
    ] });
    if (url === '/v1/rvc/native/runtime') return Response.json({ supported: false, reason: 'Unsupported GPU' });
    if (url === '/v1/components/updates') return Response.json({ mode: 'notify', updates: [] });
    if (url === '/setup/catalog') return Response.json({ profiles: [], roles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', onlyRead);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <SettingsModal isOpen target={engineUpdateTarget} onNavigate={vi.fn()} onClose={vi.fn()} theme="light" onToggleTheme={vi.fn()} />
    </QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('h3')?.textContent).toBe('Models and engines');
    const engines = host.querySelector<HTMLElement>('section[aria-label="Engines"]')!;
    expect(engines.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('section[aria-label="Models"]')!.hidden).toBe(true);
    const engineRow = (id: string) => engines.querySelector(`[data-engine="${id}"]`);
    const modelCard = (id: string) => host.querySelector(`[data-model="${id}"]`);
    expect([...engines.querySelectorAll('li > div > h3')].map(row => row.textContent)).toEqual([
      'yue2.cpp', 'acestep.cpp', 'minimaxmusic.cpp', 'audio.cpp', 'HOT-Step',
    ]);
    expect(modelCard('local')?.textContent).toContain('YuE2yue2.cppReady');
    expect(modelCard('local')?.textContent).not.toContain('In use now');
    expect(modelCard('acestep-cpp')?.textContent).toContain('Download neededIn use now');
    expect(modelCard('acestep-cpp')?.textContent).not.toContain('6e0e414ec113');
    expect(engineRow('acestep-cpp')?.textContent).toContain('Engine version: 6e0e414ec113');
    expect(engineRow('acestep-cpp')?.textContent).toContain('Available version: d058cd86564a');
    expect(modelCard('local')?.querySelector('ul[aria-label="YuE2"] [data-engine="audio.cpp"]')?.textContent).toContain('Downloaded');
    expect(engineRow('minimaxmusic-cpp')?.querySelector('details')?.textContent).toContain('Own executable: /external/mm-server');
    expect(modelCard('minimaxmusic-cpp')?.textContent).not.toContain('/external/mm-server');
    expect(engineRow('minimaxmusic-cpp')?.textContent).toContain('Available version: managed12345');
    const instrumental = host.querySelector('section[aria-label="Instrumentals and sound"]');
    expect(instrumental?.textContent).toContain('New compatible model');
    const invalidModel = [...instrumental!.querySelectorAll('[data-engine="hotstep"]')].find(row => row.textContent?.includes('Invalid install target'));
    expect(invalidModel).toBeDefined();
    expect(invalidModel?.querySelector('button')).toBeNull();
    expect(engineRow('rvc')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('button[role="switch"]')!.click());
    expect(engineRow('rvc')?.querySelector('details')?.textContent).toContain('Unsupported GPU');
    expect(host.querySelector('[data-engine="openrouter"]')).toBeNull();
    openRouterConfigured = true;
    activeEngine = 'minimaxmusic-cpp';
    const refresh = [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!;
    await act(async () => refresh.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(modelCard('minimaxmusic-cpp')?.textContent).toContain('In use now');
    expect(modelCard('minimaxmusic-cpp')?.textContent).not.toContain('managed12345');
    expect(onlyRead.mock.calls.filter(([url]) => url === '/engine/options')).toHaveLength(2);
    expect(onlyRead.mock.calls.filter(([url, init]) => url === '/setup/status' && (init?.method ?? 'GET') === 'GET').length).toBeGreaterThanOrEqual(4);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    setupHook.mockReset();
    cloudHook.mockReset();
    vi.unstubAllGlobals();
  }
});
let root: Root;
let host: HTMLDivElement;
let calls: Array<{ url: string; init?: RequestInit }>;
let install: () => Promise<Response>;
let save: () => Promise<Response>;
let readStatus: (() => Promise<Response>) | undefined;
let status: Record<string, unknown>;

const engines = [{ id: 'managed', label: 'Text engine' }];
const response = (body: unknown, code = 200): Response => ({
  ok: code >= 200 && code < 300, status: code, json: async () => body,
}) as Response;

const suggested = {
  cover_art: 'catalog/image',
  prompt_enhancement: 'catalog/assistant',
  speech_to_text: 'catalog/recogniser',
};
const defaultsUrl = '/v1/openrouter/defaults';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function enterInput(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function mount(ready = false, modelInstalled = true, withSet = true, pack?: Record<string, unknown>) {
  calls = [];
  install = async () => response({ started: true });
  save = async () => response({});
  readStatus = undefined;
  status = {
    provider: 'managed', runtime: 'cpu', chosen_model: 'text-model',
    assets: [
      { id: 'text-model', label: 'Text model', kind: 'model', bytes: 1000, installed: modelInstalled },
      { id: 'other-model', label: 'Other model', kind: 'model', bytes: 2000, installed: false },
      { id: 'native-runtime', label: 'Native runtime', kind: 'runtime', bytes: 10, installed: false },
    ],
    ...(withSet ? { set: { ready } } : {}),
    ...pack,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url === '/install') return install();
    if (url === '/settings') return save();
    if (url === '/status') return readStatus ? readStatus() : response(structuredClone(status));
    return response({});
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<OptionalGroup title="Writing assistant" purpose="Write songs" statusUrl="/status" installUrl="/install" settingsUrl="/settings" removeUrl="/remove" cancelUrl="/cancel" engines={engines} />));
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
}

const button = (title: string) => host.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
const start = async () => { await act(async () => button('download')!.click()); };
const modelField = () => host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Text engine"]')!;
const selectModel = async () => {
  await act(async () => modelField().click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Text engine"] [role="option"]')]
    .find(option => option.textContent?.startsWith('Other model'))!.click());
};

function expectReady(ready: boolean) {
  if (ready) {
    expect(host.textContent).not.toContain('notInstalledSuffix');
    expect(button('remove')).not.toBeNull();
  } else {
    expect(host.textContent?.match(/notInstalledSuffix/g)).toHaveLength(2);
    expect(button('remove')).toBeNull();
  }
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('separator on the models page', () => {
  const capabilities = {
    deformer_m: { ready: true, stems: ['vocals', 'drums', 'bass'] },
    deformer_s: { ready: false, stems: ['vocals', 'bass'] },
    bs_roformer_sw: { ready: true, stems: ['vocals', 'drums', 'bass', 'other', 'guitar', 'piano'] },
  };
  const settings = { engine: 'deformer_m', runtime: 'cpu', stems: ['bass'], overlap_seconds: 0, num_overlap: 4 };
  const choice = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label);
  const pick = async (label: string) => { await act(async () => choice(label)!.click()); };
  const writes = (path: string) => calls.filter(call => call.url === '/v1/separation/' + path && call.init?.method)
    .map(call => JSON.parse(String(call.init!.body)));

  async function showSeparator(overrides: Record<string, unknown> = {}, legacySettings?: typeof settings) {
    calls = [];
    save = async () => response({});
    readStatus = undefined;
    status = {
      settings, engines: capabilities,
      assets: [
        { id: 'htdemucs', kind: 'model', installed: true, bytes: 100 },
        { id: 'deformer_m', kind: 'model', installed: true, bytes: 200 },
      ],
      set: { ready: true, bytes: 200, installed_bytes: 200, files: 1 },
      ...overrides,
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/setup/catalog') return response({ components: [], profiles: [] });
      if (url === '/v1/separation/runtime') return readStatus ? readStatus() : response(structuredClone(status));
      if (url === '/v1/separation/settings' && !init?.method && legacySettings) return response(legacySettings);
      if (url === '/v1/separation/settings' && init?.method === 'PUT') {
        const result = await save();
        if (result.ok) status.settings = JSON.parse(String(init.body));
        return result;
      }
      return response({});
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<SetupGate mode="settings" renderSettings={parts => parts.extras} />));
    const panel = host.querySelector('details')!;
    await act(async () => {
      panel.open = true;
      panel.dispatchEvent(new Event('toggle'));
    });
  }

  it('describes the confirmed separator using all supported stems, not the saved subset', async () => {
    await showSeparator();
    const description = () => host.querySelector('details p')?.textContent;
    expect(description()).toBe('DeFormer M is the larger of the two models. Stems: 3.');
    await pick('DeFormer S');
    expect(description()).toBe('DeFormer S is the smaller of the two models. Stems: 2.');
    await pick('BS-RoFormer-SW');
    expect(description()).toBe('BS-RoFormer-SW separates vocals and instruments. Stems: 6.');
    await pick('HT-Demucs');
    expect(description()).toBe('separationSectionHint');
  });

  it('keeps the original description when the supported stem list is empty', async () => {
    await showSeparator({ engines: { deformer_m: { ready: true, stems: [] } } });
    expect(host.querySelector('details p')?.textContent).toBe('separationSectionHint');
  });

  it('offers only the two original engines without capabilities', async () => {
    const legacy = { ...settings, engine: 'roformer', stems: ['vocals'] };
    await showSeparator({ engines: undefined, settings: { engine: legacy.engine, runtime: legacy.runtime } }, legacy);
    expect(host.querySelector('details p')?.textContent).toBe('separationSectionHint');
    expect([...host.querySelectorAll('[aria-pressed]')].map(item => item.textContent))
      .toEqual(['HT-Demucs', 'Mel-Band RoFormer']);
    expect(choice('Mel-Band RoFormer')?.getAttribute('aria-pressed')).toBe('true');
    await pick('separationRuntimeGpu');
    expect(writes('settings')).toEqual([{ ...legacy, runtime: 'cuda' }]);
    await start();
    expect(writes('runtime/install')).toEqual([{ asset_id: 'roformer' }]);
  });

  it.each([false, true])('rechecks a conflicting legacy engine before acting (downloading: %s)', async downloading => {
    vi.useFakeTimers();
    const external = { ...settings, engine: 'roformer', stems: ['vocals'] };
    await showSeparator({
      engines: undefined, settings: { engine: 'htdemucs', runtime: 'cpu' },
      active_download: downloading ? { done: false, downloaded_bytes: 1, total_bytes: 10 } : null,
    }, external);
    expect(choice('HT-Demucs')?.getAttribute('aria-pressed')).toBe('true');
    const unavailable = vi.fn(async () => response({ error: 'runtime unavailable' }, 503));
    readStatus = unavailable;
    await pick('separationRuntimeGpu');
    expect(unavailable).toHaveBeenCalled();
    expect(button('download')).toBeNull();
    expect(button('remove')).toBeNull();
    expect(choice('separationRuntimeGpu')).toBeUndefined();
    if (downloading) expect(button('cancelDownload')?.disabled).toBe(false);
    await pick('Mel-Band RoFormer');
    expect(writes('settings')).toEqual([]);
    expect(writes('remove')).toEqual([]);

    readStatus = undefined;
    status.settings = { engine: external.engine, runtime: external.runtime };
    status.active_download = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(choice('Mel-Band RoFormer')?.getAttribute('aria-pressed')).toBe('true');
    expect(writes('settings')).toEqual([]);
    await act(async () => button('remove')!.click());
    expect(writes('remove')).toEqual([{ asset_id: 'roformer' }]);
    await pick('separationRuntimeGpu');
    expect(writes('settings')).toEqual([{ ...external, runtime: 'cuda' }]);
    await start();
    expect(writes('runtime/install')).toEqual([{ asset_id: 'roformer' }]);
  });

  it('restores M, preserves the stem subset on a device change and resets it for S and SW', async () => {
    await showSeparator();
    expect(choice('DeFormer M')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    await act(async () => button('remove')!.click());
    expect(writes('remove')).toEqual([{ asset_id: 'deformer_m' }]);
    await pick('separationRuntimeGpu');
    const gpu = { ...settings, runtime: 'cuda' };
    expect(writes('settings')).toEqual([gpu]);
    status.set = { ready: false, bytes: 100, installed_bytes: 0, files: 1 };
    await pick('DeFormer S');
    expect(writes('settings')[1]).toEqual({ ...gpu, engine: 'deformer_s', stems: capabilities.deformer_s.stems });
    expect(button('remove')).toBeNull();
    status.active_download = { done: true };
    await start();
    expect(writes('runtime/install')).toEqual([{ asset_id: 'deformer_s' }]);
    status.set = { ready: true, bytes: 300, installed_bytes: 300, files: 1 };
    await pick('BS-RoFormer-SW');
    expect(writes('settings')[2]).toEqual({ ...gpu, engine: 'bs_roformer_sw', stems: capabilities.bs_roformer_sw.stems });
    await act(async () => button('remove')!.click());
    expect(writes('remove')[1]).toEqual({ asset_id: 'bs_roformer_sw' });
  });

  it('locks actions through PUT and refresh, ignores an older GET and keeps the confirmed engine on rejection', async () => {
    await showSeparator();
    const old = structuredClone(status);
    const stale = deferred<Response>();
    readStatus = () => stale.promise;
    await act(async () => button('remove')!.click());
    const pending = deferred<Response>();
    save = () => pending.promise;
    await pick('DeFormer S');
    await pick('HT-Demucs');
    await pick('separationRuntimeGpu');
    expect(writes('settings')).toHaveLength(1);
    expect(button('download')!.disabled).toBe(true);
    expect(button('remove')!.disabled).toBe(true);
    const fresh = deferred<Response>();
    readStatus = () => fresh.promise;
    await act(async () => pending.resolve(response({})));
    expect(button('download')!.disabled).toBe(true);
    await act(async () => fresh.resolve(response(structuredClone(status))));
    await act(async () => stale.resolve(response(old)));
    expect(button('download')!.disabled).toBe(false);
    expect(choice('DeFormer S')?.getAttribute('aria-pressed')).toBe('true');
    save = async () => response({ error: 'separator refused' }, 409);
    await pick('BS-RoFormer-SW');
    await openDetails(host);
    expect(host.textContent).toContain('separator refused');
    expect(choice('DeFormer S')?.getAttribute('aria-pressed')).toBe('true');
    await start();
    expect(writes('runtime/install')).toEqual([{ asset_id: 'deformer_s' }]);
  });

  it.each([true, false])('retries a failed confirmation before allowing another PUT (downloading: %s)', async downloading => {
    vi.useFakeTimers();
    await showSeparator({ active_download: downloading ? { done: false, downloaded_bytes: 1, total_bytes: 10 } : null });
    readStatus = async () => response({ error: 'refresh failed' }, 503);
    await pick('DeFormer S');
    expect(choice('separationRuntimeGpu')).toBeUndefined();
    expect(button('download')).toBeNull();
    expect(button('remove')).toBeNull();
    await pick('HT-Demucs');
    expect(writes('settings')).toHaveLength(1);
    readStatus = undefined;
    status.active_download = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(choice('DeFormer S')?.getAttribute('aria-pressed')).toBe('true');
    expect(choice('separationRuntimeGpu')).toBeDefined();
    expect(button('download')!.disabled).toBe(false);
    expect(writes('settings')).toHaveLength(1);
    await act(async () => button('remove')!.click());
    expect(writes('remove')).toEqual([{ asset_id: 'deformer_s' }]);
  });

  it('adopts an external engine and device change from a fresh download poll', async () => {
    vi.useFakeTimers();
    await showSeparator({ active_download: { done: false, downloaded_bytes: 1, total_bytes: 10 } });
    status.settings = { ...settings, engine: 'bs_roformer_sw', runtime: 'cuda', stems: ['guitar'] };
    status.active_download = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(choice('BS-RoFormer-SW')?.getAttribute('aria-pressed')).toBe('true');
    expect(choice('DeFormer M')?.getAttribute('aria-pressed')).toBe('false');
    expect(choice('separationRuntimeGpu')?.className).toContain('border-pink-400');
    expect(button('download')!.disabled).toBe(false);
    await act(async () => button('remove')!.click());
    expect(writes('remove')).toEqual([{ asset_id: 'bs_roformer_sw' }]);
    await pick('separationRuntimeCpu');
    expect(writes('settings')).toEqual([{ ...settings, engine: 'bs_roformer_sw', stems: ['guitar'] }]);
  });

  it.each(['future_engine', 'deformer_m'])('requires explicit selection for unavailable %s but allows cancellation', async engine => {
    await showSeparator({
      engines: { deformer_s: capabilities.deformer_s }, settings: { ...settings, engine },
      active_download: { done: false, downloaded_bytes: 1, total_bytes: 10 },
    });
    expect(choice('DeFormer M')).toBeUndefined();
    status.active_download = null;
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="cancelDownload"]')!.click());
    expect(calls.some(call => call.url === '/v1/separation/runtime/cancel')).toBe(true);
    expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(button('download')).toBeNull();
    expect(button('remove')).toBeNull();
    expect(choice('separationRuntimeGpu')).toBeUndefined();
    expect(writes('settings')).toEqual([]);
    await pick('DeFormer S');
    await start();
    expect(writes('runtime/install')).toEqual([{ asset_id: 'deformer_s' }]);
  });
});

it('leaves connection notes to the settings window and reloads the setup catalogue once on reconnect', async () => {
  let offline = false;
  let reachable = false;
  const connection = vi.mocked(useStudioConnection).mockImplementation(() => ({ offline, failedPolls: 0 }));
  const fetchSetup = vi.fn(async (url: string) => {
    if (url === '/setup/catalog' || url === '/setup/status') {
      if (!reachable) throw new TypeError('Failed to fetch');
      return url === '/setup/catalog' ? response({ profiles: [], components: [] }) : response({ active: null });
    }
    return response({});
  });
  vi.stubGlobal('fetch', fetchSetup);
  host = document.createElement('div');
  root = createRoot(host);
  const render = () => root.render(<SetupGate mode="settings" renderSettings={parts => <>{parts.ownStatus}{parts.ownDetails}</>} />);
  const reads = () => fetchSetup.mock.calls.filter(([url]) => url === '/setup/catalog').length;
  try {
    await act(async () => render());
    expect(reads()).toBe(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    offline = true;
    await act(async () => render());
    expect(reads()).toBe(1);
    offline = false;
    reachable = true;
    await act(async () => render());
    expect(reads()).toBe(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(reads()).toBe(3);
  } finally {
    connection.mockImplementation(() => ({ offline: false, failedPolls: 0 }));
  }
});

describe('first-run memory recommendation', () => {
  async function mountFirstRun(totalRamGb: number) {
    const components = [
      { id: 'backbone-q5', kind: 'backbone', filename: 'YuE2-Q5_K_M.gguf', bytes: 1 },
      { id: 'backbone-q8', kind: 'backbone', filename: 'YuE2-Q8_0.gguf', bytes: 1 },
      { id: 'vae-f32', kind: 'vae', filename: 'Vae-F32.gguf', bytes: 1 },
    ];
    const profiles = [
      { id: 'light', label: 'Test light set', components: ['backbone-q5', 'vae-f32'], recommended: true, installable: true, total_bytes: 2, ram_needed_gb: 9 },
      { id: 'heavy', label: 'Test heavy set', components: ['backbone-q8', 'vae-f32'], recommended: false, installable: true, total_bytes: 2, ram_needed_gb: 14 },
    ];
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/setup/status') return response({
        ready: false, engine_ready: false, first_run: true, recommended_profile_id: 'light',
        active: null, installed_components: [], hardware: { totalRamGb },
      });
      if (url === '/setup/catalog') return response({ engine_id: 'yue2-cpp', recommended_profile_id: 'light', profiles, components });
      return response({});
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<SetupGate />));
  }

  it('keeps the 7 GB / 9 GB warning and lets the user pick a set without recommending it', async () => {
    await mountFirstRun(7);
    expect(host.textContent).toContain('Have 7 GB, need 9 GB');
    expect(host.textContent).not.toContain('recommendedForMachine');
    expect(host.textContent).not.toContain('recommendedBadge');
    const heavy = [...host.querySelectorAll('button')].find(element => element.textContent?.includes('Test heavy set'))!;
    expect(heavy.disabled).toBe(false);
    await act(async () => heavy.click());
    expect(heavy.getAttribute('aria-pressed')).toBe('true');
    expect(heavy.parentElement?.className).toContain('border-pink-400');
    expect(calls.some(({ url }) => url === '/setup/download')).toBe(false);
  });

  it('keeps the machine recommendation and card badge when the recommended set fits', async () => {
    await mountFirstRun(12);
    expect(host.textContent).toContain('recommendedForMachine');
    expect(host.textContent).toContain('recommendedBadge');
    expect(host.textContent).not.toContain('Have 12 GB, need 9 GB');
    expect(host.textContent).toContain('Have 12 GB, need 14 GB');
  });
});

describe('initializing cloud defaults', () => {
  it.each([
    { capabilities: [], notices: 0 },
    { capabilities: ['prompt_enhancement', 'cover_art'], notices: 1 },
  ])('delegates saved choices to the server and announces $notices settings changes', async ({ capabilities, notices }) => {
    const request = vi.fn(async () => response({ changed: capabilities }));
    vi.stubGlobal('fetch', request);
    const report = vi.fn();
    const changed = vi.fn();
    window.addEventListener('yue:settings-changed', changed);
    try {
      await initializeCloudModels(false, report);
      expect(request.mock.calls).toEqual([[defaultsUrl, { method: 'POST' }]]);
      expect(report).not.toHaveBeenCalled();
      expect(changed).toHaveBeenCalledTimes(notices);
    } finally {
      window.removeEventListener('yue:settings-changed', changed);
    }
  });

  it.each([
    { status: 409, body: { code: 'openrouter_catalog_missing', error: 'Refresh the catalog' }, operation: 'openRouterCatalog', message: 'Refresh the catalog' },
    { status: 503, body: {}, operation: 'settingsSave', message: '503' },
  ])('reports a defaults POST failure ($status) without announcing a model change', async ({ status, body, operation, message }) => {
    const request = vi.fn(async () => response(body, status));
    vi.stubGlobal('fetch', request);
    const report = vi.fn();
    const changed = vi.fn();
    window.addEventListener('yue:settings-changed', changed);
    try {
      await initializeCloudModels(false, report);
      expect(report).toHaveBeenCalledExactlyOnceWith(operation, expect.objectContaining({ message: expect.stringContaining(message) }));
      expect(request.mock.calls).toEqual([[defaultsUrl, { method: 'POST' }]]);
      expect(changed).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('yue:settings-changed', changed);
    }
  });
});

describe('assistant and karaoke model settings', () => {
  const models = [
    { id: 'catalog/old', name: 'Old catalog model', capabilities: ['prompt_enhancement', 'speech_to_text'] },
    { id: 'catalog/new', name: 'New catalog model', capabilities: ['prompt_enhancement', 'speech_to_text'] },
  ];
  const picker = () => host.querySelector<HTMLInputElement>('input[aria-label="assistantModel"]')!;
  const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find(element => element.textContent === label);
  const select = async (label: string) => {
    await act(async () => picker().click());
    await act(async () => option(label)!.click());
  };

  async function mountExtras(capability: 'assistant' | 'karaoke', engine: string, client: QueryClient) {
    const [extras, karaoke] = await Promise.all([
      vi.importActual<typeof import('./AssistantSettings')>('./AssistantSettings'),
      vi.importActual<typeof import('./KaraokeSettings')>('./KaraokeSettings'),
    ]);
    const Extras = capability === 'assistant' ? extras.AssistantExtras : karaoke.KaraokeExtras;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<QueryClientProvider client={client}><Extras engine={engine} /></QueryClientProvider>));
  }

  it('does not autosave the cached local assistant settings and still saves user edits', async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['assistant-status'], { local_base_url: 'http://cached', local_model: 'cached-model' });
    const fresh = deferred<Response>();
    const fetchSettings = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/v1/assistant/status' && init?.method !== 'PUT') return fresh.promise;
      if (url.startsWith('/v1/assistant/local-models?')) return response({ models: [] });
      return response({});
    });
    vi.stubGlobal('fetch', fetchSettings);
    await mountExtras('assistant', 'local', client);
    const base = host.querySelector<HTMLInputElement>('input[placeholder="http://127.0.0.1:1234/v1"]')!;
    const writes = () => fetchSettings.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(base.value).toBe('http://cached');
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(writes()).toEqual([]);

    await act(async () => {
      fresh.resolve(response({ local_base_url: 'http://fresh', local_model: 'fresh-model' }));
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(base.value).toBe('http://fresh');
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(writes()).toEqual([]);
    await enterInput(base, 'http://edited');
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(writes().map(([, init]) => JSON.parse(init!.body as string))).toEqual([
      { provider: 'local', local_base_url: 'http://edited', local_model: 'fresh-model' },
    ]);
  });

  it.each(['assistant', 'karaoke'] as const)('syncs the %s picker when it has no draft and retains a real draft', async capability => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => response(url === '/v1/openrouter/catalog'
      ? { models }
      : { openrouter_model: null })));
    await mountExtras(capability, 'open_router', client);
    const updateSavedModel = async (openrouter_model: string) => {
      await act(async () => {
        client.setQueryData([`${capability}-status`], { openrouter_model });
        await new Promise(resolve => setTimeout(resolve, 0));
      });
    };

    await select('Old catalog model');
    await select('assistantPickModel');
    await updateSavedModel('catalog/new');
    expect(picker().value).toBe('New catalog model');

    await select('New catalog model');
    await updateSavedModel('catalog/old');
    expect(picker().value).toBe('Old catalog model');

    await select('New catalog model');
    await updateSavedModel('catalog/unlisted');
    expect(picker().value).toBe('New catalog model');
    await updateSavedModel('catalog/new');
    await updateSavedModel('catalog/old');
    expect(picker().value).toBe('Old catalog model');
  });

  it.each(['assistant', 'karaoke'] as const)('keeps the successful manual %s refresh when settings change mid-request', async capability => {
    const refresh = deferred<Response>();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/v1/openrouter/catalog/refresh') return refresh.promise;
      if (url === '/v1/openrouter/catalog') return response({ models: [models[0]] });
      return response({});
    }));
    await mountExtras(capability, 'open_router', client);
    const refreshButton = [...host.querySelectorAll('button')].find(element => element.textContent === 'refresh')!;
    await act(async () => refreshButton.click());
    expect(refreshButton.disabled).toBe(true);
    await act(async () => window.dispatchEvent(new Event('yue:settings-changed')));
    await act(async () => refresh.resolve(response({ models: [models[1]] })));
    expect(refreshButton.disabled).toBe(false);
    await act(async () => picker().click());
    expect(option('New catalog model')).toBeDefined();
    expect(option('Old catalog model')).toBeUndefined();
  });
});

describe('saving a model set from Settings', () => {
  const previous = ['backbone-q8', 'vae-f32'];
  const next = ['backbone-q6', 'vae-f32'];
  const profiles = [
    { id: 'previous', label: 'Previous set', components: previous, installable: true, total_bytes: 2 },
    { id: 'next', label: 'Next set', components: next, installable: true, total_bytes: 2 },
  ];
  const catalog = {
    engine_id: 'yue2-cpp',
    recommended_profile_id: 'next',
    profiles,
    components: [
      { id: 'backbone-q8', kind: 'backbone', filename: 'YuE2-Q8_0.gguf', bytes: 1 },
      { id: 'backbone-q6', kind: 'backbone', filename: 'YuE2-Q6_K.gguf', bytes: 1 },
      { id: 'vae-f32', kind: 'vae', filename: 'Vae-F32.gguf', bytes: 1 },
    ],
  };

  const localCover = { capability: 'cover_art', mode: 'local', local_engine: 'cover-engine', cloud_model: null };
  const cloudCover = { capability: 'cover_art', mode: 'open_router', local_engine: null, cloud_model: null };
  const emptyCloudCatalog = { models: [], suggested: { cover_art: null } };

  async function mountSettings({
    installed = true, selected = true, initialTarget = 'models', configured = false,
    selectedProfile = false,
    selections = [localCover] as { capability: string; mode: string; local_engine: string | null; cloud_model: string | null }[],
    readCloudCatalog = async () => response(emptyCloudCatalog),
    karaoke = { provider: 'parakeet', openrouter_model: null as string | null },
    karaokeStatus = undefined as ((init?: RequestInit) => Response) | undefined,
    assistant = { provider: 'none', openrouter_model: null as string | null },
  } = {}) {
    const close = vi.fn();
    let active: { profile_id: string; status: 'downloading'; downloaded_bytes: number; total_bytes: number } | null = null;
    calls = [];
    save = async () => response({});
    vi.mocked(useOpenRouterSettings).mockReturnValue({
      data: { configured },
    } as ReturnType<typeof useOpenRouterSettings>);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/setup/status') return response({
        ready: selected,
        engine_ready: true,
        first_run: false,
        recommended_profile_id: 'next',
        active,
        installed_components: installed ? [...previous, next[0]] : previous,
        selected_profile_id: selectedProfile ? 'previous' : null,
        selected_component_ids: selected ? previous : [],
        data_directory: '/studio-data',
      });
      if (url === '/setup/catalog') return response(catalog);
      if (url === '/setup/download') {
        active = { profile_id: JSON.parse(String(init?.body)).profile_id, status: 'downloading', downloaded_bytes: 1, total_bytes: 2 };
        return response({});
      }
      if (url === '/setup/cancel') {
        active = null;
        return response({});
      }
      if (url === '/v1/storage') return response({
        storage: { directory: '/studio-models', chosen: null, free_bytes: 1000, total_bytes: 2000, used_bytes: 100 },
      });
      if (url === '/v1/capabilities') return response({
        engines: [{ id: 'cover-engine', display_name: 'Test cover engine', capabilities: ['cover_art'], execution_mode: 'local', installed: true }],
      });
      if (url === '/v1/configuration') return response({ selections });
      if (url === '/v1/karaoke/status' && karaokeStatus) return karaokeStatus(init);
      if (url === '/v1/karaoke/status' || url === '/v1/assistant/status' || url === '/v1/assistant/runtime') {
        const status = url === '/v1/karaoke/status' ? karaoke : assistant;
        return response({
          ...status,
          set: { ready: status.provider === 'open_router' && Boolean(status.openrouter_model) },
          assets: [{ id: 'native-runtime', label: 'Native runtime', kind: 'runtime' }],
        });
      }
      if (url === '/v1/openrouter/settings') {
        if (init?.method === 'PUT') return response({ configured: true, source: 'local_store' });
        return response({ configured, source: configured ? 'local_store' : null });
      }
      if (url === '/v1/openrouter/catalog/refresh') return response({ models: [] });
      if (url === '/v1/openrouter/catalog') return readCloudCatalog();
      if (url === defaultsUrl && init?.method === 'POST') {
        const changed: string[] = [];
        for (const { status, capability } of [
          { status: karaoke, capability: 'speech_to_text' },
          { status: assistant, capability: 'prompt_enhancement' },
        ] as const) {
          if (status.provider !== 'open_router' || status.openrouter_model?.trim()) continue;
          status.openrouter_model = suggested[capability];
          changed.push(capability);
        }
        const cover = selections.find(selection => selection.capability === 'cover_art');
        if (cover?.mode === 'open_router' && !cover.cloud_model?.trim()) {
          cover.cloud_model = suggested.cover_art;
          changed.push('cover_art');
        }
        return response({ changed });
      }
      if (url === '/v1/network/proxy') return response({ mode: 'system', kind: 'http', address: null, huggingface_mirror: false });
      if (url === '/v1/covers/look') return response({ photo: false, pattern: 'waves', unique: false, keep: false });
      if (url === '/v1/components/updates') return response({ mode: 'notify', updates: [] });
      if (url === '/setup/select') return save();
      if (url === '/v1/music/audio-cpp/models') return response({ engine_installed: false, models: [] });
      if (url === '/v1/music/recipes/acemusic-cpp/profiles' || url === '/v1/music/recipes/recipe-v1/profiles') {
        return response({ engine_installed: false, profiles: [] });
      }
      if (url.startsWith('/v1/music/native/') && url.endsWith('/profiles')) return response({ engine_installed: false, profiles: [] });
      return response({});
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    function SettingsWindow() {
      const [target, setTarget] = React.useState(initialTarget);
      const [open, setOpen] = React.useState(true);
      return <>
        <button onClick={() => { setTarget('models'); setOpen(true); }}>Open models from the window bridge</button>
        <SettingsModal isOpen={open} target={target} onNavigate={setTarget} onClose={() => { close(); setOpen(false); }} theme="light" onToggleTheme={() => {}} />
      </>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => root.render(<QueryClientProvider client={client}><SettingsWindow /></QueryClientProvider>));
    return close;
  }

  async function press(label: string) {
    const target = Array.from(host.querySelectorAll('button')).find(element => element.textContent?.includes(label));
    expect(target).toBeDefined();
    await act(async () => target!.click());
  }
  const mutations = () => calls.filter(({ url }) => url === '/setup/select' || url === '/setup/download');
  // ready sets are chosen in the YuE2 card now; Done saves a hand-picked quantisation per role
  async function chooseNextBackbone() {
    const summary = [...host.querySelectorAll('summary')].find(element => element.textContent?.includes('Custom set by role'));
    if (!summary?.closest('details')?.open) await act(async () => summary!.click());
    const role = [...host.querySelectorAll<HTMLInputElement>('input[role="combobox"]')].find(field => field.value.startsWith('Q8_0'))!;
    await act(async () => role.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>(`[role="listbox"][aria-label="${role.getAttribute('aria-label')}"] [role="option"]`)]
      .find(option => option.textContent?.startsWith('Q6_K'))!.click());
  }

  it('keeps the last settings section in a keyboard-focusable scroll area below the sidebar title', async () => {
    await mountSettings({ initialTarget: 'account' });
    const nav = host.querySelector('nav')!;
    const list = nav.querySelector<HTMLElement>('[role="group"]')!;
    expect(list.classList.contains('min-h-0')).toBe(true);
    expect(list.classList.contains('overflow-y-auto')).toBe(true);
    expect(list.previousElementSibling?.textContent).toBe('settings');
    expect(list.tabIndex).toBe(0);
    list.focus();
    expect(document.activeElement).toBe(list);

    const last = list.querySelector<HTMLButtonElement>('button:last-child')!;
    expect(last.textContent).toContain('aboutSectionHint');
    last.focus();
    expect(document.activeElement).toBe(last);
    await act(async () => last.click());
    expect(host.querySelector('#settings-page-title')?.textContent).toBe('about');
  });

  it.each([['none', 'CrisperWhisper 2.0 Turbo'], ['parakeet', 'Parakeet']])('selects the karaoke engine for %s without replacing a saved choice', async (provider, label) => {
    await mountSettings({ initialTarget: 'models:karaoke', karaoke: { provider, openrouter_model: null } });
    const active = [...host.querySelectorAll('button[aria-pressed="true"]')];
    expect(active.some(button => button.textContent?.includes(label))).toBe(true);
  });

  const crisper = { kind: 'model', id: 'crisperwhisper-turbo', label: 'CrisperWhisper', bytes: 1024, installed: false };
  const asr = { kind: 'model', id: 'qwen3-asr-06b-q8', label: 'ASR', bytes: 2048, variant_bytes: 4096, installed: true };
  const aligner = { kind: 'model', id: 'qwen3-align-06b-q8', label: 'Aligner', bytes: 2048, installed: true };
  const whisperPicker = () => host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label*="CrisperWhisper"]');
  async function whisperOptions() {
    await act(async () => whisperPicker()!.click());
    return [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label*="CrisperWhisper"] [role="option"]')];
  }

  it.each([
    { assets: [crisper] },
    { assets: [asr, crisper] },
    { assets: [{ ...asr, variant_bytes: undefined }, aligner, crisper] },
    { assets: [{ ...asr, variant_bytes: 0 }, aligner, crisper] },
  ])('keeps the original Whisper control without advertised pair support ($#)', async ({ assets }) => {
    await mountSettings({ initialTarget: 'models:karaoke', karaokeStatus: () => response({ provider: 'whisper', assets }) });
    expect([...host.querySelectorAll('button[aria-pressed="true"]')].some(button => button.textContent === 'CrisperWhisper 2.0 Turbo')).toBe(true);
    expect(whisperPicker()).toBeNull();
    expect(host.textContent).not.toContain('Qwen3-ASR');
  });

  it('defaults to Crisper, saves either model and manages the Qwen pair under the ASR id', async () => {
    let saved: string | null = null;
    const writes: unknown[] = [];
    await mountSettings({ initialTarget: 'models:karaoke', karaokeStatus: init => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        saved = body.whisper_model === crisper.id ? null : body.whisper_model;
      }
      return response({ provider: 'whisper', whisper_model: saved, assets: [asr, aligner, crisper],
        set: { ready: saved === asr.id, with_model: true, bytes: 4096, installed_bytes: 4096 } });
    } });
    expect(whisperPicker()!.value).toContain('CrisperWhisper');
    expect(whisperPicker()!.getAttribute('aria-label')).toContain('Qwen3-ASR');
    const options = await whisperOptions();
    expect(options).toHaveLength(2);
    expect(options[1].textContent).toContain('Qwen3-ASR + ForcedAligner ✓ · 4 kB');
    await act(async () => options[1].click());
    expect(whisperPicker()!.value).toContain('Qwen3-ASR');
    for (const action of ['remove', 'download']) {
      const button = whisperPicker()!.closest('.scroll-mt-4')!.querySelector<HTMLButtonElement>(`button[title="${action}"]`)!;
      await act(async () => button.click());
      const url = action === 'remove' ? '/v1/karaoke/remove' : '/v1/karaoke/install';
      expect(JSON.parse(String(calls.find(call => call.url === url)?.init?.body))).toEqual({ asset_id: 'whisper', model_id: asr.id });
    }
    const [first] = await whisperOptions();
    await act(async () => first.click());
    expect(writes).toEqual([{ whisper_model: asr.id }, { whisper_model: crisper.id }]);
    expect(whisperPicker()!.value).toContain('CrisperWhisper');
  });

  it.each([
    { provider: 'whisper', saved: null, expected: 'CrisperWhisper' },
    { provider: 'parakeet', saved: null, expected: 'CrisperWhisper' },
    { provider: 'parakeet', saved: undefined, expected: 'CrisperWhisper' },
    { provider: 'whisper', saved: asr.id, expected: 'Qwen3-ASR + ForcedAligner' },
  ])('restores incomplete Qwen and follows $provider / $saved after a refused change', async ({ provider, saved, expected }) => {
    const writes: unknown[] = [];
    await mountSettings({ initialTarget: 'models:karaoke', karaokeStatus: init => {
      if (init?.method === 'PUT') {
        writes.push(JSON.parse(String(init.body)));
        return response({ error: 'Rejected' }, 409);
      }
      return response({
        provider: writes.length ? provider : 'whisper',
        whisper_model: writes.length ? saved : asr.id,
        assets: [asr, { ...aligner, installed: false }, crisper],
      });
    } });
    expect(whisperPicker()!.value).toContain('Qwen3-ASR + ForcedAligner');
    expect(whisperPicker()!.value).not.toContain('✓');
    const [first] = await whisperOptions();
    await act(async () => first.click());
    expect(writes).toEqual([{ whisper_model: crisper.id }]);
    expect(whisperPicker()!.value).toContain(expected);
  });

  it('opens the karaoke group of Models and scrolls to it for the models:karaoke target', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await mountSettings({ initialTarget: 'models:karaoke' });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(scroll).toHaveBeenCalledOnce();
      expect((scroll.mock.contexts[0] as HTMLElement).textContent).toContain('karaokeSection');
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('opens Models and engines, with the engines and their update plan, for the notification action target', async () => {
    await mountSettings({ initialTarget: 'engines:updates' });
    expect(host.querySelector('h3')?.textContent).toBe('Models and engines');
    expect(host.querySelector('section[aria-label="Models and engines"]')).not.toBeNull();
    expect(host.querySelector('[data-value="engines"]')?.getAttribute('aria-checked')).toBe('true');
    expect([...host.querySelectorAll('summary')].some(summary => summary.textContent?.includes('updateSettingsEntry'))).toBe(false);
  });

  it.each([
    ['models:local', 'models', '[data-model="local"]'],
    ['models:acestep-cpp', 'models', '[data-model="acestep-cpp"]'],
    ['models:minimaxmusic-cpp', 'models', '[data-model="minimaxmusic-cpp"]'],
    ['engines:local', 'engines', '[data-engine="local"]'],
  ])('opens %s on the %s tab and scrolls to its card or engine', async (initialTarget, tab, selector) => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await mountSettings({ initialTarget });
      expect(host.querySelector(`[data-value="${tab}"]`)?.getAttribute('aria-checked')).toBe('true');
      expect(scroll.mock.contexts).toContain(host.querySelector(selector));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('shows progress and can cancel a different YuE2 set after reopening Settings', async () => {
    await mountSettings({ installed: false, selectedProfile: true });
    const nextSet = host.querySelector<HTMLInputElement>('[data-model="local"] input[value="next"]')!;
    await act(async () => nextSet.click());
    await press('Download ·');
    expect(JSON.parse(String(mutations()[0].init?.body))).toEqual({ profile_id: 'next' });
    await press('done');
    expect(host.querySelector('[data-model="local"]')).toBeNull();

    await press('Open models from the window bridge');
    const card = host.querySelector('[data-model="local"]')!;
    expect(card.querySelector<HTMLInputElement>('input[value="previous"]')?.checked).toBe(true);
    const progress = card.querySelector('[role="progressbar"]');
    expect(progress?.getAttribute('aria-valuenow')).toBe('50');
    expect(progress?.closest('details:not([open]), [hidden]')).toBeNull();
    const cancel = [...card.querySelectorAll('button')].find(button => button.textContent === 'cancelDownload')!;
    expect(cancel?.closest('details:not([open]), [hidden]')).toBeNull();
    await act(async () => cancel.click());
    expect(calls.filter(({ url }) => url === '/setup/cancel')).toHaveLength(1);
    expect(card.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('folds the own set by default and groups both folders under Storage', async () => {
    await mountSettings();
    const card = host.querySelector('[data-model="local"]')!;
    const details = [...card.querySelectorAll('details')].find(element => element.querySelector('summary')?.textContent === 'Details');
    const roles = [...details!.querySelectorAll('details')].find(element => element.querySelector('summary')?.textContent === 'Custom set by role');
    expect(details?.open).toBe(false);
    expect(roles?.open).toBe(false);
    expect(details?.querySelector('[data-testid="own-model-panel"]')).not.toBeNull();
    expect(roles?.querySelector('input[role="combobox"]')).not.toBeNull();

    const storageSections = host.querySelectorAll('section[aria-label="Storage"]');
    expect(storageSections).toHaveLength(1);
    const storage = storageSections[0];
    expect(storage.closest('[hidden]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-value="storage"]')!.click());
    expect(storage.closest('[hidden]')).toBeNull();
    expect(storage.querySelector('h3')).toBeNull();
    expect(card.closest('[hidden]')).not.toBeNull();
    expect(storage.textContent).toContain('/studio-models');
    expect(storage.textContent).toContain('/studio-data');
    expect([...storage.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Move to another folder', 'openFolder', 'useExistingModels']);
  });

  it('shows the cover model chooser on Covers and not on Cloud and network', async () => {
    await mountSettings({ initialTarget: 'covers' });
    expect([...host.querySelectorAll('h4')].some(heading => heading.textContent?.includes('What draws the covers'))).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="coverArt"]')?.value).toBe('Test cover engine');

    await press('Cloud and network');
    expect(host.textContent).not.toContain('What draws the covers');
    expect(host.querySelector('input[aria-label="coverArt"]')).toBeNull();
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    expect(calls.filter(({ url }) => url === '/v1/configuration')).toHaveLength(1);
  });

  const cloudCatalog = async () => response({ models: [], suggested });
  async function enterKey(container: ParentNode) {
    await enterInput(container.querySelector<HTMLInputElement>('input[type="password"]')!, 'sk-or-test');
  }

  it.each([
    { provider: 'parakeet', model: null, assistantProvider: 'none', assistantModel: null },
    { provider: 'open_router', model: 'chosen/recogniser', assistantProvider: 'open_router', assistantModel: 'chosen/assistant' },
    { provider: 'open_router', model: null, assistantProvider: 'open_router', assistantModel: null },
  ])('saves a key without changing the live karaoke provider ($provider) or its saved model ($model)', async ({ provider, model, assistantProvider, assistantModel }) => {
    const karaoke = { provider, openrouter_model: model };
    const assistant = { provider: assistantProvider, openrouter_model: assistantModel };
    const cover = { ...cloudCover, cloud_model: null as string | null };
    vi.mocked(saveOpenRouterKey).mockClear();
    await mountSettings({
      initialTarget: 'cloud',
      selections: [
        { ...cloudCover, capability: 'prompt_enhancement' },
        { ...cloudCover, capability: 'speech_to_text' },
        cover,
      ],
      readCloudCatalog: cloudCatalog,
      karaoke,
      assistant,
    });
    const changed = vi.fn();
    window.addEventListener('yue:settings-changed', changed, { once: true });
    await enterKey(host);
    await press('saveKey');

    expect(saveOpenRouterKey).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
    expect(calls.filter(({ url }) => url.startsWith('/v1/openrouter')).map(({ url, init }) => [url, init?.method])).toEqual([
      ['/v1/openrouter/settings', undefined],
      ['/v1/openrouter/settings', 'PUT'],
      ['/v1/openrouter/catalog/refresh', 'POST'],
      [defaultsUrl, 'POST'],
    ]);
    const fillsKaraoke = provider === 'open_router' && model === null;
    const fillsAssistant = assistantProvider === 'open_router' && assistantModel === null;
    expect(karaoke).toEqual({ provider, openrouter_model: fillsKaraoke ? suggested.speech_to_text : model });
    expect(assistant).toEqual({ provider: assistantProvider, openrouter_model: fillsAssistant ? suggested.prompt_enhancement : assistantModel });
    expect(cover).toEqual({ ...cloudCover, cloud_model: suggested.cover_art });
    expect(calls.filter(({ url }) => url === defaultsUrl)).toEqual([{ url: defaultsUrl, init: { method: 'POST' } }]);
    expect(calls.filter(({ init }) => init?.method === 'PUT').map(({ url }) => url)).toEqual(['/v1/openrouter/settings']);
  });

  it.each(['assistantSection', 'karaokeSection'])('runs the shared key-save flow from %s', async section => {
    vi.mocked(saveOpenRouterKey).mockClear();
    const karaoke = { provider: 'open_router', openrouter_model: null as string | null };
    const assistant = { provider: 'open_router', openrouter_model: null as string | null };
    await mountSettings({ karaoke, assistant, readCloudCatalog: cloudCatalog });
    await press(section);
    const headers = ['assistantSection', 'karaokeSection'].map(label =>
      [...host.querySelectorAll('button')].find(button => button.textContent?.startsWith(label))!);
    const card = headers[section === 'assistantSection' ? 0 : 1].parentElement!;
    for (const header of headers) expect(header.textContent).toContain('notInstalledSuffix');
    await enterKey(card);
    const saveButton = [...card.querySelectorAll('button')].find(button => button.textContent === 'save')!;
    await act(async () => saveButton.click());
    expect(saveOpenRouterKey).toHaveBeenCalledOnce();
    expect(calls.filter(({ url }) => url === '/v1/openrouter/catalog/refresh')).toHaveLength(1);
    expect(calls.filter(({ url }) => url === defaultsUrl)).toEqual([{ url: defaultsUrl, init: { method: 'POST' } }]);
    expect(calls.filter(({ init }) => init?.method === 'PUT').map(({ url }) => url)).toEqual(['/v1/openrouter/settings']);
    expect(karaoke.openrouter_model).toBe(suggested.speech_to_text);
    expect(assistant.openrouter_model).toBe(suggested.prompt_enhancement);
    for (const header of headers) {
      expect(header.textContent).not.toContain('notInstalledSuffix');
      expect(header.textContent).toContain('installed');
    }
  });

  it('shows the key requirement and links to Cloud when Covers uses OpenRouter without a key', async () => {
    await mountSettings({ initialTarget: 'covers', selections: [cloudCover] });
    expect(host.textContent).toContain('To draw covers through OpenRouter, add a key in Cloud and network.');
    expect(host.textContent).not.toContain('noCatalogModelForCapability');
    expect(calls.some(({ url }) => url === '/v1/openrouter/catalog')).toBe(false);
    const navigate = vi.fn();
    window.addEventListener('yue:open-settings', navigate, { once: true });
    await press('Open cloud settings');
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ detail: 'cloud' }));
  });

  it.each([200, 503])('waits for a successful catalogue read before reporting no cover models (%s)', async status => {
    const pending = deferred<Response>();
    await mountSettings({
      initialTarget: 'covers', configured: true, selections: [cloudCover],
      readCloudCatalog: () => pending.promise,
    });
    expect(host.textContent).toContain('Loading the model list…');
    expect(host.textContent).not.toContain('noCatalogModelForCapability');
    await act(async () => pending.resolve(response(emptyCloudCatalog, status)));
    expect(host.textContent).not.toContain('Loading the model list…');
    expect(host.textContent?.includes('noCatalogModelForCapability')).toBe(status === 200);
    if (status !== 200) expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it('returns to the requested page after a manual tab change and retains model edits', async () => {
    await mountSettings();
    await chooseNextBackbone();
    await press('account');
    expect(host.querySelector('h3')?.textContent).toBe('account');
    await press('Open models from the window bridge');
    expect(host.querySelector('h3')?.textContent).toBe('Models and engines');
    await press('done');
    expect(JSON.parse(mutations()[0].init?.body as string)).toEqual({ component_ids: next });
  });

  it('waits for the selection to save before closing, even after changing tabs', async () => {
    const close = await mountSettings();
    const pending = deferred<Response>();
    save = () => pending.promise;
    await chooseNextBackbone();
    await press('account');
    await press('done');
    expect(mutations()).toHaveLength(1);
    const [{ url, init }] = mutations();
    expect(url).toBe('/setup/select');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ component_ids: next });
    expect(close).not.toHaveBeenCalled();
    await act(async () => pending.resolve(response({})));
    expect(close).toHaveBeenCalledOnce();
  });

  it('leaves Settings open and preserves the error when selection fails', async () => {
    const close = await mountSettings();
    save = async () => response({ error: 'Cannot save selection' }, 409);
    await chooseNextBackbone();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-value="storage"]')!.click());
    await press('done');
    expect(host.querySelector('[data-value="models"]')?.getAttribute('aria-checked')).toBe('true');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not save the model set');
    await openDetails(host);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Cannot save selection');
    expect(close).not.toHaveBeenCalled();
    expect(mutations().map(({ url }) => url)).toEqual(['/setup/select']);
  });

  it('leaves an edited set with missing weights open without starting a download', async () => {
    const close = await mountSettings({ installed: false });
    await chooseNextBackbone();
    await press('done');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('downloadSelectedProfile');
    expect(close).not.toHaveBeenCalled();
    expect(mutations()).toEqual([]);
  });

  it('closes without persisting a prefilled recommendation that the user did not choose', async () => {
    const close = await mountSettings({ selected: false });
    await press('done');
    expect(close).toHaveBeenCalledOnce();
    expect(mutations()).toEqual([]);
  });
});

describe('optional capability readiness', () => {
  it('keeps the network error and shows the pinned archive and its exact local path', async () => {
    const url = 'https://github.com/timoncool/transcribe.cpp/releases/download/engine-0.2.1/transcribe-windows-cuda13-x64.zip';
    const path = 'D:\\Studio Data\\karaoke\\runtime\\transcribe-windows-cuda13-x64.zip';
    const error = 'Connection failed: invalid certificate';
    await mount(false, true, true, {
      active_download: { done: true, error, manual_archive: { url, path } },
    });
    await openDetails(host);
    expect(host.textContent).toContain(error);
    expect(host.textContent).toContain(path);
    expect(host.textContent).toContain('manualRuntimeHint');
    expect(host.querySelector('a[href="' + url + '"]')).not.toBeNull();
    expect(button('download')).not.toBeNull();
  });
  it('offers retry immediately when the accepted download fails before the first poll', async () => {
    await mount();
    install = async () => {
      status.active_download = { done: true, error: 'invalid certificate' };
      return response({ started: true });
    };
    await start();
    await openDetails(host);
    expect(host.textContent).toContain('invalid certificate');
    expect(button('download')).not.toBeNull();
    expect(button('cancelDownload')).toBeNull();
  });

  it('shows only the captioner download size when MOSS weights already exist', async () => {
    const weights = 5_188_223_648;
    const captioner = 4_268_241;
    await mount(false, true, true, {
      assets: [
        { id: 'moss-lm-q4', label: 'MOSS-Music 8B', kind: 'runtime', bytes: weights, installed: true },
        { id: 'ace-caption', label: 'Captioner', kind: 'runtime', bytes: captioner, installed: false },
      ],
      set: { bytes: weights + captioner, installed_bytes: weights, ready: false, files: 2 },
    });
    expect(host.textContent).toContain('download · 4 MB');
    expect(host.textContent).not.toContain('4.8 GB');
  });

  it('does not mistake installed weights for a usable native runtime', async () => {
    await mount();
    expectReady(false);
  });

  it('accepts authoritative readiness for a custom GGUF without installed catalog weights or byte totals', async () => {
    await mount(true, false);
    expectReady(true);
  });

  it('retains the byte-based row fallback for servers without set readiness', async () => {
    await mount(false, true, false);
    expectReady(true);
  });

  it.each([false, true])('masks stale readiness until model save/reload returns readiness %s', async ready => {
    await mount(true);
    const write = deferred<Response>();
    const reload = deferred<Response>();
    save = () => write.promise;
    await selectModel();
    expectReady(false);
    expect(modelField().disabled).toBe(true);
    expect(button('download')!.disabled).toBe(true);
    expect(JSON.parse(calls.find(call => call.url === '/settings')!.init!.body as string)).toEqual({ managed_model: 'other-model' });
    readStatus = () => reload.promise;
    await act(async () => write.resolve(response({})));
    expectReady(false);
    expect(modelField().disabled).toBe(true);
    status.chosen_model = 'other-model';
    status.set = { ready };
    await act(async () => reload.resolve(response(structuredClone(status))));
    expectReady(ready);
    expect(modelField().disabled).toBe(false);
    expect(modelField().value).toMatch(/^Other model ·/);
  });

  it.each(['before save', 'during save'])('ignores a stale poll begun %s after the saved model refresh completes', async timing => {
    vi.useFakeTimers();
    await mount(true);
    // Starting installation enables polling, but the model selector remains
    // available while the installation request is still being acknowledged.
    const installReply = deferred<Response>();
    install = () => installReply.promise;
    await start();
    const stale = deferred<Response>();
    const oldStatus = structuredClone(status);
    readStatus = () => stale.promise;
    if (timing === 'before save') {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    const write = deferred<Response>();
    save = () => write.promise;
    await selectModel();
    if (timing === 'during save') {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    expect(calls.filter(call => call.url === '/status')).toHaveLength(2);
    status.chosen_model = 'other-model';
    status.set = { ready: false };
    readStatus = undefined;
    await act(async () => write.resolve(response({})));
    expectReady(false);
    expect(modelField().disabled).toBe(false);
    await act(async () => stale.resolve(response(oldStatus)));
    expectReady(false);
    expect(modelField().value).toMatch(/^Other model ·/);
    await act(async () => installReply.resolve(response({ started: true })));
    expectReady(false);
  });

  it.each(['HTTP', 'network'])('does not reuse old readiness when model status refresh has a %s failure', async kind => {
    await mount(true);
    readStatus = kind === 'HTTP'
      ? async () => response({ error: 'Status unavailable' }, 503)
      : async () => { throw new Error('Status unreachable'); };
    await selectModel();
    expect(host.textContent).toContain('Could not check the component');
    await openDetails(host);
    expect(host.textContent).toContain(kind === 'HTTP' ? 'Status unavailable' : 'Status unreachable');
    expectReady(false);
    expect(modelField().disabled).toBe(false);
    expect(button('download')!.disabled).toBe(false);
  });

  it.each(['HTTP', 'network'])('shows a model save %s failure, refreshes status, and restores the saved selection', async kind => {
    await mount(true);
    save = kind === 'HTTP'
      ? async () => response({ error: 'Model refused' }, 400)
      : async () => { throw new Error('Save unreachable'); };
    await selectModel();
    await openDetails(host);
    expect(host.textContent).toContain(kind === 'HTTP' ? 'Model refused' : 'Save unreachable');
    expect(calls.filter(call => call.url === '/status')).toHaveLength(2);
    expect(modelField().disabled).toBe(false);
    expect(modelField().value).toMatch(/^Text model/);
    expectReady(true);
  });
});

describe('optional capability installation', () => {
  it('ends starting after eight seconds despite repeated inactive polls', async () => {
    vi.useFakeTimers();
    await mount();
    await start();
    expect(button('cancelDownload')).not.toBeNull();
    for (let seconds = 0; seconds < 8; seconds++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    expect(calls.filter(call => call.url === '/status').length).toBeGreaterThan(4);
    expect(button('cancelDownload')).toBeNull();
    expect(button('download')).not.toBeNull();
  });

  it.each(['HTTP', 'network'])('ends starting immediately on an install %s failure', async kind => {
    await mount();
    install = kind === 'HTTP'
      ? async () => response({ error: 'Install refused' }, 400)
      : async () => { throw new Error('Install unreachable'); };
    await start();
    expect(host.textContent).toContain('Could not download the component');
    await openDetails(host);
    expect(host.textContent).toContain(kind === 'HTTP' ? 'Install refused' : 'Install unreachable');
    expect(button('cancelDownload')).toBeNull();
    expect(button('download')).not.toBeNull();
  });

  it('hands starting to real progress and then to authoritative readiness', async () => {
    vi.useFakeTimers();
    await mount();
    status.active_download = { asset_id: 'native-runtime', downloaded_bytes: 25, total_bytes: 100, done: false };
    await start();
    expect(host.textContent).toContain('25%');
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(button('cancelDownload')).not.toBeNull();
    expect(host.textContent).toContain('25%');
    status.active_download = { asset_id: 'native-runtime', downloaded_bytes: 100, total_bytes: 100, done: true };
    status.set = { ready: true };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(button('cancelDownload')).toBeNull();
    expectReady(true);
  });

  it('ends starting immediately when an install completes before progress appears', async () => {
    await mount();
    status.set = { ready: true };
    await start();
    expect(button('cancelDownload')).toBeNull();
    expectReady(true);
  });
});

describe('optional capability reads', () => {
  const assistantEngines = [
    { id: 'managed', label: 'Managed' },
    { id: 'open_router', label: 'OpenRouter', device: false },
    { id: 'local', label: 'Local', device: false, byAddress: true },
  ];
  const assistantSettingsUrl = '/v1/assistant/status';
  const assistantRuntimeUrl = '/v1/assistant/runtime';

  async function mountAssistantGroup(children?: React.ComponentProps<typeof OptionalGroup>['children']) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<OptionalGroup title="Writing assistant" purpose="Write songs"
      engines={assistantEngines} statusUrl={assistantRuntimeUrl} settingsUrl={assistantSettingsUrl} installUrl="/install" serverField>
      {children}
    </OptionalGroup>));
    await act(async () => host.querySelector('button')!.click());
  }

  async function chooseProvider(label: string) {
    const tab = [...host.querySelectorAll('button')].find(button => button.textContent === label)!;
    await act(async () => tab.click());
  }

  it.each([true, false])('persists an explicit Local switch only if a URL is saved (%s)', async configured => {
    const settings = { provider: 'open_router', local_base_url: configured ? 'http://localhost:1234/v1' : null, local_model: configured ? 'saved-model' : null };
    const fetchAssistant = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === assistantSettingsUrl) {
        if (init?.method === 'PUT') Object.assign(settings, JSON.parse(init.body as string));
        return response(settings);
      }
      return response({
        provider: settings.provider, set: { ready: true },
        assets: [{ id: 'native-runtime', label: 'Native runtime', kind: 'runtime' }],
      });
    });
    vi.stubGlobal('fetch', fetchAssistant);
    await mountAssistantGroup();
    await chooseProvider('Local');

    const writes = fetchAssistant.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(writes.map(([url, init]) => [url, JSON.parse(init!.body as string)])).toEqual(
      configured ? [[assistantSettingsUrl, { provider: 'local' }]] : [],
    );
    expect(settings.provider).toBe(configured ? 'local' : 'open_router');
  });

  it('serializes provider saves and skips selections superseded before their write', async () => {
    const localWrite = deferred<Response>();
    const writes: string[] = [];
    let provider = 'open_router';
    const fetchAssistant = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === assistantSettingsUrl) {
        if (init?.method !== 'PUT') return response({ local_base_url: 'http://localhost:1234/v1' });
        const { provider: selected } = JSON.parse(init.body as string);
        writes.push(selected);
        if (selected === 'local') await localWrite.promise;
        provider = selected;
      }
      return response({
        provider, set: { ready: provider === 'open_router' },
        assets: [{ id: 'native-runtime', label: 'Native runtime', kind: 'runtime' }],
      });
    });
    vi.stubGlobal('fetch', fetchAssistant);
    await mountAssistantGroup();

    await chooseProvider('Local');
    expect(writes).toEqual(['local']);
    await chooseProvider('Managed');
    await chooseProvider('OpenRouter');
    expect(writes).toEqual(['local']);
    await act(async () => localWrite.resolve(response({})));
    expect(writes).toEqual(['local', 'open_router']);
    expect(provider).toBe('open_router');
    expect(host.querySelector('button')!.textContent).not.toContain('notInstalledSuffix');
  });

  it('saves a newer provider without waiting for the superseded Local address lookup', async () => {
    const addressLookup = deferred<Response>();
    const writes: string[] = [];
    let provider = 'managed';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === assistantSettingsUrl) {
        if (init?.method !== 'PUT') return addressLookup.promise;
        provider = JSON.parse(init.body as string).provider;
        writes.push(provider);
      }
      return response({ provider, assets: [{ id: 'native-runtime', kind: 'runtime' }] });
    }));
    await mountAssistantGroup();

    await chooseProvider('Local');
    await chooseProvider('OpenRouter');
    const writesBeforeLookup = [...writes];
    await act(async () => addressLookup.resolve(response({ local_base_url: 'http://localhost:1234/v1' })));

    expect(writesBeforeLookup).toEqual(['open_router']);
    expect(writes).toEqual(['open_router']);
  });

  it('keeps provider saves ordered and skips superseded choices across remounts', async () => {
    const localWrite = deferred<Response>();
    const writes: string[] = [];
    let provider = 'open_router';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === assistantSettingsUrl) {
        if (init?.method !== 'PUT') return response({ local_base_url: 'http://localhost:1234/v1' });
        const { provider: selected } = JSON.parse(init.body as string);
        writes.push(selected);
        if (selected === 'local') await localWrite.promise;
        provider = selected;
      }
      return response({ provider, assets: [{ id: 'native-runtime', kind: 'runtime' }] });
    }));
    await mountAssistantGroup();
    await chooseProvider('Local');
    await chooseProvider('Managed');

    await act(async () => root.unmount());
    host.remove();
    await mountAssistantGroup();
    await chooseProvider('OpenRouter');
    const writesBeforeRelease = [...writes];
    await act(async () => localWrite.resolve(response({})));

    expect(provider).toBe('open_router');
    expect(writesBeforeRelease).toEqual(['local']);
    expect(writes).toEqual(['local', 'open_router']);
  });

  it('refreshes the Models card after a discovered Local model is saved', async () => {
    vi.useFakeTimers();
    const { AssistantExtras } = await vi.importActual<typeof import('./AssistantSettings')>('./AssistantSettings');
    const model = 'server-model';
    const saveModel = deferred<Response>();
    const settings = { provider: 'open_router', local_base_url: 'http://localhost:1234/v1', local_model: null as string | null };
    const fetchAssistant = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/v1/assistant/local-models?')) return response({ models: [model] });
      if (url === assistantSettingsUrl) {
        if (init?.method === 'PUT') {
          const patch = JSON.parse(init.body as string);
          if (patch.local_model) await saveModel.promise;
          Object.assign(settings, patch);
        }
        return response({ ...settings });
      }
      if (url === assistantRuntimeUrl) return response({
        provider: settings.provider, set: { ready: settings.provider === 'open_router' || Boolean(settings.local_model) },
        assets: [{ id: 'native-runtime', label: 'Native runtime', kind: 'runtime' }],
      });
      return response({});
    });
    vi.stubGlobal('fetch', fetchAssistant);
    const badge = () => host.querySelector('button')!.textContent;
    try {
      await mountAssistantGroup(engine => <QueryClientProvider client={queryClient}>
        <AssistantExtras engine={engine} />
      </QueryClientProvider>);
      await chooseProvider('Local');
      expect(badge()).toContain('notInstalledSuffix');
      await act(async () => { await vi.advanceTimersByTimeAsync(700); });
      await act(async () => host.querySelector<HTMLInputElement>('input[aria-label="assistantModel"]')!.click());
      const option = document.querySelector<HTMLElement>('[role="option"]')!;
      expect(option.textContent).toBe(model);
      await act(async () => option.click());
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(badge()).toContain('notInstalledSuffix');
      await act(async () => saveModel.resolve(response({})));
      expect(settings.local_model).toBe(model);
      expect(badge()).not.toContain('notInstalledSuffix');
      expect(badge()).toContain('installed');
    } finally {
      queryClient.clear();
    }
  });

  it('retries Local readiness on the next status poll after a runtime read fails', async () => {
    const queryKey = ['assistant-status'];
    const settings = { provider: 'local', local_base_url: 'http://localhost:1234/v1', local_model: null };
    const savedSettings = { ...settings, local_model: 'server-model' };
    let ready = false;
    let runtimeUnavailable = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url !== assistantRuntimeUrl) return response({});
      if (runtimeUnavailable) return response({ error: 'Runtime status unavailable' }, 503);
      return response({ provider: 'local', set: { ready }, assets: [{ id: 'native-runtime', kind: 'runtime' }] });
    }));
    const badge = () => host.querySelector('button')!.textContent;
    queryClient.setQueryData(queryKey, settings);
    try {
      await mountAssistantGroup();
      expect(badge()).toContain('notInstalledSuffix');

      ready = true;
      runtimeUnavailable = true;
      await act(async () => { queryClient.setQueryData(queryKey, savedSettings); });
      expect(badge()).toContain('notInstalledSuffix');
      expect(host.textContent).toContain('Could not check the component');

      runtimeUnavailable = false;
      await act(async () => { queryClient.setQueryData(queryKey, savedSettings); });
      expect(badge()).toContain('installed');
      expect(badge()).not.toContain('notInstalledSuffix');
      expect(host.textContent).not.toContain('Could not check the component');
    } finally {
      queryClient.clear();
    }
  });

  it('ignores cloud readiness returned after switching providers', async () => {
    let provider = 'open_router';
    let nextStatus: Promise<Response> | undefined;
    const runtimeStatus = () => ({
      provider, set: { ready: provider === 'open_router' },
      assets: [{ id: 'native-runtime', label: 'Native runtime', kind: 'runtime' }],
    });
    const fetchAssistant = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === assistantRuntimeUrl) {
        const pending = nextStatus;
        nextStatus = undefined;
        return pending ?? response(runtimeStatus());
      }
      if (url === assistantSettingsUrl && init?.method === 'PUT') provider = JSON.parse(init.body as string).provider;
      return response({});
    });
    vi.stubGlobal('fetch', fetchAssistant);
    await mountAssistantGroup();

    const badge = () => host.querySelector('button')!.textContent;
    expect(badge()).toContain('installed');
    const stale = deferred<Response>();
    const oldStatus = runtimeStatus();
    nextStatus = stale.promise;
    await act(async () => window.dispatchEvent(new Event('yue:settings-changed')));
    expect(nextStatus).toBeUndefined();
    await chooseProvider('Managed');
    expect(badge()).toContain('notInstalledSuffix');
    await act(async () => stale.resolve(response(oldStatus)));
    expect(badge()).toContain('notInstalledSuffix');
  });

  it('a page drawn again with the same engines does not ask the group again', async () => {
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/status') asked += 1;
      return response({ provider: 'managed', runtime: 'cpu', assets: [] });
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const draw = () => root.render(<OptionalGroup title="Writing assistant" purpose="Write songs" statusUrl="/status" installUrl="/install" engines={[{ id: 'managed', label: 'Text engine' }]} embedded />);
    await act(async () => draw());
    const first = asked;
    expect(first).toBeGreaterThanOrEqual(1);
    for (let again = 0; again < 5; again++) await act(async () => draw());
    expect(asked).toBe(first);
  });
});

describe('where each part runs', () => {
  it('keeps column headers and labels all three paths in one row per model', async () => {
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<WhereItRuns trainingVram={null} />));
    await act(async () => host.querySelector('summary')!.click());

    const labels = ['hubColNvidia', 'hubColOther', 'hubColNone'];
    const values = { cuda: 'CUDA', vulkan: 'Vulkan', cpu: 'hubOnCpu', none: 'hubNotHere' };
    expect(host.querySelectorAll('table')).toHaveLength(1);
    expect([...host.querySelectorAll('thead th[scope="col"]')].map(header => header.textContent))
      .toEqual(['hubColPart', ...labels]);
    const rows = host.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(WHERE_IT_RUNS.length);
    WHERE_IT_RUNS.forEach(({ part, name, nvidia, other, none }, index) => {
      expect(host.textContent!.split(name)).toHaveLength(2);
      expect(rows[index].querySelector('th[scope="row"]')?.textContent).toBe(`${part} · ${name}`);
      const cells = [...rows[index].querySelectorAll('td')];
      expect(cells.map(cell => cell.querySelector('[aria-hidden="true"]')?.textContent)).toEqual(labels);
      expect(cells.map(cell => cell.lastElementChild?.textContent)).toEqual([values[nvidia], values[other], values[none]]);
    });
  });

  it('says HT-Demucs and Mel-Band RoFormer compute on AMD and Intel cards through Vulkan', () => {
    const row = (name: string) => WHERE_IT_RUNS.find(entry => entry.name === name);
    expect(row('HT-Demucs')?.other).toBe('vulkan');
    expect(row('Mel-Band RoFormer')?.other).toBe('vulkan');
  });

  it('lists exactly the five separation engines', () => {
    const names = WHERE_IT_RUNS.filter(row => row.part === 'hubPartStems').map(row => row.name);
    expect(names.sort()).toEqual(['BS-RoFormer-SW', 'DeFormer M', 'DeFormer S', 'HT-Demucs', 'Mel-Band RoFormer']);
  });

  it.each(['DeFormer S', 'DeFormer M', 'BS-RoFormer-SW'])('shows the hardware paths for %s', name => {
    expect(WHERE_IT_RUNS.find(row => row.name === name)).toMatchObject({
      nvidia: 'cuda', other: 'vulkan', none: 'cpu',
    });
  });

  it('uses unique engine names as row keys', () => {
    expect(new Set(WHERE_IT_RUNS.map(row => row.name)).size).toBe(WHERE_IT_RUNS.length);
  });
});

it.each([0.9, 1, 1.2])('reveals only the clipped part of the current settings button across layout changes and reopening at zoom %s', async zoom => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (isOpen: boolean, target = 'about') => act(async () => root.render(
    <QueryClientProvider client={client}>
      <SettingsModal isOpen={isOpen} target={target} onNavigate={vi.fn()} onClose={vi.fn()} theme="light" onToggleTheme={vi.fn()} />
    </QueryClientProvider>
  ));
  let height = 300;
  let width = 0;
  const sidebar = 'nav [role="group"]';
  const chips = '.overflow-x-auto';
  const pageScroll = vi.spyOn(window, 'scrollTo');
  const scrollIntoView = vi.fn();
  const originalScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollIntoView;
  const originalZoom = document.documentElement.style.zoom;
  const screenRect = (x: number, y: number, w: number, h: number) =>
    new DOMRect(x * zoom, y * zoom, w * zoom, h * zoom);
  const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches(sidebar)) return screenRect(20, 80, height ? 200 : 0, height);
    if (this.matches(chips)) return screenRect(20, 80, width, width ? 30 : 0);
    const parent = this.parentElement;
    const last = this.matches(':last-child');
    if (parent?.matches(sidebar)) return screenRect(20, 80 + (last ? 500 : 0) - parent.scrollTop, 200, 50);
    if (parent?.matches(chips)) return screenRect(20 + (last ? 800 : 0) - parent.scrollLeft, 80, 100, 30);
    return new DOMRect();
  });
  try {
    document.documentElement.style.zoom = String(zoom);
    await render(true);
    const list = host.querySelector<HTMLElement>(sidebar)!;
    const row = host.querySelector<HTMLElement>(chips)!;
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="close"]')!;
    close.focus();
    expect(list.scrollTop).toBe(250);
    expect(row.scrollLeft).toBe(0);
    expect(row.querySelector('[aria-current="page"]')?.textContent).toBe('about');

    height = 0;
    width = 350;
    window.dispatchEvent(new Event('resize'));
    expect(row.scrollLeft).toBe(550);
    expect(list.scrollTop).toBe(250);
    row.scrollLeft = 580;
    window.dispatchEvent(new Event('resize'));
    expect(row.scrollLeft).toBe(580);
    row.scrollLeft = 100;
    await render(true);
    expect(row.scrollLeft).toBe(100);
    await render(true, 'account');
    expect(row.scrollLeft).toBe(0);
    expect(list.scrollTop).toBe(250);

    width = 0;
    height = 220;
    window.dispatchEvent(new Event('resize'));
    expect(list.scrollTop).toBe(0);
    expect(document.activeElement).toBe(close);
    await render(false);
    await render(true);
    expect(host.querySelector<HTMLElement>(sidebar)!.scrollTop).toBe(330);
    expect(pageScroll).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
  } finally {
    document.documentElement.style.zoom = originalZoom;
    bounds.mockRestore();
    pageScroll.mockRestore();
    if (originalScroll) Element.prototype.scrollIntoView = originalScroll;
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    client.clear();
  }
});

it('opens the settings after they were closed and closes them on Escape', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const render = (isOpen: boolean) => act(async () => root.render(<QueryClientProvider client={client}>
    <SettingsModal isOpen={isOpen} target="about" onNavigate={vi.fn()} onClose={onClose} theme="light" onToggleTheme={vi.fn()} />
  </QueryClientProvider>));
  try {
    await render(false);
    await render(true);
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
