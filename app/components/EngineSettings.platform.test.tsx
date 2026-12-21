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

it.each([
  { backend: 'hip', installed: true, reloadFails: false },
  { backend: 'hip', installed: false, reloadFails: false },
  { backend: 'vulkan', installed: true, reloadFails: false },
  { backend: 'vulkan', installed: false, reloadFails: false },
  { backend: 'vulkan', installed: false, reloadFails: true },
])('saves the HIP target before launch edits from $backend (installed: $installed, reload failure: $reloadFails)', async ({ backend, installed, reloadFails }) => {
  const first = 'vulkan:00000000-0300-0000-0000-000000000000';
  const second = 'vulkan:00000000-0400-0000-0000-000000000000';
  let options = { backend, gpu: backend === 'vulkan' ? second : first, clamp_fp16: false };
  const put = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options') {
      if (init?.method === 'PUT') {
        options = JSON.parse(String(init.body));
        put(options);
        return Response.json({ options, engine_restarted: false });
      }
      const previous = options.backend !== 'hip' || options.gpu !== second;
      if (!previous && reloadFails) return new Response(null, { status: 503 });
      return Response.json({
        options, platform: 'windows', gpu_reselect: previous,
        in_effect: { max_seq: previous ? 8192 : 16384, max_seq_reason: previous ? 'fitted' : 'full', flash_attention: true },
        kv_cache_now: { reason: 'set', q8: !previous },
      });
    }
    if (url === '/engine/hip') return Response.json({
      platform_supported: true, supported: true, installed: options.backend === 'hip' && options.gpu === second ? !installed : installed,
    });
    if (url === '/v1/system/gpus?backend=hip' || url === '/v1/system/gpus?backend=vulkan') return Response.json({ cards: [
      { index: 0, uuid: first, name: 'Radeon A', memory_gb: 24, pci: '03:00.0' },
      { index: 1, uuid: second, name: 'Radeon B', memory_gb: 16, pci: '04:00.0' },
    ] });
    if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
    return Response.json({ cards: [] });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
  try {
    await act(async () => root.render(<EngineSettings />));
    expect(host.textContent).toContain('Choose your graphics card again');
    expect(host.textContent).toContain('kvCacheNowF16Set');
    expect(button('fittedReset')).toBeDefined();
    if (backend === 'vulkan') await act(async () => button('computeBackend_hip')!.click());
    act(() => host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]')!.click());
    const card = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes('PCI 04:00.0'))!;
    await act(async () => card.click());
    const flag = host.querySelector<HTMLInputElement>('label input[type="checkbox"]')!;
    act(() => flag.click());
    expect(button('saveAndRestartEngine')).toBeUndefined();
    expect(button('restartEngine')?.disabled).toBe(true);
    await act(async () => button('Save · gpuChoice')!.click());
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'hip', gpu: second, clamp_fp16: false }));
    expect(host.textContent).not.toContain('Choose your graphics card again');
    expect(host.textContent).not.toContain('kvCacheNowF16Set');
    expect(button('fittedReset')).toBeUndefined();
    if (reloadFails) {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.textContent).not.toContain('kvCacheNowQ8Set');
    } else {
      expect(host.textContent).toContain('kvCacheNowQ8Set');
    }
    expect(flag.checked).toBe(true);
    expect(button('restartEngine')?.disabled).toBe(installed);
    const saveFlags = button(installed ? 'Save' : 'saveAndRestartEngine')!;
    expect(saveFlags.disabled).toBe(false);
    await act(async () => saveFlags.click());
    expect(put).toHaveBeenLastCalledWith(expect.objectContaining({ gpu: second, clamp_fp16: true }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('warns about restart when switching to installed HIP and editing a launch flag', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/engine/options') return Response.json({ options: { backend: 'auto' }, platform: 'windows' });
    if (url === '/engine/hip') return Response.json({ platform_supported: true, installed: true });
    if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
    return Response.json({ cards: [] });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
    await act(async () => button('computeBackend_hip').click());
    expect(button('Save').disabled).toBe(false);
    act(() => host.querySelector<HTMLInputElement>('label input[type="checkbox"]')!.click());
    expect(button('saveAndRestartEngine').disabled).toBe(false);
    expect(button('restartEngine').disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['late status', 'late error', 'queued status', 'queued error', 'conflict', 'cancel'])('targets the saved HIP card before installation: %s', async scenario => {
  const first = 'vulkan:00000000-0300-0000-0000-000000000000';
  const second = 'vulkan:00000000-0400-0000-0000-000000000000';
  let options = { backend: 'auto', gpu: null as string | null };
  const put = vi.fn();
  const actions = vi.fn();
  let finishOld!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { finishOld = resolve; });
  const queued = scenario.startsWith('queued');
  let savedTarget!: () => void;
  const reloading = new Promise<void>(resolve => { savedTarget = resolve; });
  let finishFresh!: (response: Response) => void;
  const fresh = new Promise<Response>(resolve => { finishFresh = resolve; });
  let holdPoll = false;
  const initial = {
    platform_supported: true, supported: true, installed: false, gfx: 'gfx1100',
    installing: scenario === 'cancel', download: { done: false, error: scenario === 'cancel' ? undefined : 'download failed' },
  };
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/engine/options' && init?.method === 'PUT') {
      const draft = JSON.parse(String(init.body));
      put(draft);
      if (scenario === 'conflict') return Response.json({ error: 'HIP package required' }, { status: 409 });
      options = draft;
      return Response.json({ options, engine_restarted: false });
    }
    if (url === '/engine/options') {
      if (options.gpu === second) savedTarget();
      return Response.json({ options, platform: 'windows' });
    }
    if (url === '/engine/hip') {
      if (init?.method) {
        actions(init.method, options.gpu);
        return Response.json({});
      }
      if (options.gpu === second) return queued ? (await fresh).clone() : Response.json({ ...initial, gfx: 'gfx1201', download: undefined });
      if (holdPoll) return old;
      return Response.json(initial);
    }
    if (url === '/v1/system/gpus?backend=hip') return Response.json({ cards: [
      { index: 0, uuid: first, name: 'Radeon A', memory_gb: 24, pci: '03:00.0' },
      { index: 1, uuid: second, name: 'Radeon B', memory_gb: 16, pci: '04:00.0' },
    ] });
    if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
    return Response.json({ cards: [] });
  });
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetch);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
  const installs = () => [...host.querySelectorAll('button')].filter(item => item.textContent?.includes('hipInstall') && !item.disabled);
  try {
    await act(async () => root.render(<EngineSettings />));
    if (scenario !== 'cancel') expect(installs().length).toBeGreaterThan(0);
    await act(async () => button('computeBackend_hip').click());
    expect(installs()).toHaveLength(0);
    act(() => host.querySelector<HTMLInputElement>('[aria-label="gpuChoice"]')!.click());
    const card = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes('PCI 04:00.0'))!;
    await act(async () => card.click());
    expect(put).not.toHaveBeenCalled();
    expect(installs()).toHaveLength(0);
    expect(button('restartEngine').disabled).toBe(true);
    if (scenario === 'cancel') {
      await act(async () => button('hipCancel').click());
      expect(actions.mock.calls).toEqual([['DELETE', null]]);
      return;
    }
    holdPoll = true;
    const calls = fetch.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(3500));
    expect(fetch.mock.calls.slice(calls)).toContainEqual(['/engine/hip']);
    await act(async () => {
      button('Save').click();
      if (queued) {
        // Settle the old GET after PUT succeeds but before act flushes effect cleanup.
        await reloading;
        finishOld(scenario === 'queued error' ? new Response(null, { status: 503 }) : Response.json({ ...initial, installed: true, download: undefined }));
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ backend: 'hip', gpu: second }));
    expect(actions).not.toHaveBeenCalled();
    expect(fetch.mock.calls.some(([url]) => url === '/engine/restart')).toBe(false);
    if (scenario === 'conflict') {
      const details = [...host.querySelectorAll<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')];
      act(() => details.forEach(item => item.click()));
      expect(host.textContent).toContain('HIP package required');
      expect(host.textContent).not.toContain('The new card applies');
      expect(installs()).toHaveLength(0);
      return;
    }
    expect(host.textContent).toContain('The new card applies');
    if (queued) {
      expect(button('restartEngine').disabled).toBe(true);
      expect(host.textContent).not.toContain('gfx1100');
      expect(host.querySelector('[role="alert"]')).toBeNull();
      await act(async () => finishFresh(Response.json({ ...initial, gfx: 'gfx1201', download: undefined })));
    }
    expect(host.textContent).toContain('gfx1201');
    expect(button('restartEngine').disabled).toBe(true);
    if (!queued) await act(async () => finishOld(scenario === 'late error' ? new Response(null, { status: 503 }) : Response.json(initial)));
    expect(host.textContent).not.toContain('gfx1100');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('gfx1201');
    await act(async () => button('hipInstall').click());
    expect(actions.mock.calls).toEqual([['POST', second]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('keeps PCI and memory first for identical long HIP names in the list and selected field', async () => {
  const name = 'AMD Radeon RX 7900 XTX Phantom Gaming 24GB OC Limited Edition';
  const first = 'vulkan:00000000-0300-0000-0000-000000000000';
  const second = 'vulkan:00000000-0400-0000-0000-000000000000';
  let gpu = first;
  settingsLanguage = 'ru';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/engine/options') {
      if (init?.method === 'PUT') gpu = JSON.parse(String(init.body)).gpu;
      return Response.json({ options: { backend: 'hip', gpu }, platform: 'windows' });
    }
    if (url === '/engine/hip') return Response.json({ platform_supported: true, installed: true });
    if (url === '/v1/training/pack/runtime') return Response.json({ min_vram_gb: 8 });
    if (url === '/v1/system/gpus?backend=hip') return Response.json({ cards: [
      { index: 0, uuid: first, name, memory_gb: 24, pci: '03:00.0' },
      { index: 1, uuid: second, name, memory_gb: 24, pci: '04:00.0' },
      { index: 2, uuid: 'vulkan:00000000-0500-0000-0000-000000000000', name: 'Missing PCI', memory_gb: 24 },
    ] });
    return Response.json({ cards: [] });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<EngineSettings />));
    const picker = host.querySelector<HTMLInputElement>('[role="combobox"][aria-label="gpuChoice"]')!;
    expect(picker.value).toMatch(/^PCI 03:00\.0 · 24\s*ГБ$/);
    expect(host.textContent).toContain(name);
    act(() => picker.click());
    const list = document.querySelector('[role="listbox"][aria-label="gpuChoice"]')!;
    const options = list.querySelectorAll<HTMLElement>('[role="option"]');
    expect(options).toHaveLength(3);
    expect(list.textContent).not.toContain('undefined');
    expect(options[1].textContent).toMatch(/^PCI 03:00\.0 · 24\s*ГБ/);
    expect(options[2].textContent).toMatch(/^PCI 04:00\.0 · 24\s*ГБ/);
    expect(options[1].textContent).toContain(name);
    expect(options[2].textContent).toContain(name);
    act(() => options[2].click());
    expect(picker.value).toMatch(/^PCI 04:00\.0 · 24\s*ГБ$/);
    expect(host.textContent).toContain(name);
    const save = [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Сохранить')!;
    await act(async () => save.click());
    expect(gpu).toBe(second);
    act(() => picker.click());
    act(() => document.querySelector<HTMLElement>('[role="listbox"][aria-label="gpuChoice"] [role="option"]')!.click());
    expect(host.textContent).not.toContain(name);
  } finally {
    settingsLanguage = 'en';
    await act(async () => root.unmount());
    host.remove();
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
