import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { EngineSettings } from './EngineSettings';

let settingsLanguage = 'en';
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({
  t: (key: string) => key === 'hubRunsTraining' ? 'Training from {vram} GB' : key === 'gpuChoiceMissing' || key === 'gpuChoiceGone' ? `${key} {index}` : key,
  language: settingsLanguage,
}) }));
vi.mock('../services/studioQueries', () => ({ useSetupStatus: () => ({}), SELF_READ: {} }));

it('shows the active GPU in German when Performance opens', async () => {
  settingsLanguage = 'de';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => Response.json(url === '/engine/options'
    ? { options: { backend: 'vulkan' }, platform: 'windows', running_gpu_name: 'Radeon' } : { cards: [] }));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    expect(host.textContent).toContain('Läuft auf: Radeon');
  } finally {
    settingsLanguage = 'en';
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows the running GPU and automatic HIP selection in Slovenian', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  settingsLanguage = 'sl';
  try {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/engine/options') return Response.json({ options: { backend: 'hip' }, platform: 'windows', running_gpu_name: 'Radeon' });
      if (url === '/engine/hip') return Response.json({ platform_supported: true, installed: true });
      if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
      if (url === '/v1/system/gpus?backend=hip') return Response.json({ cards: [
        { index: 0, uuid: 'vulkan:00000000-0300-0000-0000-000000000000', name: 'Radeon', memory_gb: 16, pci: '03:00.0' },
      ] });
      return Response.json({ cards: [] });
    });
    await act(async () => root.render(<EngineSettings />));
    expect(host.textContent).toContain('Teče na: Radeon');
    const picker = host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]');
    expect(picker?.value).toBe('Kartica AMD z največ pomnilnika, za katero je na voljo paket HIP');
  } finally {
    settingsLanguage = 'en';
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('lists even one Vulkan card after a backend switch and drops a late CUDA response', async () => {
  let replyCuda!: (response: Response) => void;
  const cuda = new Promise<Response>(resolve => { replyCuda = resolve; });
  const fetch = vi.fn(async (url: string) => {
    if (url === '/engine/options') return Response.json({ options: { backend: 'auto' }, platform: 'windows' });
    if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
    if (url === '/v1/system/gpus?backend=cuda') return (await cuda).clone();
    if (url === '/v1/system/gpus?backend=vulkan') return Response.json({ cards: [{ index: 0, uuid: 'vulkan:1002:Radeon', name: 'Radeon', memory_gb: 8 }] });
    return Response.json({});
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetch);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const compute = host.querySelector('[role="radiogroup"][aria-label="computeBackendLabel"]')!;
    const runs = compute.parentElement?.nextElementSibling;
    expect(runs?.querySelector('summary')?.textContent).toBe('hubRunsTitle');
    expect(runs?.textContent).toContain('Training from 8 GB');
    const vulkan = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === 'computeBackend_vulkan')!;
    await act(async () => vulkan.click());
    await act(async () => replyCuda(Response.json({ cards: [{ index: 0, uuid: 'GPU-cuda', name: 'CUDA card', memory_gb: 16 }] })));
    act(() => host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]')!.click());
    const list = document.querySelector('[role="listbox"][aria-label="gpuChoice"]');
    expect(list?.textContent).toContain('Radeon');
    expect(list?.textContent).not.toContain('CUDA card');
    expect(fetch).toHaveBeenCalledWith('/v1/system/gpus?backend=vulkan', { headers: {} });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['vulkan', 'cuda'])('displays a resolved Vulkan identity from %s and preserves a pending selection', async backend => {
  const nvidia = 'GPU-00000000-0000-0000-0000-000000000001';
  const vulkan = 'vulkan:00000000-0000-0000-0000-000000000001';
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options });
    }
    if (url === '/engine/options') return Response.json({ options: { backend, gpu: nvidia }, platform: 'windows' });
    if (url === '/v1/system/gpus?backend=cuda') return Response.json({ cards: [{ index: 0, uuid: nvidia, name: 'NVIDIA card', memory_gb: 16 }] });
    if (url === '/v1/system/gpus?backend=vulkan') return Response.json({ chosen_uuid: backend === 'vulkan' ? vulkan : null, cards: [
      { index: 0, uuid: vulkan, name: 'NVIDIA card', memory_gb: 16 },
      { index: 1, uuid: 'vulkan:1002:Radeon', name: 'Radeon', memory_gb: 8 },
    ] });
    return Response.json({});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    if (backend === 'cuda') {
      const preview = [...host.querySelectorAll('button')].find(button => button.textContent === 'computeBackend_vulkan')!;
      await act(async () => preview.click());
    }
    const picker = host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]')!;
    expect(picker.value).toContain('NVIDIA card');
    expect(host.textContent).not.toContain('gpuChoiceGone');
    act(() => picker.click());
    const radeon = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.includes('Radeon'))!;
    act(() => radeon.click());
    expect(picker.value).toContain('Radeon');
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ gpu: 'vulkan:1002:Radeon' }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['vulkan', 'cuda'])('preserves a saved NVIDIA card when switching from %s to Auto', async backend => {
  const nvidia = 'GPU-00000000-0000-0000-0000-000000000001';
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options: { ...options, gpu: nvidia } });
    }
    if (url === '/engine/options') return Response.json({ options: { backend, gpu: nvidia }, platform: 'windows' });
    return Response.json({ cards: [] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const auto = [...host.querySelectorAll('button')].find(button => button.textContent === 'computeBackend_auto')!;
    act(() => auto.click());
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'auto', gpu: nvidia }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  { description: 'clears the card on request', action: 'clear', backend: 'vulkan', keepsCard: false },
  { description: 'keeps the card when switching music to CPU', action: 'cpu', backend: 'cpu', keepsCard: true },
  { description: 'clears the Vulkan card when switching music to Auto', action: 'auto', backend: 'auto', keepsCard: false },
])('$description with failed Vulkan discovery', async ({ action, backend, keepsCard }) => {
  const gpu = 'vulkan:1002:Radeon';
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options });
    }
    if (url === '/engine/options') return Response.json({ options: { backend: 'vulkan', gpu }, platform: 'windows' });
    if (url === '/v1/system/gpus?backend=vulkan') return new Response(null, { status: 503 });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    expect(host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]')?.value).toContain(gpu);
    const actionLabel = action === 'clear' ? 'clear' : `computeBackend_${action}`;
    const clear = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === actionLabel)!;
    act(() => clear.click());
    if (keepsCard) {
      expect(host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]')?.value).toContain(gpu);
    }
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend, gpu: keepsCard ? gpu : null }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows the running GPU, asks to reselect an ambiguous GPU, and saves the new card for the next start', async () => {
  const first = 'GPU-00000000-0000-0000-0000-000000000001';
  const second = 'GPU-00000000-0000-0000-0000-000000000002';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let gpu: string | null = null;
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      gpu = JSON.parse(String(init.body)).gpu;
      return Response.json({ options: { backend: 'cuda', gpu } });
    }
    if (url === '/engine/options') return Response.json({
      options: { backend: 'cuda', gpu },
      platform: 'windows',
      gpu_reselect: gpu === null,
      running_gpu_name: 'First NVIDIA card',
    });
    if (url === '/v1/system/gpus?backend=cuda') return Response.json({
      cards: [
        { index: 0, uuid: first, name: 'First NVIDIA card', memory_gb: 16 },
        { index: 1, uuid: second, name: 'Second NVIDIA card', memory_gb: 8 },
      ],
      chosen_uuid: gpu,
    });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetch);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    expect(host.textContent).toContain('Choose your graphics card again');
    act(() => host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]')!.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.includes('Second NVIDIA card'))!;
    act(() => option.click());
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(gpu).toBe(second);
    expect(host.textContent).toContain('Running on: First NVIDIA card');
    expect(host.textContent).toContain('The new card applies from the next start');
    expect(host.textContent).not.toContain('Choose your graphics card again');
    expect(fetch.mock.calls.some(([url]) => url === '/engine/restart')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['macos', ['auto', 'cpu'], 'computeBackendHint_macAuto'],
  ['windows', ['auto', 'cuda', 'hip', 'vulkan', 'cpu'], 'computeBackendHint_auto'],
])('uses the %s service platform for choices and Auto help', async (platform, expected, hint) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/engine/options') return Response.json({ options: { backend: 'auto' }, platform });
    if (url === '/engine/hip') return Response.json({ platform_supported: platform === 'windows', installed: true });
    return Response.json({ cards: [] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const choices = [...host.querySelectorAll('[role="radiogroup"][aria-label="computeBackendLabel"] [role="radio"]')];
    expect(choices.map(button => button.textContent)).toEqual(expected.map(backend => `computeBackend_${backend}`));
    expect(host.textContent).toContain(hint);
    expect(host.textContent).not.toContain(platform === 'macos' ? 'computeBackendHint_auto' : 'computeBackendHint_macAuto');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('initializes the engine file after a failed load unless the user toggled it (%s)', async toggled => {
  let optionsAvailable = false;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/engine/options') {
      if (!optionsAvailable) return new Response(null, { status: 503 });
      return Response.json({ options: { backend: 'auto', engine_bin: 'custom-engine.exe' } });
    }
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const summary = [...host.querySelectorAll('summary')].find(node => node.textContent?.startsWith('engineBinLabel'))!;
    const details = summary.closest('details')!;
    expect(details.closest('[hidden]')).toBeNull();
    expect(details.open).toBe(false);
    if (toggled) {
      act(() => summary.click());
      expect(details.open).toBe(true);
      act(() => summary.click());
      expect(details.open).toBe(false);
    }

    optionsAvailable = true;
    const restart = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'restartEngine')!;
    await act(async () => restart.click());
    expect(summary.textContent).toContain('custom-engine.exe');
    expect(details.open).toBe(!toggled);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('opens a configured engine file initially and keeps the user’s collapse across option reloads', async () => {
  let engineBin: string | null = 'custom-engine.exe';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/engine/options') return Response.json({ options: { backend: 'auto', engine_bin: engineBin } });
    return Response.json({});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const summary = [...host.querySelectorAll('summary')].find(node => node.textContent?.startsWith('engineBinLabel'))!;
    const details = summary.closest('details')!;
    expect(details.open).toBe(true);
    act(() => summary.click());
    expect(details.open).toBe(false);

    const restart = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'restartEngine')!;
    engineBin = null;
    await act(async () => restart.click());
    expect(summary.textContent).toBe('engineBinLabel');
    expect(details.open).toBe(false);

    engineBin = 'other-engine.exe';
    await act(async () => restart.click());
    expect(summary.textContent).toContain(engineBin);
    expect(details.open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('lists the HIP cards by their PCI slot and saves the chosen one', async () => {
  const xtx = 'vulkan:00000000-0300-0000-0000-000000000000';
  const put = vi.fn();
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options });
    }
    if (url === '/engine/options') return Response.json({ options: { backend: 'hip' }, platform: 'windows' });
    if (url === '/engine/hip') return Response.json({ platform_supported: true, installed: true, gfx: 'gfx1100' });
    if (url === '/v1/system/gpus?backend=hip') return Response.json({ cards: [
      { index: 0, uuid: xtx, name: 'AMD Radeon RX 7900 XTX', memory_gb: 24, pci: '03:00.0' },
      { index: 1, uuid: 'vulkan:00000000-0400-0000-0000-000000000000', name: 'AMD Radeon RX 7900 XTX', memory_gb: 24, pci: '04:00.0' },
    ] });
    return Response.json({});
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetch);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    expect(fetch).toHaveBeenCalledWith('/v1/system/gpus?backend=hip', { headers: {} });
    act(() => host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]')!.click());
    const list = document.querySelector('[role="listbox"][aria-label="gpuChoice"]')!;
    expect(list.textContent).toContain('The largest AMD card with a HIP package');
    expect(list.textContent).toContain('PCI 04:00.0');
    const card = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.includes('PCI 03:00.0'))!;
    expect(card.textContent).not.toMatch(/^0:/);
    await act(async () => card.click());
    expect(put).not.toHaveBeenCalled();
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'hip', gpu: xtx }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['empty', 'legacy', 'failed', 'missing', 'selected'])('handles %s HIP inventory without changing the saved option automatically', async scenario => {
  const uuid = 'vulkan:00000000-0300-0000-0000-000000000000';
  const gpu = scenario === 'empty' || scenario === 'legacy' ? null : uuid;
  const card = { index: 0, uuid, name: 'Radeon', memory_gb: 16 };
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options });
    }
    if (url === '/engine/options') return Response.json({ options: { backend: 'hip', gpu }, platform: 'windows' });
    if (url === '/v1/system/gpus?backend=hip') {
      if (scenario === 'failed') return new Response(null, { status: 503 });
      if (scenario === 'empty') return Response.json({ cards: null });
      if (scenario === 'selected') return Response.json({ cards: [{ ...card, pci: '03:00.0' }], chosen_uuid: uuid });
      return Response.json({
        cards: [card, { ...card, uuid: 'GPU-other', pci: '05:00.0' }, { ...card, uuid: 'vulkan:invalid', pci: '06:00.0' }],
        chosen_uuid: 'GPU-other',
        chosen_missing: 'AMD card disconnected',
      });
    }
    return Response.json({});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const picker = host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]');
    expect(put).not.toHaveBeenCalled();
    if (!gpu) {
      expect(picker).toBeNull();
      return;
    }
    if (scenario === 'selected') {
      expect(picker?.value).toContain('PCI 03:00.0');
      expect(host.textContent).not.toContain('gpuChoiceGone');
      act(() => picker!.click());
      const auto = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.textContent?.includes('largest AMD'))!;
      act(() => auto.click());
    } else {
      expect(picker?.value).toContain(uuid);
      expect(host.textContent).toContain(scenario === 'missing' ? 'AMD card disconnected' : 'gpuChoiceGone');
      act(() => [...host.querySelectorAll('button')].find(button => button.textContent === 'clear')!.click());
    }
    expect(put).not.toHaveBeenCalled();
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'hip', gpu: null }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('drops a late HIP response and clears the AMD identity when switching to CUDA', async () => {
  let replyHip!: (response: Response) => void;
  const hip = new Promise<Response>(resolve => { replyHip = resolve; });
  const gpu = 'vulkan:00000000-0300-0000-0000-000000000000';
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const options = JSON.parse(String(init.body));
      put(options);
      return Response.json({ options });
    }
    if (url === '/engine/options') return Response.json({ options: { backend: 'hip', gpu }, platform: 'windows' });
    if (url === '/v1/system/gpus?backend=hip') return (await hip).clone();
    if (url === '/v1/system/gpus?backend=cuda') return Response.json({ cards: [{ index: 0, uuid: 'GPU-cuda', name: 'CUDA card', memory_gb: 16 }] });
    return Response.json({});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const cuda = [...host.querySelectorAll('button')].find(button => button.textContent === 'computeBackend_cuda')!;
    await act(async () => cuda.click());
    await act(async () => replyHip(Response.json({ cards: [{ index: 0, uuid: gpu, name: 'Radeon', memory_gb: 8, pci: '03:00.0' }] })));
    act(() => host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]')!.click());
    const list = document.querySelector('[role="listbox"][aria-label="gpuChoice"]');
    expect(list?.textContent).toContain('0: CUDA card');
    expect(list?.textContent).not.toContain('Radeon');
    expect(put).not.toHaveBeenCalled();
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save')!;
    await act(async () => save.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'cuda', gpu: null }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
