import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { NativeModelSetPicker } from './NativeModelSetPicker';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({ useStudioConnection: () => ({ offline: false, failedPolls: 0 }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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

it('does not start weights if the runtime becomes installed while cancellation is pending', async () => {
  vi.useFakeTimers();
  let finishPoll!: (response: Response) => void;
  let finishCancel!: (response: Response) => void;
  const runtimePoll = new Promise<Response>(resolve => { finishPoll = resolve; });
  const cancelRequest = new Promise<Response>(resolve => { finishCancel = resolve; });
  let runtimeReads = 0;
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (!url.endsWith('/runtime')) return Response.json({});
    if (options?.method === 'POST') return Response.json({ started: true });
    if (options?.method === 'DELETE') return cancelRequest;
    runtimeReads += 1;
    if (runtimeReads === 2) return runtimePoll;
    return Response.json({ supported: true, installed: runtimeReads > 2, bytes: 100 });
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
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(runtimeReads).toBe(3);
    expect(host.querySelector('button')?.textContent).not.toBe('Cancel');
    expect(request.mock.calls.some(([url]) => url.endsWith('/profiles/install'))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
