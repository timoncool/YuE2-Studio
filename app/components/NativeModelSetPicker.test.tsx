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

it('folds advanced quality options and shows only the size in the Settings download', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const selected = { id: 'light', label: 'Light', total_bytes: 2 ** 30, ready: false, missing: ['backbone'], recommended: true, vram_gb: 7 };
  const advanced = { ...selected, id: 'full', label: 'Full', recommended: false, advanced: true };
  try {
    await act(async () => root.render(<NativeModelSetPicker engine="acestep-cpp" name="ACE-Step" engineInstalled
      profiles={[selected, advanced]} selected={selected} onSelect={vi.fn()} onChanged={vi.fn()} settings />));
    const variants = host.querySelector('details')!;
    expect(variants.open).toBe(false);
    expect(variants.querySelector('summary')?.textContent).toBe('Show all variants');
    expect(variants.querySelector('input[value="full"]')).not.toBeNull();
    expect(host.querySelector('button')?.textContent).toBe('Download · 1.0 GB');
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

it.each([
  { engine: 'acestep-cpp', name: 'ACE-Step' },
  { engine: 'minimaxmusic-cpp', name: 'MiniMax' },
] as const)('submits the whole $name set before closing and reattaches without restarting it', async ({ engine, name }) => {
  vi.useFakeTimers();
  const selected = { id: 'light', label: 'Light', total_bytes: 100, ready: false, missing: ['backbone'] };
  const path = `/v1/music/native/${engine}`;
  let runtimeInstalled = false;
  let weightsInstalled = false;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === `${path}/profiles/install` && options?.method === 'POST') return Response.json({ installing: true });
    if (url === `${path}/runtime` && !options?.method) return Response.json({
      installed: runtimeInstalled,
      download: { downloaded_bytes: 20, total_bytes: 100, done: runtimeInstalled },
    });
    if (url === `${path}/profiles` && !options?.method) return Response.json({
      engine_installed: runtimeInstalled,
      profiles: [{ ...selected, ready: weightsInstalled, installing: !weightsInstalled,
        download: { downloaded_bytes: weightsInstalled ? 100 : 60, total_bytes: 100, done: weightsInstalled } }],
    });
    throw new Error(`Unexpected request: ${options?.method} ${url}`);
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const onReady = vi.fn();
  const picker = (profile: typeof selected & { installing?: boolean; install_stage?: 'engine' | 'model' }) => (
    <NativeModelSetPicker engine={engine} name={name} engineInstalled={runtimeInstalled}
      profiles={[profile]} selected={profile} onSelect={vi.fn()} onChanged={vi.fn()} onReady={onReady} />
  );
  try {
    await act(async () => root.render(picker(selected)));
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('Downloading the engine');
    const writes = () => request.mock.calls.filter(([, options]) => options?.method);
    expect(writes()).toEqual([[`${path}/profiles/install`, expect.objectContaining({
      method: 'POST', body: JSON.stringify({ model: selected.id }),
    })]]);

    await act(async () => root.render(null));
    await act(async () => root.render(picker({ ...selected, installing: true, install_stage: 'engine' })));
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('20');
    await act(async () => root.render(null));
    const lastRequestBeforeClosing = request.mock.calls.length;
    runtimeInstalled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(request).toHaveBeenCalledTimes(lastRequestBeforeClosing);

    await act(async () => root.render(picker({ ...selected, installing: true, install_stage: 'model' })));
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('Downloading the model');
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('60');
    weightsInstalled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(onReady).toHaveBeenCalledOnce();
    expect(writes()).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('cancels the selected set while the runtime stage is still being observed', async () => {
  vi.useFakeTimers();
  let finishPoll!: (response: Response) => void;
  let finishCancel!: (response: Response) => void;
  const runtimePoll = new Promise<Response>(resolve => { finishPoll = resolve; });
  const cancelRequest = new Promise<Response>(resolve => { finishCancel = resolve; });
  let runtimeReads = 0;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/profiles/install') && options?.method === 'POST') return Response.json({ installing: true });
    if (url.endsWith('/profiles/install') && options?.method === 'DELETE') return cancelRequest;
    if (!url.endsWith('/runtime') || options?.method) throw new Error(`Unexpected request: ${options?.method} ${url}`);
    runtimeReads += 1;
    if (runtimeReads === 2) return runtimePoll;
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
    expect(request).toHaveBeenCalledWith('/v1/music/native/acestep-cpp/profiles/install', expect.objectContaining({
      method: 'DELETE', body: JSON.stringify({ model: 'light' }),
    }));

    await act(async () => finishCancel(Response.json({ cancelled: true })));
    expect(host.querySelector('button')?.textContent).not.toBe('Cancel');
    expect(host.querySelector<HTMLInputElement>('input[type="radio"]')?.disabled).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(request.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
