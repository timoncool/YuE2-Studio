import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EnginesAndUpdates } from './EnginesAndUpdates';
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

function serve(models: unknown[], connected: () => boolean = () => true) {
  const request = vi.fn(async (url: string) => {
    if (!connected()) throw new TypeError('Failed to fetch');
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

it('reads them every second while a model downloads, from the one request of the window', async () => {
  const request = serve([{ id: 'heartmula', ready: false, installing: true, install_path: '/v1/music/audio-cpp/models/install',
    download: { done: false, downloaded_bytes: 1, total_bytes: 10 } }]);
  const { close } = await open();
  const first = reads(request);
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
