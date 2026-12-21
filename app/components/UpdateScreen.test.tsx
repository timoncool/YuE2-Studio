import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdatePlanHandle } from './UpdateScreen';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.mock('../services/studioQueries', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return {
    SELF_READ: { 'x-hub-skip': '1' },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    useSetupStatus: () => ({}),
    useOpenRouterSettings: () => ({}),
  };
});
vi.mock('../services/newsSeen', () => ({ useUnseenNews: () => 0 }));
vi.mock('./ResourceMonitor', () => ({ ResourceMonitor: () => null }));
vi.mock('./player/PlayerExtraButtons', () => ({ PlayerExtraButtons: () => null }));

const { UpdatePlanView } = await import('./UpdateScreen');
const { Sidebar } = await import('./Sidebar');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('UpdatePlanView', () => {
  it('renders bold highlights and a named support link in the bundled 6.1.0 release notes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      plan: { version: '6.1.0', updated: [], added: [], retired: [], download: 0, freed: 0, show: true }, job: null,
    })));
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));

    const details = host.querySelector('details')!;
    expect(details.open).toBe(true);
    expect(details.querySelector('strong')?.textContent).toMatch(/\S/);
    const support = details.querySelector('a[href="https://timoncool.github.io/YuE2-Studio/donate.html"]');
    expect(support?.textContent).toMatch(/support/i);
    expect(support?.getAttribute('target')).toBe('_blank');
    expect(support?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(details.textContent).not.toContain('**');
    expect(details.textContent).not.toContain('](https://');
  });

  it('separates release highlights from the component download list', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      plan: { version: '6.0.0', updated: [], added: [], retired: [], download: 0, freed: 0, show: false }, job: null,
    })));
    host = document.createElement('div');
    root = createRoot(host);
    const close = vi.fn();
    await act(async () => root.render(<UpdatePlanView onLater={close} />));
    expect(host.querySelector('details')?.open).toBe(true);
    expect(host.querySelector('summary')?.textContent).toContain('Ultimate Music Studio 6.0.0');
    expect(host.querySelector('details')?.textContent).toContain('ACE Music V1 Flash');
    expect(host.textContent).not.toContain('updateApply');
    await act(async () => host.querySelector('button')!.click());
    expect(close).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shows release details alongside the actual upgrade and lets the user defer downloads', async () => {
    const row = { id: 'hotstep', part: 'engine', ids: ['hotstep'], name: 'HOT-Step', from: 'old', to: 'new',
      download: 1024, bytes: 1024, reason_code: 'newer', reason: '' };
    const request = vi.fn(async (url: string) => url === '/setup/update/seen' ? Response.json({}) : Response.json({
      plan: { version: '6.0.0', updated: [row], added: [], retired: [], download: 1024, freed: 0, show: true }, job: null,
    }));
    vi.stubGlobal('fetch', request);
    host = document.createElement('div');
    root = createRoot(host);
    const later = vi.fn();
    await act(async () => root.render(<UpdatePlanView onLater={later} />));
    expect(host.querySelector('details')?.textContent).toContain('Compare sound');
    expect(host.textContent).toContain('updateUpdated');
    expect(host.textContent).toContain('updateApply');
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'updateLater')!.click());
    expect(later).toHaveBeenCalledOnce();
    expect(request.mock.calls.map(([url]) => url)).toEqual(['/setup/update', '/setup/update/seen']);
  });

  it('shows the native music runtime, its revisions and its download size in the update plan', async () => {
    const row = {
      id: 'minimaxmusic-cpp', part: 'native_music_runtime', ids: ['minimaxmusic-cpp'], name: 'MiniMax runtime',
      from: 'b79d37f46ae7', to: '46c4c90b6fcc', bytes: 8 * 1024 ** 2, download: 8 * 1024 ** 2,
      reason_code: 'newer', reason: '',
    };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      plan: { version: '5.5.0', updated: [row], added: [], retired: [], download: row.download, freed: 0, show: true }, job: null,
    })));
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));
    expect(host.textContent).toContain('MiniMax Music3 runtime');
    expect(host.textContent).toContain('8 MB');
    const revision = host.querySelector(`[title="${row.from} → ${row.to}"]`);
    expect(revision?.textContent).toBe('b79d37f446c4c90b');
  });

  it.each(['acestep-cpp', 'minimaxmusic-cpp'])('cancels only the active %s runtime from the updater', async engine => {
    vi.useFakeTimers();
    const rows = [['acestep-cpp', 'ACE-Step runtime'], ['minimaxmusic-cpp', 'MiniMax Music3 runtime'], ['decoder', 'Decoder']].map(([id, name]) => ({
      id, part: id === 'decoder' ? 'engine' : 'native_music_runtime', ids: [id], name,
      from: null, to: '1', bytes: 100, download: 100, reason_code: 'newer', reason: '',
    }));
    const plan = { version: '5.5.0', updated: rows.slice(0, 1), added: rows.slice(1), retired: [], download: 300, freed: 0, show: true };
    const running = { status: 'running', error: null, active_native_runtime: { engine }, updated: plan.updated, added: plan.added };
    const stopped = { ...running, status: 'failed', error: 'cancelled', active_native_runtime: null };
    let job: typeof running | typeof stopped | null = null;
    const cancelUrl = `/v1/music/native/${engine}/runtime`;
    const request = vi.fn(async (url: string) => {
      if (url === '/setup/update/apply') job = running;
      if (url === cancelUrl) {
        job = stopped;
        return Response.json({ cancelled: true });
      }
      return Response.json({ plan, job });
    });
    vi.stubGlobal('fetch', request);
    host = document.createElement('div');
    root = createRoot(host);
    const onDone = vi.fn();
    const onLater = vi.fn();
    const buttons = (label: string) => [...host.querySelectorAll('button')].filter(button => button.textContent === label);
    await act(async () => root.render(<UpdatePlanView onDone={onDone} onLater={onLater} />));
    expect(buttons('cancelDownload')).toHaveLength(0);

    await act(async () => buttons('updateApply')[0].click());
    const cancel = buttons('cancelDownload');
    expect(cancel).toHaveLength(1);
    expect(cancel[0].parentElement?.textContent).toContain(rows.find(row => row.id === engine)!.name);
    await act(async () => cancel[0].click());
    expect(request).toHaveBeenCalledWith(cancelUrl, { method: 'DELETE' });

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(buttons('cancelDownload')).toHaveLength(0);
    expect(buttons('updateApply')[0].disabled).toBe(false);
    expect(onDone).not.toHaveBeenCalled();
    expect(onLater).not.toHaveBeenCalled();
  });

  it.each([undefined, 'window'] as const)('only shows its own network failure outside the models window (%s)', async connection => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView connection={connection} />));
    const note = host.querySelector('[role="alert"]');
    if (connection === 'window') expect(note).toBeNull();
    else expect(note?.textContent).toContain('Could not read the update plan');
  });

  it('retries a missing window plan every five seconds until it loads', async () => {
    vi.useFakeTimers();
    const plan = { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: false };
    const fetchPlan = vi.fn(async () => Response.json({ plan, job: null }));
    fetchPlan.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetchPlan);
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView connection="window" />));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_999); });
    expect(fetchPlan).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchPlan).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchPlan).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('updateNothing');
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchPlan).toHaveBeenCalledTimes(3);
  });

  it('keeps the successful Apply state when an older plan read finishes afterward', async () => {
    const plan = { version: '5.0.1', updated: [], added: [], download: 0, freed: 1, show: true,
      retired: [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] };
    const stalePlan = { plan, job: null };
    let finishRead!: (response: Response) => void;
    const pendingRead = new Promise<Response>(resolve => { finishRead = resolve; });
    const request = vi.fn(async (url: string) => {
      if (url === '/setup/update/apply') return Response.json({
        plan: { ...plan, retired: [] }, job: { status: 'done', error: null, updated: [], added: [] },
      });
      return Response.json(stalePlan);
    });
    vi.stubGlobal('fetch', request);
    const ref = createRef<UpdatePlanHandle>();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView ref={ref} />));
    request.mockReturnValueOnce(pendingRead);
    await act(async () => { void ref.current!.reload(); });
    expect(request).toHaveBeenLastCalledWith('/setup/update', expect.anything());
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'updateApply')!.click());
    expect(host.textContent).toContain('updateDone');
    await act(async () => finishRead(Response.json(stalePlan)));
    expect(host.textContent).toContain('updateDone');
    expect(host.textContent).not.toContain('Old engine');
  });

  it.each([false, true])('loads the catalogue plan after Apply settles and preserves its error (Apply failed: %s)', async (applyFailed) => {
    const appliedPlan = { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const initialPlan = { ...appliedPlan, freed: 1,
      retired: [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] };
    const decoder = { id: 'decoder', part: 'engine', ids: ['decoder'], name: 'Decoder', from: null, to: '1', bytes: 1, download: 1, reason_code: '', reason: '' };
    const job = applyFailed ? null : { status: 'done', error: null, updated: [], added: [] };
    let finishApply!: (response: Response) => void;
    const pendingApply = new Promise<Response>(resolve => { finishApply = resolve; });
    let catalogueRefreshed = false;
    const request = vi.fn(async (url: string) => {
      if (url === '/setup/update/apply') return pendingApply;
      return Response.json(catalogueRefreshed
        ? { plan: { ...appliedPlan, added: [decoder], download: 1 }, job }
        : { plan: initialPlan, job: null });
    });
    vi.stubGlobal('fetch', request);
    const ref = createRef<UpdatePlanHandle>();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView ref={ref} connection="window" />));
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'updateApply')!.click());

    catalogueRefreshed = true;
    let reload!: Promise<void>;
    await act(async () => { reload = ref.current!.reload(); });
    const planReads = () => request.mock.calls.filter(([url]) => url === '/setup/update');
    expect(planReads()).toHaveLength(1);
    await act(async () => {
      finishApply(applyFailed
        ? Response.json({ error: 'Apply refused' }, { status: 500 })
        : Response.json({ plan: appliedPlan, job }));
      await reload;
    });
    expect(planReads()).toHaveLength(2);
    expect(host.textContent).toContain('Decoder');
    expect(host.textContent).not.toContain('Old engine');
    const note = host.querySelector('[role="alert"]');
    if (applyFailed) {
      expect(note).not.toBeNull();
      expect(note?.textContent).toContain('Could not install the update');
      await act(async () => [...note!.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
      expect(note?.textContent).toContain('Apply refused');
    } else {
      expect(note).toBeNull();
    }
  });

  it.each([false, true])('clears the Apply conflict when a read confirms completion (after polling: %s)', async (afterPolling) => {
    vi.useFakeTimers();
    const appliedPlan = { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const decoder = { id: 'decoder', part: 'engine', ids: ['decoder'], name: 'Decoder', from: null, to: '1', bytes: 1, download: 1, reason_code: '', reason: '' };
    const initialPlan = { ...appliedPlan, added: [decoder], download: 1, freed: 1,
      retired: [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] };
    const job = { status: 'running', error: null, updated: [], added: [{ ...decoder, download: 0 }] };
    let finishApply!: (response: Response) => void;
    const pendingApply = new Promise<Response>(resolve => { finishApply = resolve; });
    let updateFinished = !afterPolling;
    const request = vi.fn(async (url: string) => {
      if (url === '/setup/update/apply') return pendingApply;
      return updateFinished
        ? Response.json({ plan: appliedPlan, job: { ...job, status: 'done' } })
        : Response.json({ plan: initialPlan, job });
    }).mockResolvedValueOnce(Response.json({ plan: initialPlan, job: null }));
    vi.stubGlobal('fetch', request);
    const ref = createRef<UpdatePlanHandle>();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView ref={ref} connection="window" />));
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'updateApply')!.click());

    let reload!: Promise<void>;
    await act(async () => { reload = ref.current!.reload(); });
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => {
      finishApply(Response.json({ error: 'An update is already running' }, { status: 409 }));
      await reload;
    });

    if (afterPolling) {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not install the update');
      expect(host.textContent).not.toContain('updateDone');
      updateFinished = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    expect(host.textContent).toContain('updateDone');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it.each([
    { status: 500, detail: 'Could not prepare the new update' },
    { status: 409, detail: 'An update is already running' },
  ])('keeps the Apply error when an earlier job is done (HTTP $status)', async ({ status, detail }) => {
    const decoder = { id: 'decoder', part: 'engine', ids: ['decoder'], name: 'Decoder', from: null, to: '1', bytes: 1, download: 1, reason_code: '', reason: '' };
    const plan = { version: '5.0.1', updated: [], added: [decoder], retired: [], download: 1, freed: 0, show: true };
    const earlierJob = { status: 'done', error: null, updated: [], added: [] };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/setup/update/apply'
      ? Response.json({ error: detail }, { status })
      : Response.json({ plan, job: earlierJob })));
    const ref = createRef<UpdatePlanHandle>();
    host = document.createElement('div');
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView ref={ref} connection="window" />));
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'updateApply')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not install the update');

    await act(async () => { await ref.current!.reload(); });

    expect(host.textContent).toContain('Decoder');
    const note = host.querySelector('[role="alert"]');
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain('Could not install the update');
    await act(async () => [...note!.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
    expect(note?.textContent).toContain(detail);
  });

  it('marks finished rows done and waiting rows queued while the update runs', async () => {
    const row = (id: string, download: number) => ({ id, part: 'engine', ids: [id], name: id, from: null, to: '1', bytes: 100 * 2 ** 20, download, reason_code: '', reason: '' });
    const plan = { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const job = { status: 'running', error: null, updated: [], added: [row('finished', 0), row('current', 50 * 2 ** 20), row('waiting', 100 * 2 ** 20)] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ plan, job }) })));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));
    expect(host.textContent).toContain('updateRowDone');
    expect(host.textContent).toContain('updateRowQueued · 100 MB');
    expect(host.textContent).not.toMatch(/\b0 MB/);
    expect(host.querySelectorAll('.bg-pink-500')).toHaveLength(1);
  });


  it('shows the exact recovery archive and local destination from the failed update', async () => {
    const archive = { url: 'https://example.org/releases/onnx.zip', path: 'D:/portable/tools/onnx.zip' };
    const plan = { version: '4.1.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const job = { status: 'failed', error: 'connection timed out', manual_archive: archive, updated: [], added: [] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ plan, job }) })));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));
    expect(host.querySelector('a')?.getAttribute('href')).toBe(archive.url);
    expect(host.querySelector('code')?.textContent).toBe(archive.path);
  });

  it.each([false, true])('shows the resume hint when the Update button is present (%s)', async (showApply) => {
    const retired = showApply ? [{ what: 'engine', name: 'Old engine', paths: [], size: 1, reason_code: 'unused', reason: '' }] : [];
    const plan = { version: '5.0.1', updated: [], added: [], retired, download: 0, freed: retired.length, show: true };
    const job = { status: 'failed', error: 'connection timed out', updated: [], added: [] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ plan, job }) })));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));

    const hint = 'Finished parts stay; the file it stopped on may download again. Press Update to carry on.';
    expect([...host.querySelectorAll('button')].some(button => button.textContent === 'updateApply')).toBe(showApply);
    expect(host.querySelector('[role="alert"]')!.textContent!.includes(hint)).toBe(showApply);
  });

  it('keeps the poll failure note mounted after a successful poll', async () => {
    vi.useFakeTimers();
    const plan = { version: '5.0.1', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const job = { status: 'running', error: null, updated: [], added: [] };
    const response = { ok: true, json: async () => ({ plan, job }) };
    const fetchPlan = vi.fn(async () => response)
      .mockResolvedValueOnce(response)
      .mockRejectedValueOnce(new Error('connection timed out'));
    vi.stubGlobal('fetch', fetchPlan);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));

    const note = host.querySelector('[role="alert"]');
    expect(note).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetchPlan).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[role="alert"]')).toBe(note);
  });

  it('asks for the plan again only after the last answer, not on a timer over a slow one', async () => {
    vi.useFakeTimers();
    const plan = { version: '3.9.0', updated: [], added: [], retired: [], download: 0, freed: 0, show: true };
    const running = { status: 200, ok: true, json: async () => ({ plan, job: { status: 'running', error: null, updated: [], added: [] } }) } as Response;
    let asked = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url !== '/setup/update') return running;
      asked += 1;
      // the first answer comes; the service then answers no more within the test
      return asked === 1 ? running : new Promise<Response>(() => undefined);
    }));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<UpdatePlanView />));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(asked).toBe(2);
  });
});

