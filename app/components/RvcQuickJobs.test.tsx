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
    expect(container.textContent).toContain('Original song · Voice A · Cancelled. The original is untouched.');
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
    expect(status()).toMatch(/New version saved$/);
    expect(status()).not.toContain('%');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('says why a job waits, opens a version that already exists and runs an interrupted job again', async () => {
  const rows = [
    { ...base, id: 'waits', status: 'queued', waiting: 'engine' },
    { ...base, id: 'same', status: 'completed', existing_take_id: 'old-take', take: { song_id: 'old-take', audio_url: '/v1/library/media/old-take' } },
    { ...base, id: 'cut', status: 'interrupted', code: 'interrupted' },
  ];
  const started = { ...base, id: 'again', status: 'queued' };
  const request = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST' ? Response.json(started) : Response.json(rows));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const shown = vi.fn();
  window.addEventListener('yue:show-song', shown);
  const container = document.createElement('div');
  const root = createRoot(container);
  const button = (name: string) => [...container.querySelectorAll('button')].find(entry => entry.textContent === name)!;
  try {
    await act(async () => root.render(<RvcQuickJobs songs={[{ id: 'original', title: 'Original song' }]} />));
    expect(container.textContent).toContain('Queued — waiting for the engine');
    expect(container.textContent).toContain('This version already exists');
    expect(container.textContent).toContain('The job was interrupted by a studio restart.');
    await act(async () => button('Open').click());
    expect(shown).toHaveBeenCalledWith(expect.objectContaining({ detail: { songId: 'old-take' } }));
    await act(async () => button('Run again').click());
    expect(request).toHaveBeenCalledWith('/v1/rvc/quick', expect.objectContaining({ method: 'POST', body: JSON.stringify(base.request) }));
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:show-song', shown);
    vi.unstubAllGlobals();
  }
});
