import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SoundEffectsTool } from './SoundEffectsTool';
import { queryClient } from '../services/studioQueries';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
const catalogueUrl = '/v1/tools/sound-effects/model';
const installUrl = '/v1/music/audio-cpp/models/install';
const model = {
  id: 'moss_soundeffect', name: 'MOSS-SoundEffect v2', ready: false,
  missing: ['moss-soundeffect-v2-q8_0.gguf'], missing_bytes: 4_001_175_520,
  model_directory: 'audiocpp/models/moss_soundeffect',
  package_url: 'https://huggingface.co/audio-cpp/audio.cpp-gguf/blob/example/moss-soundeffect-v2-q8_0.gguf',
  license_url: 'https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0', installable: true,
  duration_seconds: { min: 0.1, max: 30, default: 10 },
};
const devices = { effects: { device: 'auto', build: 'CUDA 13', error: null, card: 'CUDA 13' } };
const button = (name: string) => Array.from(host.querySelectorAll('button')).find(element => element.textContent === name)!;
const downloadButton = () => Array.from(host.querySelectorAll('button')).find(element => element.textContent?.startsWith('Download MOSS-SoundEffect v2'))!;

async function renderTool() {
  const generate = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<SoundEffectsTool control="" busy={false} onGenerate={generate} />));
  return generate;
}

function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  queryClient.removeQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps Create disabled until the effect model is ready, then sends the description', async () => {
  let ready = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/v1/tools/devices' ? Response.json({ tools: devices }) : Response.json({
    ...model, ready, missing: ready ? [] : model.missing, missing_bytes: ready ? 0 : model.missing_bytes,
  })));
  const generate = await renderTool();
  expect(host.querySelector(`a[href="${model.package_url}"]`)).toBeNull();
  expect(downloadButton()).toBeDefined();
  expect(button('Generate sound effect'), 'the action waits until the model is here').toBeUndefined();

  ready = true;
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 1_100)); });
  edit(host.querySelector('textarea')!, 'Ceramic cup tapping on a wooden table');
  expect(button('Generate sound effect').disabled).toBe(false);
  act(() => button('Generate sound effect').click());
  expect(generate).toHaveBeenCalledWith({
    music_source: { kind: 'audio_cpp', model: 'moss_soundeffect' },
    style: 'Ceramic cup tapping on a wooden table', lyrics: '', duration_seconds: 10, output_format: 'wav32',
  });
});

it('retains effect runtime progress after a catalogue failure and allows reinstalling after cancellation', async () => {
  vi.useFakeTimers();
  const runtimeModel = { ...model, missing: ['audio.cpp runtime'], missing_bytes: 0 };
  let phase: 'missing' | 'failedRefresh' | 'installing' | 'cancelled' = 'missing';
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === installUrl && options?.method === 'POST') {
      phase = 'failedRefresh';
      return Response.json({ installing: true });
    }
    if (url === installUrl && options?.method === 'DELETE') {
      phase = 'cancelled';
      return Response.json({ cancelled: true });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (phase === 'failedRefresh') {
      phase = 'installing';
      return Response.json({ error: 'Catalogue unavailable' }, { status: 503 });
    }
    const installing = phase === 'installing';
    const download = installing ? { done: false, downloaded_bytes: 50, total_bytes: 100 }
      : phase === 'cancelled' ? { done: true, downloaded_bytes: 50, total_bytes: 100, error: 'cancelled' } : null;
    return Response.json({ ...runtimeModel, installing, download });
  });
  vi.stubGlobal('fetch', fetcher);
  await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  await act(async () => {
    button('Install MOSS-SoundEffect v2').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(host.textContent).toContain('MOSS-SoundEffect is unavailable.');
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  const progress = host.querySelector('[role="progressbar"]');
  const cancel = button('cancelDownload');
  expect(progress).not.toBeNull();
  expect(cancel.disabled).toBe(false);
  expect(button('Install MOSS-SoundEffect v2')).toBeUndefined();

  await act(async () => {
    button('Refresh models').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(button('Refresh models')).toBeUndefined();
  expect(host.querySelector('[role="progressbar"]')).toBe(progress);
  expect(progress?.getAttribute('aria-valuenow')).toBe('50');
  expect(button('cancelDownload')).toBe(cancel);

  await act(async () => {
    cancel.click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(fetcher.mock.calls.filter(([url]) => url === installUrl).map(([, options]) => [options?.method, options?.body])).toEqual([
    ['POST', JSON.stringify({ model: 'moss_soundeffect' })],
    ['DELETE', JSON.stringify({ model: 'moss_soundeffect' })],
  ]);
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(button('cancelDownload')).toBeUndefined();
  expect(button('Install MOSS-SoundEffect v2').disabled).toBe(false);
});

it('blocks downloads from a stale effect catalogue until Refresh models succeeds', async () => {
  vi.useFakeTimers();
  let failCatalogue = false;
  const fetcher = vi.fn(async (url: string) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    return failCatalogue ? Response.json({ error: 'Catalogue unavailable' }, { status: 503 }) : Response.json(model);
  });
  vi.stubGlobal('fetch', fetcher);
  await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(downloadButton().disabled).toBe(false);

  failCatalogue = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(downloadButton().disabled).toBe(true);
  act(() => downloadButton().click());
  expect(fetcher.mock.calls.some(([url]) => url === installUrl)).toBe(false);

  failCatalogue = false;
  await act(async () => {
    button('Refresh models').click();
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);
  expect(downloadButton().disabled).toBe(false);
});

it('requires successful readiness for the newly selected effect device before submitting', async () => {
  vi.useFakeTimers();
  const readyModel = { ...model, ready: true, missing: [], missing_bytes: 0 };
  let device = 'auto';
  let resolveRefresh: (response: Response) => void;
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === '/v1/tools/devices/effects' && options?.method === 'PUT') {
      device = JSON.parse(String(options.body)).device;
      return Response.json({ tools: { effects: { ...devices.effects, device, build: 'cpu' } } });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (device === 'auto') return Response.json(readyModel);
    return new Promise<Response>(resolve => { resolveRefresh = resolve; });
  });
  vi.stubGlobal('fetch', fetcher);
  const generate = await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  edit(host.querySelector('textarea')!, 'Wooden door creaking');
  edit(host.querySelector('input[type=number]')!, '6');
  const generateButton = () => button('Generate sound effect');
  expect(generateButton().disabled).toBe(false);

  await act(async () => button('separationRuntimeCpu').click());
  expect(device).toBe('cpu');
  expect(generateButton().disabled).toBe(true);
  act(() => generateButton().click());
  expect(generate).not.toHaveBeenCalled();

  await act(async () => {
    resolveRefresh(Response.json({ error: 'Catalogue unavailable' }, { status: 503 }));
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(generateButton()).toBeUndefined();
  await act(async () => button('Refresh models').click());
  expect(generateButton()).toBeUndefined();
  expect(generate).not.toHaveBeenCalled();

  await act(async () => {
    resolveRefresh(Response.json(readyModel));
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(generateButton().disabled).toBe(false);
  expect(button('Refresh models')).toBeUndefined();
  act(() => generateButton().click());
  expect(generate).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledWith(expect.objectContaining({ style: 'Wooden door creaking', duration_seconds: 6 }));
});
