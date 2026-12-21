import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { queryClient } from '../services/studioQueries';
import { formatGigabytes } from '../services/fileSize';
import { AudioCppModelInstall, emptyHeartMuLaDraft, HeartMuLaControls } from './HeartMuLaControls';
import { CatalogueModelRow } from './ModelRows';
import { engineCardText } from '../i18n/engineCards';
import { stableAudioPromptRequired } from './StableAudioControls';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.hoisted(() => vi.stubGlobal('location', { protocol: 'https:', hostname: 'tauri.localhost' }));

afterEach(() => queryClient.clear());

const profileId = 'hotstep-ace-step-1.5';
const filterTarget = {
  catalogue: '/v1/music/native/hotstep/profiles',
  installPath: `/v1/music/native/hotstep/${profileId}/install`,
  label: 'Hissyfilter',
  hissyfilter: true,
} as const;
const baseProfile = { id: profileId, ready: true, hissyfilter: { ready: false, missing_bytes: 1_000_000_000 } };

const extraTargets = [
  { extra: 'hoppou_v3', catalogue: '/v1/music/audio-cpp/models', installPath: '/v1/music/recipes/audio.cpp/install' },
  { extra: 'tokenizer', catalogue: '/v1/music/recipes/acemusic-cpp/profiles', installPath: '/v1/music/recipes/acemusic-cpp/install' },
] as const;