it('highlights only Models and engines in the sidebar while the update screen is shown', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ plan: { updated: [{ id: 'runtime' }], added: [], retired: [] } })));
  vi.stubGlobal('__APP_VERSION__', '5.5.0');
  host = document.createElement('div');
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props = { currentView: 'tools' as const, theme: 'light' as const, onNavigate: vi.fn(), onToggleTheme: vi.fn(),
    onOpenEngines: vi.fn(), journalOpen: true, onToggleJournal: vi.fn() };
  const render = (updateShown: boolean) => act(async () => root.render(
    <QueryClientProvider client={client}><Sidebar {...props} updateShown={updateShown} /></QueryClientProvider>,
  ));
  await render(false);
  expect(host.querySelector('[aria-current="page"]')?.getAttribute('title')).toBe('studioTools');
  const journal = host.querySelector('[title="journal"]')!;
  expect(journal.className).toContain('bg-zinc-100 text-black');
  await render(true);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const active = [...host.querySelectorAll('[aria-current="page"]')];
  expect(active.map(item => item.getAttribute('title'))).toEqual(['Models and engines']);
  expect(journal.className).not.toContain('bg-zinc-100 text-black');
  expect(active[0].textContent).toContain('Models and engines');
  expect(active[0].textContent).toContain('+1');
});
