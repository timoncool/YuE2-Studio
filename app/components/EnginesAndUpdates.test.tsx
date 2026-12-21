import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { EnginesAndUpdates } from './EnginesAndUpdates';
import { engineCardText } from '../i18n/engineCards';
import { modelPageLabels } from '../i18n/enginePage';
import { queryClient } from '../services/studioQueries';

const locale = vi.hoisted(() => ({ language: 'en' as 'de' | 'en' }));
vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: locale.language }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => queryClient.clear());

it.each(['en', 'de'] as const)('renders the engine settings in %s without optional status fields', async language => {
  locale.language = language;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/components') {
      return Response.json({ sequence: 12, published: '2026-11-23', source: 'built-in' });
    }
    return Response.json({ profiles: [], models: [] });
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>
    ));
    const label = modelPageLabels[language].engines;
    const panel = Array.from(host.querySelectorAll('section')).find(section => section.getAttribute('aria-label') === label);
    expect(panel?.hidden).toBe(false);
    expect(host.textContent).toContain(label);
    expect(host.textContent).not.toContain('undefined');
  } finally {
    await act(async () => root.unmount());
    locale.language = 'en';
    vi.unstubAllGlobals();
  }
});

it('only activates the catalogue version the user has reviewed', async () => {
  let applied = false;
  const snapshot = () => ({ sequence: applied ? 22 : 21, pending_sequence: applied ? null : 22,
    pending_changes: applied ? [] : ['Night Singer · Orchid'], source: 'downloaded', published: '2026-12-15' });
  const posts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === 'POST') posts.push(url);
    if (url === '/v1/components/apply/22') applied = true;
    if (url.startsWith('/v1/components')) return Response.json(snapshot());
    return Response.json({ profiles: [], models: [], plan: null });
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Night Singer · Orchid');
    expect(posts).toEqual([]);
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Apply catalogue')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(posts).toEqual(['/v1/components/apply/22']);
    expect(host.textContent).not.toContain('Apply catalogue');
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

const tab = (host: HTMLElement, value: 'models' | 'engines' | 'storage') =>
  host.querySelector<HTMLButtonElement>(`[role="radio"][data-value="${value}"]`)!;

const enginePanel = (host: HTMLElement) => host.querySelector<HTMLElement>('section[aria-label="Engines"]')!;

it.each([false, true])('checks the release plan after the catalogue refresh (older read pending: %s)', async (pendingPlan) => {
  let refreshed = 0;
  let finishRefresh!: () => void;
  let finishFirstPlan!: (response: Response) => void;
  let planReads = 0;
  const refreshResponse = new Promise<void>(resolve => { finishRefresh = resolve; });
  const firstPlan = new Promise<Response>(resolve => { finishFirstPlan = resolve; });
  const components = () => ({
    sequence: 12, published: '2026-11-23', source: refreshed ? 'downloaded' : 'built-in', checked_at: refreshed ? 1_795_400_000 : null,
    refresh_problem: refreshed ? null : 'unreachable', refresh_error: refreshed ? null : 'no answer',
  });
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/setup/update') {
      planReads += 1;
      if (pendingPlan && planReads === 1) return firstPlan;
      return Response.json({
        plan: { version: '5.0.1', updated: [], added: [], download: 0, freed: 1, show: true,
          retired: refreshed ? [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] : [] },
        job: null,
      });
    }
    if (url === '/v1/components') return Response.json(components());
    if (url === '/v1/components/refresh') {
      expect(options?.method).toBe('POST');
      await refreshResponse;
      refreshed += 1;
      return Response.json(components());
    }
    if (url.endsWith('/profiles')) return Response.json({ engine_installed: false, profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: false, models: [] });
    if (url === '/v1/music/native/acestep-cpp/runtime') return Response.json({ supported: true, installed: false, revision: 'd058cd86564abbad' });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Component catalogue no. 12');
    expect(host.textContent).toContain('the one built into this version');
    expect(host.textContent).toContain(engineCardText.en.catalogueUnreachable);
    expect(host.querySelector('[role="status"] button')?.textContent).toBe('Try again');
    expect(host.textContent).not.toContain('no answer.');
    expect(host.querySelector('[data-engine="acestep-cpp"]')?.textContent).toContain('d058cd86564a');
    const refresh = [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!;
    expect(refresh.closest('section')?.getAttribute('aria-label')).toBe('Engines');
    expect(host.querySelector('section[aria-label="Updates"]')).toBeNull();
    expect(host.textContent).not.toContain('OpenRouter');
    expect(host.textContent).not.toContain('Old engine');
    await act(async () => refresh.click());
    expect(refreshed).toBe(0);
    expect(planReads).toBe(1);
    await act(async () => finishRefresh());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(refreshed).toBe(1);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    expect(host.textContent).toContain('Old engine');
    if (pendingPlan) {
      await act(async () => finishFirstPlan(Response.json({
        plan: { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: false }, job: null,
      })));
      expect(host.textContent).toContain('Old engine');
    }
    expect(request.mock.calls.filter(([url]) => url === '/setup/update')).toHaveLength(2);
    for (const path of ['/v1/music/audio-cpp/models', '/v1/music/native/hotstep/profiles',
      '/v1/music/recipes/acemusic-cpp/profiles', '/v1/music/recipes/recipe-v1/profiles']) {
      expect(request.mock.calls.filter(([url]) => url === path)).toHaveLength(2);
    }
    expect(request.mock.calls.some(([url]) => String(url).startsWith('/v1/components/music-engines'))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('shows an unreachable warning if the failed refresh leaves no fresh outcome (stale rejection: %s)', async (stale) => {
  let statusReads = 0;
  const request = vi.fn(async (url: string) => {
    if (url === '/v1/components/refresh') {
      if (stale) throw new TypeError('Failed to fetch');
      return Response.json({ error: 'refresh failed' }, { status: 502 });
    }
    if (url === '/v1/components') {
      statusReads += 1;
      return Response.json({ sequence: 12, published: '2026-11-23', source: 'built-in', checked_at: 1_795_400_000,
        refresh_problem: stale ? 'rejected' : null, refresh_error: stale ? 'older refresh problem' : null });
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(statusReads).toBe(2);
    expect(host.textContent).toContain(engineCardText.en.catalogueUnreachable);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueRejected);
    expect(host.textContent).not.toContain('older refresh problem');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  { problem: 'not_found', repeated: false },
  { problem: 'rejected', repeated: false },
  { problem: 'rejected', repeated: true },
])('uses the $problem status when the manual refresh returns 502 (repeated: $repeated)', async ({ problem, repeated }) => {
  let checked = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/components/refresh') {
      checked = true;
      return Response.json({ error: 'raw refresh problem' }, { status: 502 });
    }
    if (url === '/v1/components') return Response.json({
      sequence: 12, published: '2026-11-23', source: 'built-in',
      refresh_problem: checked || repeated ? problem : null, refresh_error: checked || repeated ? 'raw refresh problem' : null,
    });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Component catalogue no. 12');
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(checked).toBe(true);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
    const notice = host.querySelector('[role="status"]');
    if (problem === 'not_found') {
      expect(notice).toBeNull();
    } else {
      expect(notice?.textContent).toContain(engineCardText.en.catalogueRejected);
      expect(notice?.querySelector('button')?.textContent).toBe('Try again');
      expect(notice?.querySelector('details:not([open])')?.textContent).toContain('raw refresh problem');
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps a manual rejection through a failed catalogue status read and clears it on recovery', async () => {
  let rejected = false;
  let recovered = false;
  let statusUnavailable = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/components/refresh') {
      rejected = true;
      return Response.json({ error: 'signature rejected' }, { status: 502 });
    }
    if (url === '/v1/components') {
      if (statusUnavailable) throw new TypeError('Failed to fetch');
      return Response.json({
        sequence: recovered ? 13 : 12, published: '2026-11-23', source: recovered ? 'downloaded' : 'built-in',
        refresh_problem: rejected && !recovered ? 'rejected' : null,
        refresh_error: rejected && !recovered ? 'signature rejected' : null,
      });
    }
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Check for updates')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain(engineCardText.en.catalogueRejected);
    expect(host.textContent).toContain('signature rejected');

    statusUnavailable = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['engine-page'] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    const warning = host.querySelector('[role="status"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain(engineCardText.en.catalogueRejected);
    expect(warning?.textContent).toContain('signature rejected');
    expect(warning?.querySelector('button')?.textContent).toBe('Try again');

    statusUnavailable = false;
    recovered = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ['engine-page'] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain('Component catalogue no. 13');
    expect(host.textContent).not.toContain(engineCardText.en.catalogueRejected);
    expect(host.textContent).not.toContain('signature rejected');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('puts a failed components read on the catalogue line without dropping the engine cards', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/v1/components') return Response.json({ error: 'Catalogue refused' }, { status: 500 });
    if (url === '/engine/options') return Response.json({ executable: '/engines/yue-server' });
    if (url.endsWith('/profiles')) return Response.json({ engine_installed: true, profiles: [] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates focus="engines:updates" /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('[data-engine="local"]')?.textContent).toContain('/engines/yue-server');
    expect(host.querySelector('[data-engine="acestep-cpp"]')?.textContent).toContain('acestep.cpp');
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const note = enginePanel(host).querySelector('[role="alert"]')!;
    expect(note.textContent).toContain('Could not read the engine state');
    expect(note.textContent).not.toContain('Diagnostics');
    await act(async () => [...note.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
    expect(note.textContent).toContain('Catalogue refused');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows one offline note, offers retry after three failed reads, and restores the model list on reconnect', async () => {
  vi.useFakeTimers();
  let reachable = false;
  let statusReads = 0;
  vi.stubGlobal('fetch', async (url: string, options?: RequestInit) => {
    if (url === '/setup/status' && new Headers(options?.headers).has('x-hub-skip')) statusReads += 1;
    if (!reachable) throw new TypeError('Failed to fetch');
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: true, models: [
      { id: 'heartmula', ready: false, install_path: '/v1/music/audio-cpp/models/install' },
    ] });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [] });
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    if (url === '/v1/components') return Response.json({
      sequence: 12, published: '2026-11-23', source: 'built-in', refresh_problem: 'unreachable',
    });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const download = () => host.querySelector<HTMLButtonElement>('section[aria-label="Models"] [data-engine="audio.cpp"] button');
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await advance(5);
    expect(statusReads).toBe(1);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('serviceUnavailable');
    expect(host.querySelector('[role="status"] button')).toBeNull();
    expect(host.querySelectorAll('[aria-hidden="true"] > .animate-pulse')).toHaveLength(4);
    expect(host.querySelector('[data-engine]')).toBeNull();
    await advance(2_000);
    expect(statusReads).toBe(2);
    expect(host.querySelector('[role="status"] button')).toBeNull();
    await advance(2_000);
    expect(statusReads).toBe(3);
    expect(host.querySelector('[role="status"] button')?.textContent).toBe('studioOfflineRetry');

    reachable = true;
    await advance(2_000);
    await advance(5);
    expect(host.textContent).not.toContain('serviceUnavailable');
    expect(download()?.matches(':disabled')).toBe(false);
    await act(async () => tab(host, 'engines').click());
    expect(enginePanel(host).hidden).toBe(false);
    expect(enginePanel(host).textContent).toContain(engineCardText.en.catalogueUnreachable);
    await act(async () => tab(host, 'models').click());

    reachable = false;
    await advance(2_000);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector('[role="status"] button')).toBeNull();
    expect(download()?.matches(':disabled')).toBe(true);
    expect(host.textContent).not.toContain(engineCardText.en.catalogueUnreachable);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(['acestep-cpp', 'minimaxmusic-cpp'])('updates the %s runtime only from the plan', async engine => {
  vi.useFakeTimers();
  const path = `/v1/music/native/${engine}`;
  const row = { part: 'native_music_runtime', id: engine, ids: [engine], name: 'Runtime',
    from: 'previous', to: 'current', bytes: 8 * 1024 ** 2, download: 8 * 1024 ** 2, reason_code: 'newer', reason: '' };
  let started = false;
  let installed = false;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === `${path}/profiles`) return Response.json({
      engine, engine_installed: true, runtime_update_available: !installed,
      profiles: [{ id: 'default', label: 'Default', ready: true, missing: [], total_bytes: 100 }],
    });
    if (url === `${path}/runtime`) return Response.json({
      supported: true, installed: true, revision: 'current', installed_revision: installed ? 'current' : 'previous',
    });
    if (url === '/setup/update/apply' && options?.method === 'POST') started = true;
    if (url === '/setup/update' || url === '/setup/update/apply') {
      const plan = { version: '5.5.0', updated: installed ? [] : [row], added: [], retired: [], download: installed ? 0 : row.download, freed: 0, show: !installed };
      const job = started ? { status: installed ? 'done' : 'running', error: null, updated: [row], added: [], active_native_runtime: { engine } } : null;
      return Response.json({ plan, job });
    }
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    if (url.endsWith('/profiles')) return Response.json({ profiles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const card = () => host.querySelector(`[data-model="${engine}"]`)!;
  const updates = () => host.querySelector('section[aria-label="Updates"]')!;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await advance(5);
    expect(card().textContent).toContain(engineCardText.en.ready);
    expect(card().textContent).not.toContain(engineCardText.en.runtimeUpdateAvailable);
    expect(card().textContent).not.toContain('previous');
    expect(card().textContent).not.toContain('current');
    expect(tab(host, 'models').getAttribute('aria-checked')).toBe('true');
    expect(tab(host, 'engines').textContent).toBe('Engines · 1');
    expect(updates().nextElementSibling?.getAttribute('role')).toBe('radiogroup');
    await act(async () => tab(host, 'engines').click());
    const runtime = enginePanel(host).querySelector(`[data-engine="${engine}"]`)!;
    expect(runtime.textContent).toContain('Engine version: previous');
    expect(runtime.textContent).toContain('Available version: current');
    expect(enginePanel(host).textContent).toContain('Check for updates');
    expect(updates().closest('[hidden]')).toBeNull();
    await act(async () => tab(host, 'storage').click());
    expect(updates().closest('[hidden]')).toBeNull();
    expect([...card().querySelectorAll('button')].some(button => button.textContent?.startsWith('updateApply'))).toBe(false);
    expect(updates().textContent).toContain('previouscurrent');
    const apply = [...updates().querySelectorAll('button')].filter(button => button.textContent?.startsWith('updateApply'));
    expect(apply.map(button => button.textContent)).toEqual(['updateApply · 8 MB']);
    expect(updates().textContent).not.toContain('Check for updates');
    await act(async () => apply[0].click());
    expect(request).toHaveBeenCalledWith('/setup/update/apply', expect.objectContaining({ method: 'POST' }));
    expect(request.mock.calls.some(([url, options]) => url === `${path}/runtime` && options?.method === 'POST')).toBe(false);
    expect(apply[0].disabled).toBe(true);
    expect(updates().textContent).toContain('cancelDownload');

    installed = true;
    await advance(1_005);
    expect(updates()).toBeNull();
    expect(tab(host, 'engines').textContent).toBe('Engines');
    await act(async () => tab(host, 'engines').click());
    expect(enginePanel(host).textContent).toContain('Up to date');
    expect(enginePanel(host).textContent).toContain('Check for updates');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('groups catalogue variants by family and retains unknown models under their task or the default', async () => {
  const recipe = { family: 'night', title: 'Night Singer', variant: 'Q4', lyrics: true, fields: [],
    attribution: { name: 'Night', url: 'https://night.test', license: 'https://night.test/license' } };
  const request = vi.fn(async (url: string) => {
    if (url === '/setup/update') return Response.json({ plan: { updated: [], added: [], retired: [] }, job: null });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [
      { id: 'stable_audio', name: 'Stable Audio 3 Small', ready: true, description: 'Generate a soundscape' },
      { id: 'new-svc', name: 'New singing voice', ready: false, task: 'voice_conversion', install_path: '/v1/music/audio-cpp/models/install' },
      { id: 'new-sound', name: 'New sound', ready: false },
      { id: 'night-low', recipe, ready: true },
      { id: 'night-high', recipe: { ...recipe, variant: 'Q8' }, ready: false },
    ] });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({ profiles: [
      { id: 'stable-audio-3-medium', label: 'Stable Audio 3 Medium · HOT-Step · BF16', ready: false, install_path: '/v1/music/native/hotstep/stable-audio-3/install' },
      { id: 'night-native', recipe: { ...recipe, variant: 'BF16', engine_title: 'Night Runtime' },
        ready: false, install_path: '/v1/music/native/hotstep/night-native/install' },
      { id: 'heartmula-mulacover', label: 'MuLaCover · HOT-Step · BF16', ready: false, install_path: null },
    ] });
    if (url.endsWith('/profiles') || url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const instrumental = host.querySelector('section[aria-label="Instrumentals and sound"]')!;
    const covers = host.querySelector('section[aria-label="Covers and voice"]')!;
    const grouped = host.querySelectorAll('ul[aria-label="Night Singer"]');
    expect(grouped).toHaveLength(1);
    expect(grouped[0].children).toHaveLength(3);
    expect(grouped[0].textContent).toContain('Night Runtime');
    expect(grouped[0].textContent).toContain('BF16');
    expect(grouped[0].textContent).toContain('Q8');
    expect(grouped[0].parentElement?.querySelector('a[href="https://night.test"]')?.textContent).toBe('Night');
    expect(grouped[0].parentElement?.querySelector('a[href="https://night.test/license"]')).toBeNull();
    const family = instrumental.querySelectorAll('ul[aria-label="Stable Audio 3"]');
    expect(family).toHaveLength(1);
    expect(family[0].previousElementSibling?.textContent).toBe('Stable Audio 3');
    expect([...family[0].children].map(row => row.getAttribute('data-engine'))).toEqual(['audio.cpp', 'hotstep']);
    expect(family[0].textContent).toContain('Generate a soundscape');
    const hotstep = family[0].querySelector('[data-engine="hotstep"]')!;
    expect(hotstep.textContent).toContain('BF16');
    expect([...hotstep.querySelectorAll('span')].some(badge => badge.textContent === 'HOT-Step' && badge.className.includes('bg-zinc-500/10'))).toBe(true);
    expect(instrumental.textContent).toContain('New sound');
    expect([...instrumental.querySelectorAll('h4')].some(heading => heading.textContent === 'New sound')).toBe(false);
    expect(covers.textContent).toContain('New singing voice');
    expect(covers.textContent).not.toContain('MuLaCover');
    expect(enginePanel(host).hidden).toBe(true);
    await act(async () => tab(host, 'engines').click());
    const toggle = enginePanel(host).querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute('aria-label')).toContain('(1)');
    await act(async () => toggle.click());
    await act(async () => tab(host, 'models').click());
    expect(covers.closest('[hidden]')).toBeNull();
    expect(covers.textContent).toContain('MuLaCover');
    expect(covers.textContent).toContain('Unavailable on this computer');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(['audio.cpp', 'hotstep', 'acemusic-cpp', 'recipe-v1'])('installs a recipe from the %s catalogue and cancels the selected download', async engine => {
  const native = engine === 'hotstep';
  const managed = engine === 'acemusic-cpp' || engine === 'recipe-v1';
  const path = managed ? '/v1/music/recipes/' + engine + '/install'
    : native ? '/v1/music/native/hotstep/night-high/install' : '/v1/music/audio-cpp/models/install';
  const cancel = native ? '/v1/music/native/hotstep/install' : path;
  const operations: [string, string, string][] = [];
  let installing = false;
  const profile = () => ({
    id: 'night-high', label: 'Night Singer · Runtime · Q8', labels: { en: 'Night Singer' }, roles: { model: 'night_model' },
    runtime_files: ['night-runtime'], runtime_installed: false, weights_installed: true, catalogue_sequence: 22,
    recipe: { family: 'night', title: 'Night Singer', variant: 'Q8', engine_title: 'Runtime', lyrics: true, fields: [] },
    ready: false, total_bytes: 1000, missing_bytes: 1000, installable: true, install_path: path, adapters: [],
    installing, download: installing ? { downloaded_bytes: 450, total_bytes: 1000, done: false } : null,
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if ((url === path || url === cancel) && options?.method) {
      const { model } = JSON.parse(String(options.body));
      operations.push([url, options.method, model]);
      installing = options.method === 'POST';
      return Response.json({ installing, cancelled: !installing });
    }
    if (url === '/setup/update') return Response.json({ plan: { updated: [], added: [], retired: [] }, job: null });
    if (url === '/v1/components') return Response.json({ sequence: 22, published: '2026-12-15' });
    if (managed && url === '/v1/music/recipes/' + engine + '/profiles') return Response.json({ profiles: [profile(),
      { ...profile(), id: 'night-other' }, { ...profile(), id: 'not-installed', weights_installed: false, runtime_files: ['another'] }] });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ engine_installed: false, models: native || managed ? [] : [profile()] });
    if (url === '/v1/music/native/hotstep/profiles') return Response.json({ engine_installed: false, profiles: native ? [profile()] : [] });
    if (url.endsWith('/profiles') || url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await settle();
    const row = host.querySelector('ul[aria-label="Night Singer"]')!;
    expect(row.textContent).toContain('Q8');
    const updates = host.querySelector('ul[aria-label="Updates"]')!;
    expect(updates.children).toHaveLength(1);
    await act(async () => updates.querySelector<HTMLButtonElement>('button')!.click());
    await settle();
    expect(operations).toEqual([[path, 'POST', 'night-high']]);
    expect(row.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('45');
    await act(async () => row.querySelector<HTMLButtonElement>('button[aria-label="cancelDownload"]')!.click());
    await settle();
    expect(operations.at(-1)).toEqual([cancel, 'DELETE', 'night-high']);
  } finally {
    act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

it('opens the engine targeted by Settings and keeps the same RVC install control in both tabs', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/setup/update') return Response.json({ plan: { updated: [], added: [], retired: [] }, job: null });
    if (url === '/v1/rvc/native/runtime') return Response.json({ supported: true, installed: false, missing_bytes: 100_000_000 });
    if (url === '/v1/music/audio-cpp/models') return Response.json({ models: [] });
    if (url.endsWith('/profiles') || url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const render = (focus?: string) => act(async () => root.render(
    <QueryClientProvider client={client}><EnginesAndUpdates focus={focus} /></QueryClientProvider>,
  ));
  try {
    await render();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const model = host.querySelector('section[aria-label="Models"] [data-engine="rvc"]')!;
    expect(model.closest('[hidden]')).toBeNull();
    expect(model.textContent).toContain('Replaces vocals in a song. Installed separately from the voice trainer.');
    expect(model.textContent).not.toContain('Puts another voice on a finished song.');
    expect([...model.querySelectorAll('span')].filter(node => node.textContent === 'RVC')).toHaveLength(1);
    const install = model.querySelector('button');
    expect(install?.textContent).toContain('100 MB');
    await render('engines:rvc');
    expect(tab(host, 'engines').getAttribute('aria-checked')).toBe('true');
    const rvc = enginePanel(host).querySelector('[data-engine="rvc"]')!;
    expect(rvc.querySelector('details button')).toBe(install);
    expect(model.querySelector('button')).toBeNull();
    await act(async () => tab(host, 'models').click());
    expect(model.querySelector('button')).toBe(install);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps the native runtime download mounted while reconnect reloads profiles and then starts weights', async () => {
  vi.useFakeTimers();
  const engine = 'acestep-cpp';
  const path = `/v1/music/native/${engine}`;
  const profile = { id: 'light', label: 'Light', recommended: true, ready: false, missing: ['weights'], total_bytes: 100 };
  let reachable = true;
  let holdProfiles = false;
  let installed = false;
  let finishProfiles!: () => void;
  const profileReload = new Promise<void>(resolve => { finishProfiles = resolve; });
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (!reachable) throw new TypeError('Failed to fetch');
    if (url === `${path}/profiles`) {
      if (holdProfiles && !new Headers(options?.headers).has('x-hub-skip')) await profileReload;
      return Response.json({ engine, engine_installed: installed, profiles: [profile] });
    }
    if (url === `${path}/runtime`) {
      if (options?.method === 'POST') return Response.json({ started: true });
      return Response.json({ supported: true, installed, bytes: 100,
        download: { downloaded_bytes: 25, total_bytes: 100, done: installed } });
    }
    if (url === '/setup/catalog') return Response.json({ profiles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const ace = () => host.querySelector(`[data-model="${engine}"]`)!;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
    await advance(5);
    await act(async () => ace().querySelector('button')!.click());
    const cancel = ace().querySelector('button');
    expect(cancel?.textContent).toBe('Cancel');
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    reachable = false;
    await advance(2_000);
    expect(cancel?.closest('fieldset[disabled]')).not.toBeNull();
    reachable = true;
    holdProfiles = true;
    await advance(2_000);
    await advance(5);
    expect(host.textContent).not.toContain('serviceUnavailable');
    expect(ace().querySelector('button')).toBe(cancel);
    expect(cancel?.closest('fieldset[disabled]')).toBeNull();
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    installed = true;
    await advance(1_000);
    expect(ace().querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe('Downloading the model');
    expect(request.mock.calls.filter(([url, options]) => url === `${path}/profiles/install` && options?.method === 'POST')).toHaveLength(1);
    await act(async () => finishProfiles());
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
