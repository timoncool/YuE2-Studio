import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EnginesAndUpdates } from './EnginesAndUpdates';
import type { PairStatus } from '../services/musicPair';
import { queryClient } from '../services/studioQueries';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const catalogue = '/v1/music/audio-cpp/models';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  queryClient.clear();
});

function serve(models: unknown[], connected: () => boolean = () => true, activePair?: () => PairStatus['active']) {
  const request = vi.fn(async (url: string) => {
    if (!connected()) throw new TypeError('Failed to fetch');
    if (url === '/v1/music/pair' && activePair) return Response.json({ active: activePair() });
    if (url === catalogue) return Response.json({ engine_installed: true, models });
    if (url === '/setup/update') return Response.json({ plan: { show: false, updated: [], added: [], retired: [] }, job: null });
    if (url.endsWith('/profiles')) return Response.json({ engine_installed: false, profiles: [] });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  return request;
}

const reads = (request: ReturnType<typeof serve>) => request.mock.calls.filter(([url]) => url === catalogue).length;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open() {
  const host = document.createElement('div');
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><EnginesAndUpdates /></QueryClientProvider>));
  await advance(0);
  return { host, close: () => act(async () => root.unmount()) };
}

it('reads the audio.cpp models once in ten seconds while nothing downloads', async () => {
  const request = serve([{ id: 'heartmula', ready: true }]);
  const { close } = await open();
  const first = reads(request);
  expect(first).toBeGreaterThan(0);
  await advance(9_000);
  expect(reads(request)).toBe(first);
  await advance(1_500);
  expect(reads(request)).toBe(first + 1);
  await close();
});

it('moves the accent badge to the active card when the pair changes after the page opens', async () => {
  let active: PairStatus['active'] = null;
  serve([], () => true, () => active);
  const { host, close } = await open();
  const badge = (model: string) => [...host.querySelectorAll(`[data-model="${model}"] span`)]
    .find(node => node.textContent === 'In use now');
  try {
    expect(badge('local')).toBeUndefined();
    active = { kind: 'local' };
    await advance(2_005);
    expect(badge('local')?.className).toContain('bg-pink-500/10');

    active = { kind: 'native', engine: 'minimaxmusic-cpp', model: 'quality' };
    await advance(2_005);
    expect(badge('local')).toBeUndefined();
    expect(badge('minimaxmusic-cpp')?.className).toContain('bg-pink-500/10');
  } finally {
    await close();
  }
});

it('reads them every second while a model downloads, from the one request of the window', async () => {
  const request = serve([{ id: 'heartmula', ready: false, installing: true, install_path: '/v1/music/audio-cpp/models/install',
    download: { done: false, downloaded_bytes: 1, total_bytes: 10 } }]);
  const { host, close } = await open();
  const first = reads(request);
  const row = host.querySelector('[data-engine="audio.cpp"]');
  expect(row?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('10');
  expect(row?.querySelector('button')?.textContent).toBe('cancelDownload');
  await advance(3_500);
  expect(reads(request)).toBe(first + 3);
  await close();
});

it('shows grey rows and one message instead of cards when the service is down from the start', async () => {
  serve([], () => false);
  const { host, close } = await open();
  await advance(2_500);
  expect(host.querySelector('[data-skeleton]')).not.toBeNull();
  expect(host.textContent).toContain('serviceUnavailable');
  expect(host.querySelector('[data-engine]')).toBeNull();
  await close();
});
