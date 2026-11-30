import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import nativeMusicSets from '../../distribution/components-src/native-music-sets.json';
import { NativeModelSetPicker } from './NativeModelSetPicker';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({ useStudioConnection: () => ({ offline: false, failedPolls: 0 }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('gives each native model set a unique label within its engine and language', () => {
  for (const [engine, profiles] of Object.entries(nativeMusicSets.sets)) {
    const seen = new Map<string, string>();
    for (const profile of profiles) {
      for (const [language, label] of Object.entries(profile.label)) {
        const key = `${language}:${label}`;
        expect(seen.get(key), `${engine}/${profile.id} repeats the ${language} label "${label}"`).toBeUndefined();
        seen.set(key, profile.id);
      }
    }
  }
});

it('shows the CUDA 13 driver requirement only on sets that need it', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const base = { label: 'Test set', total_bytes: 1, ready: true, missing: [] };
  const profiles = [
    { ...base, id: 'explicit', requires: ['cuda13'] },
    { ...base, id: 'minimax', requires_cuda13: true },
    { ...base, id: 'regular', requires: [] },
    { ...base, id: 'unspecified' },
  ];
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="minimaxmusic-cpp" name="MiniMax" engineInstalled
      profiles={profiles} onSelect={vi.fn()} onChanged={vi.fn()} />));
    const rows = [...host.querySelectorAll('label')];
    expect(rows.map(row => row.textContent?.includes('Needs an NVIDIA driver with CUDA 13.'))).toEqual([true, true, false, false]);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each([
  { network: false, parent: true },
  { network: true, parent: true },
  { network: true, parent: false },
])('shows install failures unless the parent owns a network error ($network, $parent)', async ({ network, parent }) => {
  const fetchInstall = vi.fn(async () => {
    if (network) throw new TypeError('Failed to fetch');
    return Response.json({ error: 'Not enough disk space' }, { status: 409 });
  });
  vi.stubGlobal('fetch', fetchInstall);
  const host = document.createElement('div');
  const root = createRoot(host);
  const selected = { id: 'light', label: 'Light', total_bytes: 1, ready: false, missing: ['backbone'] };
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="acestep-cpp" name="ACE-Step" engineInstalled
      profiles={[selected]} selected={selected} onSelect={vi.fn()} onChanged={vi.fn()}
      connectionShownByParent={parent || undefined} />));
    await act(async () => host.querySelector('button')!.click());
    expect(fetchInstall).toHaveBeenCalledTimes(1);
    const note = host.querySelector('[role="alert"]');
    if (network && parent) {
      expect(note).toBeNull();
    } else {
      const detail = network ? 'Failed to fetch' : 'Not enough disk space';
      expect(note?.textContent).toContain('Could not download the set');
      expect(note?.textContent).not.toContain('Diagnostics');
      expect(note?.textContent).not.toContain(detail);
      await act(async () => [...note!.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
      expect(note?.textContent).toContain(detail);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([undefined, 'another-set'])('leaves the YuE2 download when the job profile becomes %s', async (nextProfile) => {
  vi.useFakeTimers();
  let activeProfile: string | undefined = 'light';
  const request = vi.fn(async (url: string) => {
    if (url === '/setup/status') return Response.json({
      installed_components: [],
      active: activeProfile ? { profile_id: activeProfile, status: 'downloading', downloaded_bytes: 25, total_bytes: 100 } : undefined,
    });
    return Response.json({});
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const selected = { id: 'light', label: 'Light', total_bytes: 100, ready: false, missing: ['backbone'], components: ['backbone'] };
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="yue2-cpp" name="YuE2" engineInstalled
      profiles={[selected]} selected={selected} onSelect={vi.fn()} onChanged={vi.fn()} />));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('button')?.textContent).toBe('Cancel');
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25');

    activeProfile = nextProfile;
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    const cancel = [...host.querySelectorAll('button')].find(button => button.textContent === 'Cancel');
    await act(async () => cancel?.click());
    expect(request.mock.calls.some(([url]) => url === '/setup/cancel')).toBe(false);
    expect(cancel).toBeUndefined();
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[type="radio"]')?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('does not start weights if the runtime becomes installed while cancellation is pending', async () => {
  vi.useFakeTimers();
  let finishPoll!: (response: Response) => void;
  let finishCancel!: (response: Response) => void;
  let finishMetadata!: (response: Response) => void;
  const runtimePoll = new Promise<Response>(resolve => { finishPoll = resolve; });
  const cancelRequest = new Promise<Response>(resolve => { finishCancel = resolve; });
  const metadata = new Promise<Response>(resolve => { finishMetadata = resolve; });
  let runtimeReads = 0;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/runtime')) return Response.json({});
    if (options?.method === 'POST') return Response.json({ started: true });
    if (options?.method === 'DELETE') return cancelRequest;
    runtimeReads += 1;
    if (runtimeReads === 2) return runtimePoll;
    if (runtimeReads === 3) return metadata;
    return Response.json({ supported: true, installed: false, bytes: 100 });
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const selected = { id: 'light', label: 'Light', total_bytes: 1, ready: false, missing: ['backbone'] };
  const activate = () => host.querySelector('button')!.click();
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="acestep-cpp" name="ACE-Step" engineInstalled={false}
      profiles={[selected]} selected={selected} onSelect={vi.fn()} onChanged={vi.fn()} />));
    await act(async () => activate());
    expect(runtimeReads).toBe(2);
    expect(host.querySelector('button')?.textContent).toBe('Cancel');
    await act(async () => activate());
    expect(host.querySelector('button')?.disabled).toBe(true);
    await act(async () => finishPoll(Response.json({ supported: true, installed: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(runtimeReads).toBe(2);
    expect(request.mock.calls.some(([url]) => url.endsWith('/profiles/install'))).toBe(false);

    await act(async () => finishCancel(Response.json({ cancelled: false })));
    expect(runtimeReads).toBe(3);
    expect(host.querySelector('button')?.textContent).not.toBe('Cancel');
    expect(host.querySelector<HTMLInputElement>('input[type="radio"]')?.disabled).toBe(false);
    await act(async () => finishMetadata(Response.json({ supported: true, installed: true, bytes: 100 })));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(request.mock.calls.some(([url]) => url.endsWith('/profiles/install'))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
