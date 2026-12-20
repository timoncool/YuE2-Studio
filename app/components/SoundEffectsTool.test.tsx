import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SoundEffectsTool } from './SoundEffectsTool';
import { queryClient } from '../services/studioQueries';

let language = 'en';
vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language, t: (key: string) => key }),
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
  language = 'en';
  act(() => root?.unmount());
  host?.remove();
  queryClient.removeQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows the Slovenian effect description and supported prompt languages', async () => {
  language = 'sl';
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/tools/devices'
    ? { tools: devices } : { ...model, ready: true, missing: [], missing_bytes: 0 })));
  await renderTool();
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  expect(host.textContent).toContain('Zvočni učinki');
  expect(host.textContent).toContain('Iz opisa ustvari kratek zvok, na primer korake, dež ali loputanje vrat.');
  expect(host.textContent).toContain('Opis zvoka');
  expect(host.textContent).toContain('Model razume angleščino in kitajščino.');
  expect(button('Ustvari zvočni učinek').disabled).toBe(true);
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

it('keeps Install locked across a pane switch and still allows cancellation during a device change', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, missing: ['audio.cpp runtime'], missing_bytes: 0, installing: false, download: null };
  let finishSave!: (response: Response) => void;
  let finishCatalogue!: (response: Response) => void;
  let finishStale!: (response: Response) => void;
  let finishDeviceRead!: (response: Response) => void;
  let deferStale = false;
  let deferNew = false;
  let deferDeviceRead = false;
  let active = false;
  const requests: string[] = [];
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') {
      if (deferDeviceRead) return new Promise<Response>(resolve => { finishDeviceRead = resolve; });
      return Response.json({ tools: devices });
    }
    if (url === '/v1/tools/devices/effects' && options?.method === 'PUT') {
      requests.push(JSON.parse(String(options.body)).device);
      return new Promise<Response>(resolve => { finishSave = resolve; });
    }
    if (url === installUrl && options?.method === 'POST') {
      requests.push('POST');
      active = true;
      return Response.json({ installing: true });
    }
    if (url === installUrl && options?.method === 'DELETE') {
      requests.push('DELETE');
      active = false;
      return Response.json({ cancelled: true });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (deferStale) {
      deferStale = false;
      return new Promise<Response>(resolve => { finishStale = resolve; });
    }
    if (deferNew) return new Promise<Response>(resolve => { finishCatalogue = resolve; });
    return Response.json(active ? {
      ...runtime, installing: true, download: { done: false, downloaded_bytes: 25, total_bytes: 50 },
    } : runtime);
  });
  vi.stubGlobal('fetch', fetcher);
  const generate = await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  const install = () => button('Install MOSS-SoundEffect v2');
  await act(flush);
  expect(install().disabled).toBe(false);
  deferStale = true;
  await act(async () => {
    void queryClient.invalidateQueries({ queryKey: ['catalogue', catalogueUrl], exact: true });
    await flush();
  });

  act(() => button('separationRuntimeCpu').click());
  expect(install().disabled).toBe(true);
  act(() => install().click());
  act(() => button('separationRuntimeAuto').click());
  expect(requests).toEqual(['cpu']);

  deferNew = true;
  await act(async () => {
    finishSave(Response.json({ tools: { effects: { ...devices.effects, device: 'cpu', build: 'cpu' } } }));
    await flush();
  });
  expect(button('separationRuntimeCpu').classList.contains('border-pink-400')).toBe(true);
  await act(async () => { finishStale(Response.json(runtime)); await flush(); });
  expect(install().disabled).toBe(true);
  act(() => install().click());
  expect(requests).toEqual(['cpu']);

  deferNew = false;
  await act(async () => { finishCatalogue(Response.json(runtime)); await flush(); });
  expect(install().disabled).toBe(false);
  await act(async () => { install().click(); await flush(); });
  expect(requests).toEqual(['cpu', 'POST']);

  act(() => button('separationRuntimeAuto').click());
  expect(button('cancelDownload').disabled).toBe(false);
  await act(async () => { button('cancelDownload').click(); await flush(); });
  expect(requests).toEqual(['cpu', 'POST', 'auto', 'DELETE']);
  expect(install().disabled).toBe(true);

  act(() => root.render(null));
  await act(async () => {
    root.render(<SoundEffectsTool control="" busy={false} onGenerate={generate} />);
    await flush();
  });
  expect(install().disabled).toBe(true);
  expect(button('separationRuntimeCpu').closest('fieldset')?.disabled).toBe(true);
  act(() => install().click());
  act(() => button('separationRuntimeCpu').click());
  expect(requests).toEqual(['cpu', 'POST', 'auto', 'DELETE']);

  deferDeviceRead = true;
  await act(async () => {
    finishSave(Response.json({ error: 'Could not save selection' }, { status: 503 }));
    await flush();
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
  expect(button('separationRuntimeCpu').classList.contains('border-pink-400')).toBe(true);
  expect(install().disabled).toBe(true);
  await act(async () => {
    finishDeviceRead(Response.json({ error: 'Device read unavailable' }, { status: 503 }));
    await flush();
  });
  expect(install().disabled).toBe(true);
  act(() => install().click());
  expect(requests).toEqual(['cpu', 'POST', 'auto', 'DELETE']);
  act(() => host.querySelector<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')!.click());
  expect(host.textContent).toContain('Could not save selection');

  await act(async () => { button('Retry').click(); await flush(); });
  deferNew = true;
  await act(async () => { finishDeviceRead(Response.json({ tools: devices })); await flush(); });
  expect(button('separationRuntimeAuto').classList.contains('border-pink-400')).toBe(true);
  expect(install().disabled).toBe(true);
  act(() => install().click());
  expect(requests).toEqual(['cpu', 'POST', 'auto', 'DELETE']);

  deferNew = false;
  await act(async () => { finishCatalogue(Response.json(runtime)); await flush(); });
  expect(install().disabled).toBe(false);
});

it('retries a failed device refresh after reopening with a cached selection', async () => {
  vi.useFakeTimers();
  let deviceReads = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === catalogueUrl) return Response.json(model);
    if (url !== '/v1/tools/devices') throw new Error(`Unexpected URL: ${url}`);
    deviceReads += 1;
    if (deviceReads === 1) return Response.json({ tools: devices });
    if (deviceReads === 2) return Response.json({ error: 'Device read unavailable' }, { status: 503 });
    return Response.json({ tools: { effects: { ...devices.effects, device: 'cpu', build: 'cpu', card: null } } });
  }));
  const generate = await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  await act(flush);
  expect(button('separationRuntimeAuto').classList.contains('border-pink-400')).toBe(true);

  act(() => root.render(null));
  await act(async () => {
    root.render(<SoundEffectsTool control="" busy={false} onGenerate={generate} />);
    await flush();
  });
  expect(deviceReads).toBe(2);
  expect(button('separationRuntimeAuto').classList.contains('border-pink-400')).toBe(true);

  await act(async () => { button('Retry').click(); await flush(); });
  expect(deviceReads).toBe(3);
  expect(button('separationRuntimeCpu').classList.contains('border-pink-400')).toBe(true);
  expect(button('separationRuntimeGpu').disabled).toBe(true);
  expect(button('Retry')).toBeUndefined();
});

