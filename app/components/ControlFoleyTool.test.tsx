import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ControlFoleyTool } from './ControlFoleyTool';
import { queryClient } from '../services/studioQueries';

let language = 'en';
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language, t: (key: string) => key }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const catalogueUrl = '/v1/tools/controlfoley/model';
const installUrl = '/v1/music/audio-cpp/models/install';
const model = {
  id: 'controlfoley', name: 'ControlFoley', ready: true, missing: [], missing_bytes: 0, installable: true,
  license_url: 'https://huggingface.co/YJX-Xiaomi/ControlFoley',
  duration_seconds: { min: 0.2, max: 8, default: 8 },
};
const devices = { foley: { device: 'auto', build: 'CUDA 13', error: null, card: 'CUDA 13' } };
const button = (name: string) => Array.from(host.querySelectorAll('button')).find(element => element.textContent === name)!;

async function renderTool() {
  const generate = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ControlFoleyTool control="" busy={false} onGenerate={generate} />));
  return generate;
}

afterEach(() => {
  language = 'en';
  act(() => root?.unmount());
  host?.remove();
  queryClient.removeQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
  queryClient.removeQueries({ queryKey: ['audio-install-attempt', catalogueUrl], exact: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows Slovenian video selection guidance before choosing a local clip', async () => {
  language = 'sl';
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    Response.json(url === '/v1/tools/devices' ? { tools: devices } : model)));
  await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(host.textContent).toContain('Iz slike in po želji kratkega opisa ustvari zvok videa, na primer korake, udarce in zvoke okolja.');
  expect(button('Izberite video').getAttribute('aria-label')).toBe('Izvirni video: Izberite video');
  expect(host.textContent).toContain('Opis zvoka (neobvezno)');
  expect(button('Ustvari zvok').disabled).toBe(true);
});

it('uploads the original clip and sends the stored name to ControlFoley', async () => {
  const source = new File(['original video bytes'], 'scene.mp4', { type: 'video/mp4' });
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url.includes('/v1/videos?name=')) {
      expect(options?.body).toBe(source);
      return Response.json({ name: 'stored-clip.mp4' });
    }
    return Response.json(model);
  });
  vi.stubGlobal('fetch', fetcher);
  const generate = await renderTool();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(button('Generate sound').disabled).toBe(true);
  const input = host.querySelector('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [source] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => button('Generate sound').click());
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/v1/videos?name=foley-'), { method: 'POST', body: source });
  expect(generate).toHaveBeenCalledWith({
    music_source: { kind: 'audio_cpp', model: 'controlfoley' }, controlfoley_video: 'stored-clip.mp4',
    style: '', lyrics: '', duration_seconds: 8, output_format: 'wav32',
  });
});

it('retains ControlFoley progress across a failed refresh and keeps a cancelled runtime retry available', async () => {
  vi.useFakeTimers();
  const missingModel = { ...model, ready: false, missing: ['model.gguf'], missing_bytes: 2_000_000_000 };
  const runtimeModel = { ...model, ready: false, missing: ['audio.cpp runtime'] };
  let installAttempts = 0;
  let cancelled = false;
  let refreshes = 0;
  let failCatalogue = false;
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === installUrl && options?.method === 'POST') {
      installAttempts += 1;
      return Response.json({ installing: true });
    }
    if (url === installUrl && options?.method === 'DELETE') {
      cancelled = true;
      return Response.json({ cancelled: true });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (installAttempts === 0) return Response.json(missingModel);
    if (installAttempts === 2) return Response.json({ ...runtimeModel, installing: !cancelled,
      download: { done: cancelled, downloaded_bytes: 40, total_bytes: 100, error: cancelled ? 'cancelled' : null },
    });
    refreshes += 1;
    if (refreshes === 1 || failCatalogue) return Response.json({ error: 'Catalogue unavailable' }, { status: 503 });
    if (refreshes === 2) return Response.json({ ...missingModel, installing: true,
      download: { done: false, downloaded_bytes: 40, total_bytes: 100 },
    });
    return Response.json({ ...runtimeModel, installing: false,
      download: { done: true, downloaded_bytes: 40, total_bytes: 100, error: 'Runtime installation failed' },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  const download = Array.from(host.querySelectorAll('button')).find(element => element.textContent?.startsWith('Download ControlFoley'))!;
  await act(async () => {
    download.click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(host.textContent).toContain('Could not check model availability.');
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(button('Refresh models')).toBeDefined();
  const progress = host.querySelector('[role="progressbar"]');
  const cancel = button('cancelDownload');
  expect(progress).not.toBeNull();
  expect(cancel.disabled).toBe(false);
  expect(host.contains(download)).toBe(false);

  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(button('Refresh models')).toBeUndefined();
  expect(host.querySelector('[role="progressbar"]')).toBe(progress);
  expect(progress?.getAttribute('aria-valuenow')).toBe('40');
  expect(button('cancelDownload')).toBe(cancel);

  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(button('cancelDownload')).toBeUndefined();
  expect(host.textContent).toContain('Could not download the model');
  expect(button('Generate sound')).toBeUndefined();
  expect(button('Install ControlFoley').disabled).toBe(false);

  failCatalogue = true;
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(Array.from(host.querySelectorAll('[role="alert"]')).map(alert => alert.querySelector('p')?.textContent)).toEqual([
    'Could not download the model', 'Could not check model availability.',
  ]);
  expect(button('Install ControlFoley').disabled).toBe(true);
  act(() => button('Install ControlFoley').click());
  expect(fetcher.mock.calls.filter(([url, options]) => url === installUrl && options?.method === 'POST')).toHaveLength(1);

  failCatalogue = false;
  await act(async () => {
    button('Refresh models').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.textContent).toContain('Could not download the model');
  expect(button('Install ControlFoley').disabled).toBe(false);

  await act(async () => {
    button('Install ControlFoley').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(installAttempts).toBe(2);
  expect(button('cancelDownload').disabled).toBe(false);
  await act(async () => {
    button('cancelDownload').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(fetcher.mock.calls).toContainEqual([installUrl, expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ model: 'controlfoley' }) })]);
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(button('Install ControlFoley').disabled).toBe(false);
});

it('releases a lost install only after a fresh idle catalogue and keeps FFmpeg guidance beside the old error', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, ready: false, missing: ['audio.cpp runtime'], installing: false, download: null };
  let mode: 'runtime' | 'offline' | 'ffmpeg' = 'runtime';
  let posts = 0;
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === installUrl && options?.method === 'POST') {
      posts += 1;
      mode = 'offline';
      return Response.json({ installing: true });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (mode === 'offline') return Response.json({ error: 'Restarting' }, { status: 503 });
    if (mode === 'ffmpeg') return Response.json({
      ...runtime, missing: ['FFmpeg'],
      download: { done: true, downloaded_bytes: 20, total_bytes: 40, error: 'Previous CUDA runtime failed' },
    });
    return Response.json(runtime);
  });
  vi.stubGlobal('fetch', fetcher);
  await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  await act(flush);
  await act(async () => { button('Install ControlFoley').click(); await flush(); });
  expect(posts).toBe(1);
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
  expect(button('cancelDownload').disabled).toBe(false);
  mode = 'runtime';
  await act(async () => { button('Refresh models').click(); await flush(); });
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(button('Install ControlFoley').disabled).toBe(false);

  mode = 'ffmpeg';
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
    await flush();
  });
  expect(button('Install ControlFoley')).toBeUndefined();
  expect(host.textContent).toContain('Install FFmpeg');
  act(() => host.querySelector<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')!.click());
  expect(host.textContent).toContain('Previous CUDA runtime failed');
  expect(posts).toBe(1);
});

