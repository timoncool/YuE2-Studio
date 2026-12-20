import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { sa3TrainingText } from './HotStepSa3Training';
import { RvcBurnTraining, rvcBurnText } from './RvcBurnTraining';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));

it('provides Slovenian SA3 and RVC training text and keeps the English RVC fallback', () => {
  expect(sa3TrainingText.sl).toEqual([
    'Pogon za treniranje',
    'Potrebne so instrumentalne pesmi z opisom sloga.',
    'Potrebna je kartica NVIDIA CUDA.',
    'Trener HOT-Step CUDA ni na voljo.',
    'Namesti paket za treniranje',
    'Nameščam paket za treniranje …',
    'Dolžina izseka (s)',
  ]);
  expect(rvcBurnText('sl')).toEqual([
    'V podatkovni nabor dodajte izoliran posnetek vokala.',
    'RVC Burn potrebuje kartico NVIDIA CUDA.',
    'Komponente RVC Burn',
  ]);
  expect(rvcBurnText('unknown')).toEqual(rvcBurnText('en'));
});

it('refreshes instead of waiting for progress when setup starts no download', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let repaired = false;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      repaired = true;
      return Response.json({ started: false });
    }
    return Response.json({
      ready: repaired, cuda: true, missing: repaired ? [] : ['ONNX Runtime CPU libraries'],
      installable: true, missing_bytes: repaired ? 0 : 80_000_000, download: null,
    });
  }));
  const host = document.createElement('div');
  const root = createRoot(host);
  const dataset = { id: 'dataset', name: 'Voice', trigger: '', created_at: '0', items: [] };
  const onError = vi.fn();
  try {
    await act(async () => root.render(<RvcBurnTraining dataset={dataset} busy={false} onStarted={vi.fn()} onError={onError} />));
    const install = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('80'))!;
    await act(async () => install.click());
    expect(host.textContent).not.toContain('Installing');
    expect(host.querySelector('progress')).toBeNull();
    expect(install.isConnected).toBe(false);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('starts with 200 epochs, a slider held to what the server takes and the voice name', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const request = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? Response.json({ id: 'run' })
    : Response.json({ ready: true, cuda: true, missing: [], installable: true, missing_bytes: 0, download: null }));
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const item = { id: 'one', title: 'Take', instrumental: false, seconds: 30 };
  const dataset = { id: 'dataset', name: 'Anna', trigger: '', created_at: '0', items: [item] } as never;
  const started = vi.fn();
  try {
    await act(async () => root.render(<RvcBurnTraining dataset={dataset} busy={false} onStarted={started} onError={vi.fn()} />));
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect([slider.min, slider.max, slider.step, slider.value]).toEqual(['20', '500', '10', '200']);
    expect(host.querySelector('input[type="number"]')).toBeNull();
    const name = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(name.value).toBe('Anna');
    const start = [...host.querySelectorAll('button')].find(button => button.textContent === 'Train the voice')!;
    await act(async () => start.click());
    const [, init] = request.mock.calls.find(([, options]) => options?.method === 'POST')!;
    expect(JSON.parse(String(init?.body))).toEqual({ dataset_id: 'dataset', name: 'Anna',
      settings: { epochs: 200, batch_size: 4, learning_rate: 0.0001 } });
    expect(started).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('downloads from the configured runtime source, shows progress after mounting, and cancels', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let started = false;
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      started = true;
      return Response.json({ started: true }, { status: 202 });
    }
    if (init?.method === 'DELETE') started = false;
    return Response.json({
      ready: false, cuda: true, missing: ['RVC Burn'], installable: true, missing_bytes: 900_000_000,
      download: started ? { downloaded_bytes: 500_000_000, total_bytes: 900_000_000, done: false } : null,
    });
  });
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  const root = createRoot(host);
  const dataset = { id: 'dataset', name: 'Voice', trigger: '', created_at: '0', items: [] };
  const onError = vi.fn();
  const render = () => root.render(<RvcBurnTraining dataset={dataset} busy={false} onStarted={vi.fn()} onError={onError} />);
  try {
    await act(async () => render());
    const download = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('900'))!;
    await act(async () => download.click());
    await act(async () => vi.advanceTimersByTimeAsync(700));
    expect(host.querySelector('progress')?.value).toBe(500_000_000);
    expect(request.mock.calls.some(([url, init]) => url === '/v1/training/rvc-burn/setup' && init?.method === 'POST')).toBe(true);
    await act(async () => root.render(null));
    await act(async () => render());
    expect(host.querySelector('progress')?.value).toBe(500_000_000);
    const stop = [...host.querySelectorAll('button')].find(button => button.textContent === 'cancel')!;
    await act(async () => stop.click());
    expect(request.mock.calls.some(([url, init]) => url === '/v1/training/rvc-burn/setup' && init?.method === 'DELETE')).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
