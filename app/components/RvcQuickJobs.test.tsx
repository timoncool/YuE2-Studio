import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RvcQuickJobs } from './RvcQuickJobs';
import { RVC_QUICK_EVENT } from '../services/rvcQuick';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({ libraryChanged: vi.fn() }));

const base = { kind: 'take', song_id: 'original', label: 'Voice A', waiting: undefined, take: null, existing_take_id: null,
  code: null, detail: null, request: { song_id: 'original', voice_id: 'voice-a' } };

it('starts with the voice chosen in the library menu and cancels the same queued take', async () => {
  const job = { ...base, id: 'job-one', status: 'queued' };
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json(job);
    if (init?.method === 'DELETE') return Response.json({ ...job, status: 'cancelled' });
    return Response.json([]);
  });
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  localStorage.setItem('studio.rvc.backend', 'audio.cpp');
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[{ id: 'original', title: 'Original song' }]} />));
    await act(async () => { window.dispatchEvent(new CustomEvent(RVC_QUICK_EVENT, {
      detail: { songId: 'original', voiceId: 'remembered-voice' },
    })); });
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick', expect.objectContaining({ method: 'POST',
      body: JSON.stringify({ song_id: 'original', voice_id: 'remembered-voice', backend: 'audio.cpp' }),
    }));
    expect(container.textContent).toContain('Original song · Voice A · Queued');
    await act(async () => container.querySelector('button')?.click());
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick/job-one', { method: 'DELETE' });
    expect(container.textContent).not.toContain('Queued');
  } finally {
    act(() => root.unmount());
    localStorage.removeItem('studio.rvc.backend');
    vi.unstubAllGlobals();
  }
});

