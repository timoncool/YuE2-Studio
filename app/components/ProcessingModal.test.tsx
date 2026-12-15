import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Song } from '../types';
import { ProcessingModal } from './ProcessingModal';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));
vi.mock('./kit/SoundSource', () => ({
  SoundSource: ({ value, onChange, none }: { value: unknown; onChange: (pick: unknown) => void; none: string }) => (
    <div>
      {!value && <span>{none}</span>}
      <button type="button" onClick={() => onChange({ songId: 'library-id', title: 'Library reference', origin: 'library' })}>Library reference</button>
      <button type="button" onClick={() => onChange({ songId: 'imported-id', title: 'Imported reference', origin: 'file' })}>Imported reference</button>
    </div>
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  ['Library reference', 'library-id'],
  ['Imported reference', 'imported-id'],
])('uses %s as the mastering reference', async (choice, songId) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const requests = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({ started: true }));
  vi.stubGlobal('fetch', requests);
  const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === text)!;
  try {
    await act(async () => root.render(<ProcessingModal
      song={{ id: 'source', title: 'Source' } as Song} onClose={() => {}} onKept={() => {}} />));
    act(() => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="processMaster"]')!.click());
    expect(button('processStart').disabled).toBe(true);
    expect(host.textContent).toContain('processReferenceNone');
    act(() => button(choice).click());
    expect(button('processStart').disabled).toBe(false);
    await act(async () => button('processStart').click());
    const [, post] = requests.mock.calls.find(([url]) => url === '/v1/library/songs/source/process')!;
    expect(JSON.parse(String(post?.body))).toEqual({ master: { type: 'song', song_id: songId } });
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('posts the selected range and returns the saved library take', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const openTake = vi.fn();
  const requests = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url === '/v1/processing') return Response.json({
      run: { done: true, preview_ready: true, stages: ['normalize'], song_id: 'source/1' },
    });
    if (url === '/v1/processing/keep') return Response.json({
      id: 'new-take', title: 'Edited take', audio_path: 'edited.wav', created_at: '2026-11-21T00:00:00Z',
      metadata: { derived: { from: 'source/1', tool: 'processing' } },
    });
    return Response.json({ started: true });
  });
  vi.stubGlobal('fetch', requests);
  const toggle = (label: string) => act(() => {
    host.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${label}"]`)!.click();
  });
  const setNumber = (label: string, value: string) => act(() => {
    const target = [...host.querySelectorAll('label')].find(item => item.textContent === label)!.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(target, value);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const start = () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'processStart')!;
  try {
    await act(async () => root.render(<ProcessingModal
      song={{ id: 'source/1', title: 'Source recording', audioUrl: '/source.wav' } as Song}
      onClose={() => {}} onKept={openTake} />));
    toggle('processNormalize');
    expect(start().disabled).toBe(false);
    toggle('processRegion');
    expect(start().disabled).toBe(true);
    setNumber('processRegionStart', '2.5');
    setNumber('processRegionEnd', '2');
    expect(start().disabled).toBe(true);
    setNumber('processRegionEnd', '3.75');
    expect(start().disabled).toBe(false);
    await act(async () => start().click());
    const [, post] = requests.mock.calls.find(([url]) => url === '/v1/library/songs/source%2F1/process')!;
    expect(JSON.parse(String(post?.body))).toEqual({
      normalize: { peak_clip: 10 }, region: { start_seconds: 2.5, end_seconds: 3.75 },
    });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    const keep = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'processKeep')!;
    await act(async () => keep.click());
    expect(openTake).toHaveBeenCalledWith(expect.objectContaining({
      id: 'new-take', audioUrl: '/v1/library/media/new-take', derived: expect.objectContaining({ from: 'source/1' }),
    }));
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
  }
});

function vstButton(host: HTMLElement, label: string): HTMLButtonElement {
  return [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === label)!;
}

function vstPicker(host: HTMLElement): HTMLInputElement {
  return host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="processVstChoose"]')!;
}

function pickVst(host: HTMLElement, name: string) {
  act(() => vstPicker(host).click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.trim() === name)!;
  act(() => option.click());
}