it('rejects verification for a device that is superseded before its catalogue returns', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, missing: ['audio.cpp runtime'], missing_bytes: 0 };
  const saves: Array<{ device: string; finish: (response: Response) => void }> = [];
  const reads: Array<{ signal: AbortSignal; finish: (response: Response) => void }> = [];
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') return Response.json({ tools: devices });
    if (url === '/v1/tools/devices/effects' && options?.method === 'PUT') {
      const { device } = JSON.parse(String(options.body));
      return new Promise<Response>(finish => { saves.push({ device, finish }); });
    }
    if (url === installUrl && options?.method === 'POST') return Response.json({ installing: true });
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (saves.length === 0) return Response.json(runtime);
    if (!options?.signal) throw new Error('Expected a catalogue abort signal');
    const signal = options.signal;
    return new Promise<Response>(finish => { reads.push({ signal, finish }); });
  });
  vi.stubGlobal('fetch', fetcher);
  await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  const install = () => button('Install MOSS-SoundEffect v2');
  await act(flush);

  act(() => button('separationRuntimeCpu').click());
  await act(async () => {
    saves[0].finish(Response.json({ tools: { effects: { ...devices.effects, device: 'cpu', build: 'cpu' } } }));
    await flush();
  });
  expect(reads).toHaveLength(1);
  expect(install().disabled).toBe(true);

  act(() => button('separationRuntimeAuto').click());
  expect(saves.map(save => save.device)).toEqual(['cpu', 'auto']);
  expect(reads[0].signal.aborted).toBe(true);
  await act(async () => { reads[0].finish(Response.json({ ...runtime, ready: true })); await flush(); });
  expect(install().disabled).toBe(true);
  act(() => install().click());
  expect(fetcher.mock.calls.some(([url]) => url === installUrl)).toBe(false);

  await act(async () => { saves[1].finish(Response.json({ tools: devices })); await flush(); });
  expect(reads).toHaveLength(2);
  expect(install().disabled).toBe(true);
  await act(async () => { reads[1].finish(Response.json(runtime)); await flush(); });
  expect(install().disabled).toBe(false);
  await act(async () => { install().click(); await flush(); });
  expect(fetcher.mock.calls.filter(([url]) => url === installUrl)).toHaveLength(1);
});