it('updates native conversion progress through the mounted poll without showing it as saved', async () => {
  const job = { ...base, id: 'job-one', status: 'converting' };
  let row: typeof job & { conversion_progress?: unknown } = job;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([row])));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const status = () => container.querySelector('[role="status"]')?.textContent;
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[{ id: 'original', title: 'Original song' }]} />));
    expect(status()).toMatch(/Replacing the vocal$/);

    row = { ...job, conversion_progress: '0.5' };
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(status()).toMatch(/Replacing the vocal$/);

    row = { ...job, conversion_progress: 0.25 };
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(status()).toContain('Replacing the vocal (25%)');

    row = { ...job, conversion_progress: 1 };
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(status()).toContain('Replacing the vocal (100%)');
    expect(container.textContent).toContain('cancel');
    expect(status()).not.toContain('New version saved');

    row = { ...job, status: 'completed', conversion_progress: 1 };
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(status()).toBeUndefined();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('says why jobs wait and suppresses progress and completion notices only for the displayed job', async () => {
  let rows: Record<string, unknown>[] = [
    { ...base, id: 'waits', status: 'queued', waiting: 'engine' },
    { ...base, id: 'represented', status: 'queued', label: 'Shown in Replace' },
    { ...base, id: 'same', status: 'queued' },
    { ...base, id: 'cut', status: 'converting' },
    { ...base, id: 'old', status: 'completed', take: { song_id: 'older', audio_url: '/v1/library/media/older' } },
  ];
  const started = { ...base, id: 'again', status: 'queued' };
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json(started);
    if (init?.method === 'DELETE') return Response.json({ ...base, id: 'waits', status: 'cancelled' });
    return Response.json(rows);
  });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const toasts: { message: string; type: string; action?: { label: string; onClick: () => void } }[] = [];
  const onToast = (event: Event) => toasts.push((event as CustomEvent).detail);
  const shown = vi.fn();
  window.addEventListener('yue:toast', onToast);
  window.addEventListener('yue:show-song', shown);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    const songs = [{ id: 'original', title: 'Original song' }];
    await act(async () => root.render(<RvcQuickJobs songs={songs} displayedJobId="represented" />));
    expect(container.textContent).toContain('Queued — waiting for the engine');
    expect(container.textContent).not.toContain('Shown in Replace');
    await act(async () => root.render(<RvcQuickJobs songs={songs} />));
    expect(container.textContent).toContain('Shown in Replace');
    await act(async () => root.render(<RvcQuickJobs songs={songs} displayedJobId="represented" />));
    expect(toasts).toHaveLength(0);

    rows = [
      { ...base, id: 'waits', status: 'queued', waiting: 'engine' },
      { ...base, id: 'represented', status: 'completed', label: 'Shown in Replace', take: { song_id: 'represented-take' } },
      { ...base, id: 'same', status: 'completed', existing_take_id: 'old-take', take: { song_id: 'old-take', audio_url: '/v1/library/media/old-take' } },
      { ...base, id: 'cut', status: 'interrupted', code: 'interrupted' },
      { ...base, id: 'old', status: 'completed', take: { song_id: 'older', audio_url: '/v1/library/media/older' } },
    ];
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(toasts.map(toast => toast.message)).toEqual([
      'Original song · Voice A · This version already exists',
      'Original song · Voice A · The job was interrupted by a studio restart.',
    ]);
    await act(async () => toasts[0].action!.onClick());
    expect(shown).toHaveBeenCalledWith(expect.objectContaining({ detail: { songId: 'old-take' } }));
    await act(async () => toasts[1].action!.onClick());
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick', expect.objectContaining({ method: 'POST', body: JSON.stringify(base.request) }));

    const waiting = [...container.querySelectorAll('button')].find(button => button.textContent === 'cancel')!;
    await act(async () => waiting.click());
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick/waits', { method: 'DELETE' });
    expect(container.textContent).not.toContain('waiting for the engine');
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:toast', onToast);
    window.removeEventListener('yue:show-song', shown);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('keeps a retry for a job first seen as interrupted and resubmits its saved request', async () => {
  const saved = { ...base.request, backend: 'audio.cpp', semitone_shift: -3, retrieval_blend: 0.25, reseparate: true };
  const interrupted = { ...base, id: 'interrupted', status: 'interrupted', request: saved };
  let fail = true;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return fail
      ? Response.json({ error: 'Start refused' }, { status: 409 })
      : Response.json({ ...interrupted, id: 'rerun', status: 'queued' });
    return Response.json(url === '/v1/rvc/quick' ? [interrupted] : null);
  });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const retry = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Run again')!;
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[]} />));
    expect(container.textContent).toContain('The job was interrupted by a studio restart.');
    await act(async () => retry().click());
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick', expect.objectContaining({ method: 'POST', body: JSON.stringify(saved) }));
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not replace the voice');
    fail = false;
    await act(async () => retry().click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(retry()).toBeUndefined();
    expect(container.textContent).toContain('Queued');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reports a saved take returned directly by quick replacement once and opens it', async () => {
  const job = { ...base, id: 'same', status: 'completed', existing_take_id: 'saved-take',
    take: { song_id: 'saved-take', audio_url: '/v1/library/media/saved-take' } };
  let rows: (typeof job)[] = [];
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      rows = [job];
      return Response.json(job);
    }
    return Response.json(url === '/v1/rvc/quick' ? rows : null);
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const toasts = vi.fn<(event: CustomEvent<{ message: string; action: { label: string; onClick: () => void } }>) => void>();
  const onToast = (event: Event) => toasts(event as Parameters<typeof toasts>[0]);
  const shown = vi.fn();
  window.addEventListener('yue:toast', onToast);
  window.addEventListener('yue:show-song', shown);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[]} />));
    await act(async () => { window.dispatchEvent(new CustomEvent(RVC_QUICK_EVENT, {
      detail: { songId: 'original', voiceId: 'voice-a' },
    })); });
    expect(toasts).toHaveBeenCalledOnce();
    const { message, action } = toasts.mock.calls[0][0].detail;
    expect(message).toContain('This version already exists');
    expect(action.label).toBe('Open');
    action.onClick();
    expect(shown).toHaveBeenCalledWith(expect.objectContaining({ detail: { songId: 'saved-take' } }));
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(toasts).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:toast', onToast);
    window.removeEventListener('yue:show-song', shown);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(['before', 'during'])('ignores late poll failures from requests started %s an outage', async timing => {
  const job = { ...base, id: 'waiting', status: 'queued' };
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const failed = () => Response.json({ error: 'List failed' }, { status: 503 });
  let reads = 0;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== '/v1/rvc/quick') return Response.json(null);
    if (init?.method === 'POST') return Response.json({ error: 'Start refused' }, { status: 409 });
    reads++;
    if (reads === 1) return Response.json([job]);
    if (reads === 3) return pending;
    return failed();
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (suspended: boolean) => act(async () => root.render(<RvcQuickJobs songs={[]} suspendedService={suspended} />));
  const tick = () => act(async () => vi.advanceTimersByTimeAsync(1800));
  const alert = () => container.querySelector('[role="alert"]');
  try {
    await render(false);
    await tick();
    expect(alert()?.textContent).toContain('Could not read the jobs');
    if (timing === 'before') await tick();
    await render(true);
    expect(alert()).toBeNull();
    expect(container.textContent).toContain('Queued');
    if (timing === 'during') await tick();
    expect(reads).toBe(3);
    await act(async () => { window.dispatchEvent(new CustomEvent(RVC_QUICK_EVENT, {
      detail: { songId: 'original', voiceId: 'voice-a' },
    })); });
    expect(alert()?.textContent).toContain('Could not replace the voice');
    await act(async () => alert()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    await render(false);
    expect(alert()).toBeNull();
    await act(async () => finish(failed()));
    expect(alert()).toBeNull();
    await tick();
    expect(alert()?.textContent).toContain('Could not read the jobs');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('clears polling errors on recovery but keeps failed starts and cancellations actionable', async () => {
  const job = { ...base, id: 'waiting', status: 'queued' };
  let listFails = true;
  let stopFails = true;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ error: 'Start refused' }, { status: 409 });
    if (init?.method === 'DELETE') return stopFails ? Response.json({ error: 'Stop refused' }, { status: 409 })
      : Response.json({ ...job, status: 'cancelled' });
    if (url === '/v1/rvc/quick') return listFails ? Response.json({ error: 'List failed' }, { status: 503 }) : Response.json([job]);
    return Response.json(null);
  }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const alert = () => container.querySelector('[role="alert"]');
  const cancel = () => [...container.querySelectorAll('button')].find(button => button.textContent === 'cancel')!.click();
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[]} />));
    expect(alert()?.textContent).toContain('Could not read the jobs');
    listFails = false;
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(alert()).toBeNull();

    await act(async () => { window.dispatchEvent(new CustomEvent(RVC_QUICK_EVENT, {
      detail: { songId: 'original', voiceId: 'voice-a' },
    })); });
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(alert()?.textContent).toContain('Could not replace the voice');
    await act(async () => alert()?.querySelector('button[aria-label="Close"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(alert()).toBeNull();

    await act(async () => cancel());
    await act(async () => vi.advanceTimersByTimeAsync(1800));
    expect(alert()?.textContent).toContain('Could not stop the job');
    stopFails = false;
    await act(async () => cancel());
    expect(alert()).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