it('keeps the VST choice after adding a folder and after its bundle is found by the system scan', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const manual = { name: 'Эхо', vendor: '', path: 'C:\\Мои эффекты\\Эхо.VST3' };
  const system = { name: 'Эхо', vendor: 'SDK', path: 'C:/Мои эффекты/Эхо.VST3/Contents/x86_64-win/Эхо.VST3' };
  const another = { name: 'Other effect', vendor: '', path: 'C:\\More effects\\Other.vst3' };
  const requests = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/processing/vst') return Response.json({ available: true, custom: true, plugins: [manual] });
    if (url === '/v1/processing/vst/scan') return Response.json({ available: true, plugins: [system, another] });
    if (url === '/v1/processing/vst/folders') {
      const plugins = options?.method === 'DELETE' ? [another] : [manual, another];
      return Response.json({ available: true, custom: options?.method !== 'DELETE', plugins });
    }
    return Response.json({});
  });
  vi.stubGlobal('fetch', requests);
  try {
    await act(async () => root.render(<ProcessingModal
      song={{ id: 'source', title: 'Source' } as Song} onClose={() => {}} onKept={() => {}} />));
    act(() => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="processVst"]')!.click());
    pickVst(host, 'Эхо');
    expect(vstPicker(host).value).toBe('Эхо');
    await act(async () => vstButton(host, '+ processVstFolder').click());
    expect(requests).toHaveBeenCalledWith('/v1/processing/vst/folders', { method: 'POST' });
    expect(vstPicker(host).value).toBe('Эхо');
    await act(async () => vstButton(host, 'processVstRescan').click());
    expect(requests).toHaveBeenCalledWith('/v1/processing/vst/scan', { method: 'POST', signal: expect.any(AbortSignal) });
    expect(vstPicker(host).value).toBe('Эхо · SDK');
    expect(vstButton(host, 'processVstAdd').disabled).toBe(false);

    await act(async () => vstButton(host, 'processVstForget').click());
    expect(requests).toHaveBeenCalledWith('/v1/processing/vst/folders', { method: 'DELETE' });
    expect(vstPicker(host).value).toBe('processVstChoose');
    expect(vstButton(host, 'processVstAdd').disabled).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('restores the saved custom list when reopened and keeps the VST choice and chain after a failed scan', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  let root = createRoot(host);
  const effect = { name: 'Ночной ревербератор', vendor: '', path: 'C:\\Каталог эффектов\\Room.vst3' };
  const timeout = 'the VST3 scan failed; the previous plugin list was kept: timed out after 180 s';
  const requests = vi.fn(async (url: string) => {
    if (url === '/v1/processing/vst') return Response.json({ available: true, custom: true, plugins: [effect] });
    if (url === '/v1/processing/vst/scan') return Response.json({ error: timeout }, { status: 502 });
    return Response.json({});
  });
  vi.stubGlobal('fetch', requests);
  const open = async () => {
    await act(async () => root.render(<ProcessingModal
      song={{ id: 'source', title: 'Source' } as Song} onClose={() => {}} onKept={() => {}} />));
    act(() => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="processVst"]')!.click());
  };
  try {
    await open();
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    expect(requests.mock.calls.filter(([url]) => url === '/v1/processing/vst')).toHaveLength(2);
    expect(vstButton(host, 'processVstForget')).toBeDefined();
    pickVst(host, effect.name);
    act(() => vstButton(host, 'processVstAdd').click());
    pickVst(host, effect.name);

    await act(async () => vstButton(host, 'processVstRescan').click());
    const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).not.toContain(timeout);
    const details = vstButton(alert, 'Details');
    expect(details.getAttribute('aria-expanded')).toBe('false');
    act(() => details.click());
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(alert.textContent).toContain(timeout);
    expect(vstPicker(host).value).toBe(effect.name);
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Ночной ревербератор"]')?.checked).toBe(true);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('cancels a system scan without changing the choice or chain, and aborts the next scan on unmount', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const effect = { name: 'Echo', vendor: '', path: 'C:/Effects/Echo.vst3' };
  const scans: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/processing/vst') return Response.json({ available: true, plugins: [effect] });
    if (url === '/v1/processing/vst/scan') {
      return new Promise<Response>(resolve => scans.push({ signal: options!.signal!, resolve }));
    }
    return Response.json({});
  }));
  let mounted = true;
  try {
    await act(async () => root.render(<ProcessingModal
      song={{ id: 'source', title: 'Source' } as Song} onClose={() => {}} onKept={() => {}} />));
    act(() => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="processVst"]')!.click());
    pickVst(host, effect.name);
    act(() => vstButton(host, 'processVstAdd').click());
    pickVst(host, effect.name);

    const vstSection = vstPicker(host).closest('section')!;
    act(() => vstButton(host, 'processVstRescan').click());
    expect(scans[0].signal.aborted).toBe(false);
    act(() => vstButton(vstSection, 'processVstCancelScan').click());
    expect(scans[0].signal.aborted).toBe(true);
    act(() => vstButton(host, 'processVstRescan').click());

    await act(async () => scans[0].resolve(Response.json({ plugins: [] })));
    expect(vstPicker(host).value).toBe(effect.name);
    expect(host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Echo"]')?.checked).toBe(true);
    expect(vstButton(vstSection, 'processVstCancelScan')).toBeDefined();
    expect(scans[1].signal.aborted).toBe(false);

    act(() => root.unmount());
    mounted = false;
    expect(scans[1].signal.aborted).toBe(true);
    await act(async () => scans[1].resolve(Response.json({ plugins: [] })));
  } finally {
    if (mounted) act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