it('times out a stalled device save and read-back without unlocking Install', async () => {
  vi.useFakeTimers();
  const runtime = { ...model, missing: ['audio.cpp runtime'], missing_bytes: 0 };
  const stalledRequests: AbortSignal[] = [];
  let savingStarted = false;
  let retryDeviceRead = false;
  const fetcher = vi.fn(async (url: string, options?: RequestInit) => {
    if (url === catalogueUrl) return Response.json(runtime);
    if (url === '/v1/tools/devices/effects' && options?.method === 'PUT') {
      savingStarted = true;
    } else if (url === '/v1/tools/devices') {
      if (!savingStarted) return Response.json({ tools: devices });
      if (retryDeviceRead) {
        return Response.json({ tools: { effects: { ...devices.effects, device: 'cpu', build: 'cpu' } } });
      }
    } else {
      throw new Error(`Unexpected URL: ${url}`);
    }
    const signal = options?.signal;
    if (!signal) throw new Error('Expected a device request abort signal');
    stalledRequests.push(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  vi.stubGlobal('fetch', fetcher);
  const generate = await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  const install = () => button('Install MOSS-SoundEffect v2');
  await act(flush);
  expect(install().disabled).toBe(false);

  act(() => button('separationRuntimeCpu').click());
  expect(install().disabled).toBe(true);
  act(() => root.render(null));
  await act(async () => {
    root.render(<SoundEffectsTool control="" busy={false} onGenerate={generate} />);
    await flush();
  });
  expect(button('separationRuntimeCpu').closest('fieldset')?.disabled).toBe(true);

  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(stalledRequests).toHaveLength(2);
  for (const signal of stalledRequests) expect(signal.aborted).toBe(true);
  expect(button('separationRuntimeAuto').classList.contains('border-pink-400')).toBe(true);
  expect(install().disabled).toBe(true);
  act(() => install().click());
  expect(fetcher.mock.calls.some(([url]) => url === installUrl)).toBe(false);

  retryDeviceRead = true;
  await act(async () => { button('Retry').click(); await flush(); });
  expect(button('separationRuntimeCpu').classList.contains('border-pink-400')).toBe(true);
  expect(install().disabled).toBe(false);
});

it('does not generate from old readiness after a failed save changes the device', async () => {
  vi.useFakeTimers();
  const readyModel = { ...model, ready: true, missing: [], missing_bytes: 0 };
  let device = 'auto';
  let finishCatalogue!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/tools/devices') {
      return Response.json({ tools: { effects: { ...devices.effects, device } } });
    }
    if (url === '/v1/tools/devices/effects' && options?.method === 'PUT') {
      device = 'cpu';
      return Response.json({ error: 'Could not persist selection' }, { status: 500 });
    }
    if (url !== catalogueUrl) throw new Error(`Unexpected URL: ${url}`);
    if (device === 'auto') return Response.json(readyModel);
    return new Promise<Response>(resolve => { finishCatalogue = resolve; });
  }));
  const generate = await renderTool();
  const flush = async () => { await vi.advanceTimersByTimeAsync(20); };
  await act(flush);
  edit(host.querySelector('textarea')!, 'Wooden door creaking');
  expect(button('Generate sound effect').disabled).toBe(false);

  await act(async () => { button('separationRuntimeCpu').click(); await flush(); });
  expect(button('separationRuntimeCpu').classList.contains('border-pink-400')).toBe(true);
  expect(button('Generate sound effect').disabled).toBe(true);
  act(() => button('Generate sound effect').click());
  expect(generate).not.toHaveBeenCalled();

  await act(async () => {
    finishCatalogue(Response.json({ ...readyModel, ready: false, missing: ['audio.cpp runtime'] }));
    await flush();
  });
  expect(button('Generate sound effect')).toBeUndefined();
  expect(button('Install MOSS-SoundEffect v2').disabled).toBe(false);
});