it.each(extraTargets)('tracks, cancels and verifies only $extra for the selected profile', async target => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const model = 'ace-flash';
  const installed = vi.fn();
  const mutations: unknown[] = [];
  let installing = false;
  let ready = false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname, search } = new URL(url);
    if (init?.method) {
      mutations.push([init.method, pathname + search, JSON.parse(init.body as string)]);
      if (init.method === 'DELETE') {
        installing = false;
        return Response.json({ cancelled: true });
      }
      return Response.json({ installing: true }, { status: 202 });
    }
    expect(pathname + search).toBe(target.catalogue);
    return Response.json({ [target.extra === 'tokenizer' ? 'profiles' : 'models']: [{
      id: model, ready: !installing, installing, install_path: '/base/install',
      flash_extra: { id: target.extra, ready, missing_bytes: ready ? 0 : 100 },
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  let root = createRoot(host);
  const installer = <AudioCppModelInstall secondary target={{ ...target, label: target.extra }} model={model}
    bytes={100} language="en" onInstalled={installed} />;
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const click = async () => {
    await act(async () => host.querySelector('button')!.click());
    await advance(5);
  };
  try {
    await act(async () => root.render(installer));
    await advance(5);
    await click();
    expect(host.textContent).toContain('Installing ' + target.extra);
    installing = true;
    await advance(1_005);
    expect(host.textContent).toContain('40%');
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(installer));
    await advance(5);
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    await click();
    await click();
    const start = ['POST', target.installPath + '?extra=' + target.extra, { model }];
    expect(mutations).toEqual([start, ['DELETE', target.installPath + '?extra=' + target.extra, { model }], start]);
    expect(installed).not.toHaveBeenCalled();
    ready = true;
    await advance(1_005);
    expect(installed).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(extraTargets)('shows $extra progress and completion in Models without a base cancel action', async target => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('ul');
  const root = createRoot(host);
  const onChanged = vi.fn();
  const setPendingInstalls = vi.fn();
  let finishDelete!: (response: Response) => void;
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ cancelled: true }))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finishDelete = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const installPath = target.extra === 'hoppou_v3' ? '/v1/music/audio-cpp/models/install' : target.installPath;
  const renderRow = (ready: boolean, installing: boolean, id: typeof extraTargets[number]['extra'] = target.extra, done = false) => act(() => root.render(
    <CatalogueModelRow offline={false} onChanged={onChanged} variant={{
      engine: target.extra === 'tokenizer' ? 'acemusic-cpp' : 'audio.cpp',
      engineName: 'Flash', title: 'Flash', quant: 'BF16', unsupported: false, inUse: false,
      catalogue: target.catalogue, installPath, setPendingInstalls,
      model: {
        id: 'ace-flash', ready, installing,
        flash_extra: { id, ready: !installing, installing, missing_bytes: installing ? 60 : 0 },
        download: installing ? { done, downloaded_bytes: 40, total_bytes: 100 } : null,
      },
    }} />,
  ));
  try {
    renderRow(false, true, target.extra === 'tokenizer' ? 'hoppou_v3' : 'tokenizer');
    expect(host.querySelector('button')).toBeNull();
    renderRow(false, true, target.extra, true);
    expect(host.querySelector('button')).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    for (const ready of [false, true]) {
      renderRow(ready, true);
      expect(host.textContent).toContain('40%');
      const button = host.querySelector('button')!;
      expect(button.textContent).toBe('cancelDownload');
      await act(async () => button.click());
      expect(fetcher).toHaveBeenCalledTimes(ready ? 2 : 1);
      const [url, init] = fetcher.mock.calls[ready ? 1 : 0];
      const { pathname, search } = new URL(url);
      expect(pathname + search).toBe(target.installPath + '?extra=' + target.extra);
      expect(init.method).toBe('DELETE');
      expect(JSON.parse(init.body)).toEqual({ model: 'ace-flash' });
      expect(onChanged).not.toHaveBeenCalled();
    }
    expect(host.querySelector('button')!.disabled).toBe(true);
    act(() => host.querySelector('button')!.click());
    expect(invalidate).toHaveBeenCalledOnce();
    renderRow(true, false);
    await act(async () => finishDelete(Response.json({ cancelled: false })));
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: ['catalogue', target.catalogue], exact: true });
    expect(host.textContent).toContain(engineCardText.en.downloaded);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(onChanged).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    invalidate.mockRestore();
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(extraTargets)('only gives the confirmed owner of $extra progress a cancel action', async target => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const model = 'ace-flash';
  const addon = { id: target.extra, ready: false, missing_bytes: 100 };
  let status: unknown = { ...addon, installing: 'false' };
  vi.stubGlobal('fetch', async () => Response.json({ models: [
    { id: model, ready: false, installing: true, flash_extra: status },
  ] }));
  const actions = () => [...host.querySelectorAll('button')].map(button => button.parentElement?.textContent);
  const refresh = async () => {
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['catalogue', target.catalogue] }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  };
  try {
    await act(async () => root.render(<>
      <AudioCppModelInstall model={model} target={{ ...target, label: target.extra }} bytes={100} language="en" onInstalled={vi.fn()} />
      <AudioCppModelInstall model={model} target={{ catalogue: target.catalogue, installPath: target.installPath, label: 'Base' }}
        bytes={100} language="en" onInstalled={vi.fn()} />
    </>));
    await refresh();
    expect(actions()).toEqual([]);
    status = { ...addon, id: 'unknown', installing: true };
    await refresh();
    expect(actions()).toEqual([]);
    status = { ...addon, installing: true };
    await refresh();
    expect(actions()).toEqual([expect.stringContaining('Installing ' + target.extra)]);
    status = { ...addon, installing: false };
    await refresh();
    expect(actions()).toEqual([expect.stringContaining('Installing Base')]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(extraTargets)('keeps $extra cancelled when POST resolves after DELETE and shows remaining bytes', async target => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const model = 'ace-flash';
  const installed = vi.fn();
  const mutations: string[] = [];
  let finishPost!: (response: Response) => void;
  const delayedPost = new Promise<Response>(resolve => { finishPost = resolve; });
  let installing = false;
  let missing = 4_000_000_000;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      mutations.push(init.method);
      installing = true;
      return mutations.length === 1 ? delayedPost : Response.json({ installing: true });
    }
    if (init?.method === 'DELETE') {
      mutations.push(init.method);
      installing = false;
      missing = 1_000_000_000;
      return Response.json({ cancelled: true });
    }
    return Response.json({ models: [{
      id: model, ready: !installing, installing, download: null,
      flash_extra: { id: target.extra, ready: false, missing_bytes: missing },
    }] });
  });
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const button = () => host.querySelector('button')!;
  const checkSize = () => {
    expect(button().textContent).toContain(formatGigabytes(missing, 'en'));
    expect(button().getAttribute('aria-label')).toBe(button().textContent);
  };
  try {
    await act(async () => root.render(<AudioCppModelInstall secondary model={model}
      target={{ ...target, label: target.extra }} bytes={9_000_000_000} language="en" onInstalled={installed} />));
    await advance(5);
    checkSize();
    await act(async () => button().click());
    await advance(1_005);
    expect(button().textContent).toBe('cancelDownload');
    await act(async () => button().click());
    await act(async () => finishPost(Response.json({ installing: true })));
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['catalogue', target.catalogue] }); });
    await advance(1_005);
    checkSize();
    missing = 0;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['catalogue', target.catalogue] }); });
    await advance(5);
    expect(button().textContent).toBe('Install ' + target.extra);
    expect(button().getAttribute('aria-label')).toBe(button().textContent);
    await act(async () => button().click());
    await advance(5);
    expect(mutations).toEqual(['POST', 'DELETE', 'POST']);
    expect(button().textContent).toBe('cancelDownload');
    expect(installed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(extraTargets.flatMap(target => [false, true].map(managed => ({ target, managed }))))(
  'blocks cached actions until a successful refresh for $target.extra (window: $managed)', async ({ target, managed }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const installed = vi.fn();
  const queryKey = ['catalogue', target.catalogue];
  const models = ['idle', 'active'].map(id => ({
    id, ready: id === 'idle', installing: id === 'active',
    flash_extra: { id: target.extra, ready: false, missing_bytes: 0 },
  }));
  queryClient.setQueryData(queryKey, { models });
  let finish!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  const malformed = models.map(model => ({ ...model, ready: true, installing: 'false' }));
  const fetcher = vi.fn().mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(Response.json({ models: malformed }))
    .mockResolvedValueOnce(Response.json({ models: [...models].reverse() }));
  vi.stubGlobal('fetch', fetcher);
  const actions = () => [...host.querySelectorAll('button')].map(button => button.textContent)
    .filter(label => label === 'cancelDownload' || label === 'Install ' + target.extra);
  try {
    await act(async () => root.render(<>{models.map(model =>
      <AudioCppModelInstall key={model.id} model={model.id} target={{ ...target, label: target.extra }}
        windowRow={managed ? { downloadedLabel: 'Ready', setPendingInstalls: vi.fn(), model } : undefined}
        language="en" bytes={0} onInstalled={installed} />)}</>));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual([]);
    await act(async () => { finish(Response.json({ error: 'Catalogue unavailable' }, { status: 503 })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(actions()).toEqual([]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(actions()).toEqual([]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(actions()).toEqual(['Install ' + target.extra, 'cancelDownload']);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(installed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(extraTargets)('rejects incompatible routes and invalid catalogue rows for $extra', async target => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const root = createRoot(host);
  const installed = vi.fn();
  const other = extraTargets[target.extra === 'tokenizer' ? 0 : 1];
  const model = 'ace-flash';
  const addon = { id: target.extra, ready: false, missing_bytes: 100 };
  const profile = { id: model, ready: true, flash_extra: addon };
  try {
    for (const overrides of [{ catalogue: other.catalogue }, { installPath: other.installPath },
      { extra: other.extra }, { hissyfilter: true as const }, { installPath: target.installPath + '?extra=other' }]) {
      act(() => root.render(<AudioCppModelInstall model={model} target={{ ...target, ...overrides, label: target.extra }}
        language="en" bytes={100} onInstalled={installed} />));
      expect(host.textContent).toBe('');
    }
    for (const row of [{ id: model, ready: true }, { ...profile, id: 'other' }, { ...profile, flash_extra: null },
      { ...profile, installing: 'false' },
      { ...profile, flash_extra: { ...addon, id: other.extra } },
      { ...profile, flash_extra: { ...addon, missing_bytes: -1 } },
      { ...profile, flash_extra: { ...addon, ready: 'true' } },
      { ...profile, ready: false, flash_extra: { ...addon, ready: true, missing_bytes: 0 } }]) {
      act(() => root.render(<AudioCppModelInstall model={model} target={{ ...target, label: target.extra }}
        language="en" bytes={100} onInstalled={installed}
        windowRow={{ downloadedLabel: 'Ready', setPendingInstalls: vi.fn(), model: row as typeof profile }} />));
      expect(host.textContent).toBe('');
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(installed).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('waits for Hissyfilter independently of the base, restores progress and cancels only that profile', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installed = vi.fn();
  const mutations: unknown[] = [];
  let installing = false;
  let ready = false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname, search } = new URL(url);
    if (init?.method) {
      mutations.push([init.method, pathname + search, JSON.parse(init.body as string)]);
      if (init.method === 'DELETE') {
        installing = false;
        return Response.json({ cancelled: true });
      }
      return Response.json({ installing: true }, { status: 202 });
    }
    expect(pathname + search).toBe(filterTarget.catalogue);
    return Response.json({ profiles: [{
      ...baseProfile, ready: !installing, installing,
      hissyfilter: ready ? { ready, missing_bytes: 0 } : baseProfile.hissyfilter,
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  let root = createRoot(host);
  const installer = <AudioCppModelInstall secondary target={filterTarget} model={profileId}
    bytes={baseProfile.hissyfilter.missing_bytes} language="en" onInstalled={installed} />;
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const click = async () => {
    await act(async () => host.querySelector('button')!.click());
    await advance(5);
  };
  try {
    await act(async () => root.render(installer));
    await advance(5);
    expect(host.textContent).toMatch(/Download.*Hissyfilter.*GB/);
    await click();
    expect(host.textContent).toContain('Installing Hissyfilter');
    installing = true;
    await advance(1_005);
    expect(host.textContent).toContain('40%');
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(installer));
    await advance(5);
    expect(host.textContent).toContain('40%');
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    await click();
    expect(host.textContent).toContain('Download');
    await click();
    const start = ['POST', filterTarget.installPath + '?hissyfilter=true', { model: profileId }];
    expect(mutations).toEqual([start, ['DELETE', '/v1/music/native/hotstep/install', { model: profileId }], start]);
    expect(installed).not.toHaveBeenCalled();
    ready = true;
    await advance(1_005);
    expect(installed).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reports an identical Hissyfilter failure after the retry refresh and permits another retry', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installed = vi.fn();
  let starts = 0;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      starts++;
      return Response.json({ installing: true }, { status: 202 });
    }
    return Response.json({ profiles: [{
      ...baseProfile, installing: false,
      download: { done: true, downloaded_bytes: 0, total_bytes: 100, error: 'Download failed' },
    }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const retry = async () => {
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Install Hissyfilter')!.click());
    await advance(5);
  };
  try {
    await act(async () => root.render(<AudioCppModelInstall secondary model={profileId} target={filterTarget}
      bytes={0} language="en" onInstalled={installed} />));
    await advance(5);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    await retry();
    expect(host.textContent).toContain('Installing Hissyfilter');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await advance(1_005);
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain('cancelDownload');
    await retry();
    expect(starts).toBe(2);
    expect(installed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([
  { profile: { id: profileId, ready: true } },
  { profile: { ...baseProfile, hissyfilter: null } },
  { profile: { ...baseProfile, hissyfilter: { ready: 'true', missing_bytes: 0 } } },
  { profile: { ...baseProfile, hissyfilter: { ready: false, missing_bytes: -1 } } },
  { profile: { ...baseProfile, ready: false, hissyfilter: { ready: true, missing_bytes: 0 } } },
  { profile: { ...baseProfile, id: 'other', installing: true } },
  { profile: baseProfile, catalogue: '/v1/music/audio-cpp/models' },
  { profile: baseProfile, installPath: '/v1/music/native/hotstep/other/install' },
])('does not offer Hissyfilter for incompatible target %#', async ({ profile, ...overrides }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installed = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(<AudioCppModelInstall model={profileId} target={{ ...filterTarget, ...overrides }}
      bytes={0} language="en" onInstalled={installed}
      windowRow={{ downloadedLabel: 'Ready', setPendingInstalls: vi.fn(), model: profile as typeof baseProfile }} />));
    expect(host.textContent).toBe('');
    expect(installed).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('ends pending when a fresh catalogue loses filter support and leaves the base ready', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installed = vi.fn();
  const baseInstalled = vi.fn();
  let supported = true;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      supported = false;
      return Response.json({ installing: true }, { status: 202 });
    }
    return Response.json({ profiles: [supported ? baseProfile : { id: profileId, ready: true }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<>
      <AudioCppModelInstall model={profileId} target={filterTarget} bytes={0} language="en" onInstalled={installed} />
      <AudioCppModelInstall model={profileId} bytes={0} language="en" onInstalled={baseInstalled} />
    </>));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(baseInstalled).toHaveBeenCalledTimes(1);
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toBe('');
    supported = true;
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['catalogue', filterTarget.catalogue] }); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toBe('Install Hissyfilter');
    expect(installed).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shows Slovenian model settings and keeps the model name in both install states', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const installer = (installing: boolean) => <AudioCppModelInstall model="stable_audio" bytes={0}
    language="sl" onInstalled={vi.fn()} windowRow={{ downloadedLabel: '', setPendingInstalls: vi.fn(),
      model: { id: 'stable_audio', ready: false, installing } }} />;
  try {
    act(() => root.render(<>
      <HeartMuLaControls values={emptyHeartMuLaDraft} onChange={vi.fn()} language="sl" />
      {installer(false)}
    </>));
    expect([...host.querySelectorAll('label')].map(label => label.textContent)).toEqual([
      'Temperatura', 'Top-k', 'Dolžina bloka kodeka (s)', 'Vodenje kodeka',
    ]);
    expect(stableAudioPromptRequired('sl')).toBe('Vnesite glasbeni poziv.');
    expect(host.querySelector('button')?.textContent).toBe('Namesti Stable Audio 3');
    act(() => root.render(installer(true)));
    expect(host.textContent).toContain('Nameščam Stable Audio 3 …');
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ['heartmula', '/v1/music/audio-cpp/models', '/v1/music/audio-cpp/models/install', '/v1/music/audio-cpp/models/install'],
  ['hotstep-ace-step-1.5', '/v1/music/native/hotstep/profiles', '/v1/music/native/hotstep/ace-step-1.5/install', '/v1/music/native/hotstep/install'],
])('cancels the active %s model and can start it again', async (model, catalogue, installPath, cancelPath) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let installing = false;
  let cancelled = false;
  const mutations: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (init?.method === 'POST' || init?.method === 'DELETE') {
      expect(JSON.parse(init.body as string)).toEqual({ model });
      mutations.push(`${init.method} ${path}`);
      installing = init.method === 'POST';
      cancelled = !installing;
      return Response.json(installing ? { installing } : { cancelled });
    }
    expect(path).toBe(catalogue);
    const rows = [{ id: model, ready: false, installing, download: {
      downloaded_bytes: 40, total_bytes: 100, done: !installing, error: cancelled ? 'cancelled' : undefined,
    } }];
    return Response.json({ [catalogue.endsWith('/profiles') ? 'profiles' : 'models']: rows });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const press = async (label: string) => {
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes(label))!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  };
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()}
      target={{ catalogue, installPath, label: model }} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await press('Install ');
    expect(host.textContent).toContain('40%');
    await press('cancelDownload');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('40%');
    await press('Install ');
    expect(host.textContent).toContain('40%');
    expect(mutations).toEqual([`POST ${installPath}`, `DELETE ${cancelPath}`, `POST ${installPath}`]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('installs a model identified by a compatible server catalogue route', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const installPath = '/v1/music/native/hotstep/new-model/install';
  const catalogue = '/v1/music/native/hotstep/profiles';
  const model = 'new-compatible-model';
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      expect(url).toMatch(/\/v1\/music\/native\/hotstep\/new-model\/install$/);
      expect(JSON.parse(init.body as string)).toEqual({ model });
      return Response.json({ installing: true });
    }
    expect(url).toMatch(/\/v1\/music\/native\/hotstep\/profiles$/);
    return Response.json({ profiles: [{ id: model, ready: false }] });
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()}
      target={{ catalogue, installPath, label: 'New compatible model' }} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelector('button')?.textContent).toBe('Install New compatible model');
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('uses the desktop service address and observes the same installation after remount', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let installing = false;
  let starts = 0;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:8791\/v1\/music\/audio-cpp\/models/);
    if (init?.method === 'POST') {
      starts++;
      installing = true;
      return Response.json({ started: true, installing: true });
    }
    return Response.json({models: [{id: 'heartmula', ready: false, installing,
      download: installing ? {downloaded_bytes: 40, total_bytes: 100, done: false} : null}]});
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const finished = vi.fn();
  let root = createRoot(host);
  try {
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={finished} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    await act(async () => host.querySelector('button')!.click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('40%');
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={finished} />));
    expect(host.textContent).not.toContain('Install HeartMuLa');
    expect(host.textContent).toContain('40%');
    expect(starts).toBe(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('shares a single catalogue read across idle rows without polling', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetcher = vi.fn(async (url: string) => {
    expect(url).toMatch(/\/v1\/music\/audio-cpp\/models$/);
    return Response.json({ models: [{ id: 'heartmula', ready: false }, { id: 'stable_audio', ready: false }] });
  });
  vi.stubGlobal('fetch', fetcher);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<>
      <AudioCppModelInstall model="heartmula" bytes={0} language="en" onInstalled={vi.fn()} />
      <AudioCppModelInstall model="stable_audio" bytes={0} language="en" onInstalled={vi.fn()} />
    </>));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reads HOT-Step progress a second after starting, before the install POST answers', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const model = 'hotstep-ace-step-1.5';
  let catalogueReads = 0;
  let finishInstall!: (response: Response) => void;
  const pendingInstall = new Promise<Response>(resolve => { finishInstall = resolve; });
  let installing = false;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      installing = true;
      return pendingInstall;
    }
    expect(url).toMatch(/\/v1\/music\/native\/hotstep\/profiles$/);
    catalogueReads++;
    return Response.json({ profiles: [{ id: model, ready: false, installing,
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await act(async () => root.render(<AudioCppModelInstall model={model} bytes={0} language="en" onInstalled={vi.fn()} />));
    await advance(5);
    expect(catalogueReads).toBe(1);
    await act(async () => host.querySelector('button')!.click());
    await advance(999);
    expect(catalogueReads).toBe(1);
    await advance(5);
    expect(catalogueReads).toBe(2);
    expect(host.textContent).toContain('40%');
    expect(host.textContent).toContain('cancelDownload');
    await act(async () => finishInstall(Response.json({ installing: true })));
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([true, false])('keeps an unconfirmed accepted install active (POST accepted: %s)', async accepted => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let status: 'idle' | 'unavailable' | 'installing' = 'idle';
  let reads = 0;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      if (!accepted) return Response.json({ error: 'Install rejected' }, { status: 409 });
      status = 'unavailable';
      return Response.json({ installing: true });
    }
    reads++;
    if (status === 'unavailable') return Response.json({ error: 'Catalogue unavailable' }, { status: 503 });
    const installing = status === 'installing';
    return Response.json({ models: [{ id: 'heartmula', ready: false, installing,
      download: installing ? { downloaded_bytes: 40, total_bytes: 100, done: false } : null,
    }] });
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  try {
    await act(async () => root.render(<AudioCppModelInstall model="heartmula" bytes={1_000_000_000} language="en" onInstalled={vi.fn()} />));
    await advance(5);
    expect(host.querySelector('button')?.textContent).toContain('Download');
    await act(async () => host.querySelector('button')!.click());
    await advance(5);
    if (!accepted) {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.querySelector('button')?.textContent).toContain('Download');
      return;
    }
    expect(reads).toBe(2);
    expect(host.textContent).toContain('Installing HeartMuLa');
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    await advance(1_005);
    expect(reads).toBe(3);
    expect(host.querySelector('button')?.textContent).toBe('cancelDownload');
    status = 'installing';
    await advance(1_005);
    expect(host.textContent).toContain('40%');
    status = 'idle';
    await advance(1_005);
    expect(host.querySelector('button')?.textContent).toContain('Download');
    expect(host.textContent).not.toContain('cancelDownload');
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