it('keeps the first post-install read and Cancel across a pane switch', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, ready: false, missing: ['audio.cpp runtime'], installing: false, download: null };
  let finishStatus!: (response: Response) => void;
  let installStarted = false;
  let cancelled = false;
  let postInstallReads = 0;
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === installUrl && options?.method === 'POST') {
      installStarted = true;
      return Response.json({ installing: true });
    }
    if (url === installUrl && options?.method === 'DELETE') {
      cancelled = true;
      return Response.json({ cancelled: true });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (!installStarted || cancelled) return Response.json(runtime);
    postInstallReads += 1;
    if (postInstallReads > 1) return Response.json({ error: 'Catalogue unavailable' }, { status: 503 });
    return new Promise<Response>(resolve => { finishStatus = resolve; });
  });
  vi.stubGlobal('fetch', fetcher);
  const generate = await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  const reopen = async () => {
    root.render(<ControlFoleyTool control="" busy={false} onGenerate={generate} />);
    await flush();
  };
  await act(flush);
  await act(async () => { button('Install ControlFoley').click(); await flush(); });
  expect(postInstallReads).toBe(1);

  act(() => root.render(null));
  await act(reopen);
  expect(button('Install ControlFoley')).toBeUndefined();
  expect(button('cancelDownload').disabled).toBe(false);
  expect(postInstallReads).toBe(1);

  act(() => root.render(null));
  await act(async () => {
    finishStatus(Response.json({
      ...runtime, installing: true,
      download: { done: false, downloaded_bytes: 30, total_bytes: 50 },
    }));
    await flush();
  });
  await act(reopen);
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('60');
  expect(button('cancelDownload').disabled).toBe(false);
  expect(button('Install ControlFoley')).toBeUndefined();
  expect(postInstallReads).toBe(2);

  await act(async () => { button('cancelDownload').click(); await flush(); });
  expect(cancelled).toBe(true);
  expect(button('Install ControlFoley').disabled).toBe(false);
});

it('unlocks ControlFoley after an unchanged catalogue refresh at the same timestamp', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, ready: false, missing: ['audio.cpp runtime'], installing: false, download: null };
  let finishCatalogue!: (response: Response) => void;
  let saved = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === '/v1/tools/devices/foley') {
      saved = true;
      return Response.json({ tools: { foley: { ...devices.foley, device: 'cpu', build: 'cpu' } } });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (!saved) return Response.json(runtime);
    return new Promise<Response>(resolve => { finishCatalogue = resolve; });
  }));
  await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  const install = () => button('Install ControlFoley');
  const readCatalogue = () => queryClient.getQueryState(['catalogue', catalogueUrl])!;
  await act(flush);
  const previous = readCatalogue();
  expect(install().disabled).toBe(false);

  await act(async () => { button('separationRuntimeCpu').click(); await flush(); });
  expect(install().disabled).toBe(true);
  vi.setSystemTime(previous.dataUpdatedAt);
  await act(async () => { finishCatalogue(Response.json(runtime)); });

  const verified = readCatalogue();
  expect(verified.data).toBe(previous.data);
  expect(verified.dataUpdatedAt).toBe(previous.dataUpdatedAt);
  expect(verified.dataUpdateCount).toBe(previous.dataUpdateCount + 1);
  expect(install().disabled).toBe(false);
});
