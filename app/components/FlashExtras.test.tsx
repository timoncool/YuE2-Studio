import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Song, YueRequest } from '../types';
import type { MusicRecipe, RecipeParameters } from '../services/musicRecipes';
import { queryClient, SELF_READ } from '../services/studioQueries';
import { flashExtras } from '../i18n/flashExtras';
import { CreatePanel } from './CreatePanel';

vi.mock('../context/I18nContext', async original => ({
  ...await original<typeof import('../context/I18nContext')>(),
  useI18n: () => ({ language: 'en', t: (key: string) => key, songCount: String }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...await original<typeof import('../services/studioQueries')>(),
  useLibrarySongs: () => ({ isSuccess: !libraryError, error: libraryError, refetch: retry, data: [
    { id: 'first', title: 'Morning', audioUrl: 'morning.wav', ditModel: 'imported-audio', durationSeconds: 180 },
    { id: 'second', title: 'Evening', audioUrl: 'evening.wav', ditModel: 'imported-audio' },
    { id: 'short', title: 'Prelude', audioUrl: 'short.wav', ditModel: 'imported-audio', durationSeconds: 30 },
    { id: 'long', title: 'Concerto', audioUrl: 'long.wav', ditModel: 'imported-audio', durationSeconds: 600 },
    { id: 'overlong', title: 'Symphony', audioUrl: 'symphony.wav', ditModel: 'imported-audio', durationSeconds: 700 },
    { id: 'bad/id', title: 'Invalid', audioUrl: 'invalid.wav', ditModel: 'imported-audio' },
  ] }),
  useActivity: () => ({ data: [] }),
  useSetupStatus: () => ({ data: { ready: true, engine_ready: true } }),
  useOpenRouterSettings: () => ({ data: { configured: false } }),
  useAssistantStatus: () => ({ data: { available: false } }),
}));
vi.mock('../services/mcpBridge', () => ({ useBridgeCommand: vi.fn() }));
vi.mock('../services/adapters', async original => ({
  ...await original<typeof import('../services/adapters')>(),
  fetchAdapters: async () => ({ installed: [], installing: [], slots: [] }),
  useAdapterLibrary: () => ({ installed: [], slots: [] }),
}));
vi.mock('./ScoreView', () => ({ ScoreView: () => null }));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));
vi.mock('./WindowAudioCapture', () => ({ WindowAudioCapture: () => null }));
vi.mock('./PlaylistModals', () => ({ CreatePlaylistModal: () => null, AddToPlaylistModal: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const labels = flashExtras.en;
const recipe: MusicRecipe = {
  family: 'ace_music', title: 'ACE Music Flash', variant: 'BF16', lyrics: true, abc: false, adapters: false,
  min_seconds: 30, max_seconds: 600, default_seconds: 120, fields: [
    { key: 'auto_duration', type: 'boolean', default: true, label: { en: 'Automatic duration' } },
    { key: 'duration_mode', type: 'select', default: 'target', options: ['target', 'limit'],
      when: { auto_duration: false }, label: { en: 'Duration mode' } },
    { key: 'plan', type: 'multiline', default: '', label: { en: 'Plan' } },
    { key: 'stream', type: 'boolean', default: true, label: { en: 'Stream' } },
    { key: 'music_tokens', type: 'multiline', default: '', label: { en: 'Codes' } },
  ],
};
const hoppou = { engine: 'audio.cpp', model: 'ace_music_f16', id: 'hoppou_v3', name: 'HoppouAI v3',
  catalogue: '/v1/music/audio-cpp/models', install: '/v1/music/recipes/audio.cpp/install' } as const;
const tokenizer = { engine: 'acemusic-cpp', model: 'acemusic-flash-bf16', id: 'tokenizer', name: labels.tokenizer,
  catalogue: '/v1/music/recipes/acemusic-cpp/profiles', install: '/v1/music/recipes/acemusic-cpp/install' } as const;
type Pair = typeof hoppou | typeof tokenizer;
let root: Root;
let host: HTMLDivElement;
let state: 'missing' | 'base' | 'queued' | 'installing' | 'finishing' | 'temporary' | 'ready';
let libraryError: Error | null;
const retry = vi.fn();
let catalogueDelay: Promise<void> | undefined;
let installerDelay: Promise<void> | undefined;
let pair: Pair;
let extraId: string;
let scopedStatus: boolean;
const sent: YueRequest[] = [];
const writes: { url: string; method: string; body: unknown }[] = [];
const tokenize = vi.fn<() => Promise<Response>>();
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const field = (label: string) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === text)
  ?? [...host.querySelectorAll('button')].find(item => item.textContent?.includes(text));
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const type = (element: Element, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
});
const pick = (title: string) => {
  click(field(labels.song)!);
  click([...document.querySelectorAll('[role="option"]')].find(option => option.textContent?.includes(title))!);
};
const waitButton = (name: string) => vi.waitFor(async () => {
  await flush();
  expect(button(name)?.disabled).toBe(false);
});

async function renderFlash(target: Pair, parameters: RecipeParameters = {}, timestamp = 1, model: string = target.model) {
  pair = target;
  extraId = target.id;
  const music_source = pair === hoppou ? { kind: 'audio_cpp', model } : { kind: 'native', engine: pair.engine, model };
  const song = { id: 'take', title: 'Take', ditModel: pair.engine, style: 'jazz', lyrics: 'Blue sky',
    generationParams: { music_source, recipe, parameters } } as Song;
  act(() => root.render(<CreatePanel musicEngine={pair.engine} initialData={{ song, timestamp }}
    onGenerate={request => sent.push(request)} isGenerating={false} queuedScoreComposition={{ current: null }}
    playlists={[]} playlistId="" onCreatePlaylist={async () => null} onChoosePlaylist={vi.fn()} />));
  await flush();
}

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  state = 'ready';
  scopedStatus = false;
  libraryError = null;
  retry.mockClear();
  catalogueDelay = undefined;
  installerDelay = undefined;
  writes.length = sent.length = 0;
  tokenize.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'DELETE') {
      writes.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
      if (url.endsWith('/tokenize')) return tokenize();
      if (init.method === 'DELETE') {
        if (scopedStatus && state === 'queued' && url === pair.install + '?extra=' + pair.id) {
          return Response.json({ cancelled: false });
        }
        state = 'missing';
      }
      else if (state === 'queued') return Response.json({ started: false, installing: true });
      else if (state === 'missing') {
        state = scopedStatus ? 'temporary' : 'installing';
        return Response.json({ started: true, installing: true });
      }
      return Response.json({ installing: state === 'installing', ready: state === 'ready' });
    }
    if (url !== pair.catalogue) return Response.json({});
    if (catalogueDelay) await catalogueDelay;
    if (installerDelay && init?.headers === SELF_READ) await installerDelay;
    if (state === 'finishing' && init?.headers === SELF_READ) state = 'ready';
    const extraInstalling = state === 'installing' || state === 'finishing';
    const installing = state === 'base' || state === 'queued' || extraInstalling || state === 'temporary';
    const profile = { id: pair.model, ready: !installing || extraInstalling, installing, installable: true, install_path: pair.install,
      recipe, missing: state === 'base' ? ['weights'] : [], recommended: true,
      flash_extra: { id: extraId, ready: state === 'ready', missing_bytes: 12345678,
        ...(scopedStatus && { installing: extraInstalling || state === 'temporary' }) } };
    return Response.json({ engine: pair.engine, engine_installed: true,
      [pair === hoppou ? 'models' : 'profiles']: [profile, { ...profile, id: 'other', recommended: false }] });
  }));
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

for (const target of [hoppou, tokenizer]) {
  it(`refreshes when ${target.id} finishes between the native profile and first installer read`, async () => {
    state = 'finishing';
    await renderFlash(target);
    await vi.waitFor(async () => {
      await flush();
      expect(field(target === hoppou ? labels.strength : labels.song)).toBeTruthy();
    });
    expect(writes).toEqual([]);
  });

  it.each(['base', 'queued'] as const)(`keeps a %s download out of the ${target.id} installer`, async download => {
    state = download;
    await renderFlash(target);
    await waitButton('cancelDownload');
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeTruthy();
    expect(host.textContent).not.toContain(target.name);
    expect(writes).toEqual([]);
  });

  it(`installs only ${target.id} on demand, keeps cancellation folded and refreshes the profile`, async () => {
    state = 'missing';
    await renderFlash(target);
    await waitButton(target.name);
    expect(writes).toEqual([]);
    const card = host.querySelector('[data-create-field="parameters"]')!.parentElement!.parentElement!;
    click(button(target.name)!);
    click(card.querySelector('button[aria-expanded="true"]')!);
    await waitButton('cancelDownload');
    expect(button('cancelDownload')!.closest('[hidden]')).toBeTruthy();
    click(card.querySelector('button[aria-expanded="false"]')!);
    click(button('cancelDownload')!);
    await waitButton(target.name);
    const install = { url: target.install + '?extra=' + target.id, method: 'POST', body: { model: target.model } };
    expect(writes).toEqual([install, { ...install, method: 'DELETE' }]);
    state = 'ready';
    click(button(target.name)!);
    await vi.waitFor(async () => {
      await flush();
      expect(field(target === hoppou ? labels.strength : labels.song)).toBeTruthy();
    });
    expect(writes.at(-1)).toEqual(install);
    expect(sent).toHaveLength(0);
  });

  it(`leaves a base download that won the ${target.id} POST race in the main installer`, async () => {
    state = 'missing';
    await renderFlash(target);
    await waitButton(target.name);
    state = 'queued';
    click(button(target.name)!);
    await flush();
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeTruthy();
    expect(button(target.name)).toBeUndefined();
    expect(writes).toEqual([{ url: target.install + '?extra=' + target.id, method: 'POST', body: { model: target.model } }]);
  });

  it(`recovers ${target.id} cancellation when the base temporarily reports not ready`, async () => {
    state = 'missing';
    await renderFlash(target);
    await waitButton(target.name);
    click(button(target.name)!);
    await waitButton('cancelDownload');
    state = 'temporary';
    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['catalogue', target.catalogue] }); });
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    click(button('cancelDownload')!);
    await waitButton(target.name);
    expect(writes.at(-1)).toEqual({ url: target.install + '?extra=' + target.id, method: 'DELETE', body: { model: target.model } });
  });

  it(`refreshes an idle ${target.id} installer when a download starts elsewhere`, async () => {
    state = 'missing';
    await renderFlash(target);
    await waitButton(target.name);
    state = 'installing';
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(writes).toEqual([]);
    click(button('cancelDownload')!);
    await waitButton(target.name);
    expect(writes).toEqual([{ url: target.install + '?extra=' + target.id, method: 'DELETE', body: { model: target.model } }]);
  });

  it(`recognizes an existing ${target.id} download with a ready base after focus`, async () => {
    state = 'installing';
    await renderFlash(target);
    await waitButton('cancelDownload');
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    click(button('cancelDownload')!);
    await waitButton(target.name);
    expect(writes).toEqual([{ url: target.install + '?extra=' + target.id, method: 'DELETE', body: { model: target.model } }]);
  });

  it(`keeps ${target.id} in the extra panel when the base loses readiness before the first poll`, async () => {
    scopedStatus = true;
    state = 'missing';
    await renderFlash(target);
    await waitButton(target.name);
    click(button(target.name)!);
    await waitButton('cancelDownload');
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    expect(host.querySelectorAll('[aria-label="cancelDownload"]')).toHaveLength(1);
    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[aria-label="cancelDownload"]')).toHaveLength(1);
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    expect(host.textContent).toContain(target.name);
    expect(writes).toEqual([{ url: target.install + '?extra=' + target.id, method: 'POST', body: { model: target.model } }]);
  });

  it(`does not expose a cached legacy ${target.id} download as a base action during focus verification`, async () => {
    state = 'installing';
    await renderFlash(target);
    await waitButton('cancelDownload');
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    let release!: () => void;
    installerDelay = new Promise(resolve => { release = resolve; });
    scopedStatus = true;
    state = 'queued';
    act(() => { window.dispatchEvent(new Event('focus')); });
    try {
      await vi.waitFor(async () => {
        await flush();
        expect(host.textContent).not.toContain(target.name);
        expect(queryClient.getQueryState(['catalogue', target.catalogue])?.fetchStatus).toBe('fetching');
      });
      expect(button('cancelDownload')).toBeUndefined();
      expect(button('Install ' + recipe.title)).toBeUndefined();
    } finally {
      release();
    }
    await waitButton('cancelDownload');
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it.each(['focus', 'focus after legacy confirmation', 'stale click'])(`hands ${target.id} progress to the next base install on %s`, async change => {
    scopedStatus = change !== 'focus after legacy confirmation';
    state = 'installing';
    await renderFlash(target);
    await waitButton('cancelDownload');
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    scopedStatus = true;
    state = 'queued';
    if (change === 'stale click') click(button('cancelDownload')!);
    else act(() => { window.dispatchEvent(new Event('focus')); });
    await vi.waitFor(async () => {
      await flush();
      expect(button('cancelDownload')?.closest('[data-create-field="model"]')).toBeTruthy();
      expect(button('cancelDownload')?.disabled).toBe(false);
    });
    expect(state).toBe('queued');
    expect(host.querySelectorAll('[aria-label="cancelDownload"]')).toHaveLength(1);
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(host.textContent).not.toContain(target.name);
    expect(writes).toEqual(change !== 'stale click' ? [] : [
      { url: target.install + '?extra=' + target.id, method: 'DELETE', body: { model: target.model } },
    ]);
  });
}

it('omits the default and zero, rejects invalid float32 strengths without clearing input and sends a number', async () => {
  await renderFlash(hoppou);
  click(button('create')!);
  expect(sent[0].parameters).not.toHaveProperty('hoppou_v3_scale');
  const strength = field(labels.strength)!;
  for (const invalid of ['-1', '1e400', '4e38', '3.4028235e38', '1e-400', '1e-50', '-1e-50', 'foo']) {
    type(strength, invalid);
    expect(strength.value).toBe(invalid);
    expect(strength.getAttribute('aria-invalid')).toBe('true');
    click(button('create')!);
  }
  expect(sent).toHaveLength(1);
  type(strength, '2.5');
  click(button('create')!);
  expect(sent[1]).toMatchObject({ music_source: { kind: 'audio_cpp', model: hoppou.model }, parameters: { hoppou_v3_scale: 2.5 } });
  type(strength, '0e-400');
  click(button('create')!);
  expect(sent[2].parameters).not.toHaveProperty('hoppou_v3_scale');
  type(strength, '3.4028234663852886e38');
  click(button('create')!);
  expect(sent[3].parameters?.hoppou_v3_scale).toBe(3.4028234663852886e38);
});

it('unfolds and focuses only the invalid Hoppou strength', async () => {
  localStorage.setItem('studio.createFolded', JSON.stringify(['native-settings']));
  await renderFlash(hoppou, { hoppou_v3_scale: -1 });
  expect(field(labels.strength)?.closest('[hidden]')).toBeTruthy();
  click(button('create')!);
  expect(field(labels.strength)?.closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(field(labels.strength));
  expect(host.querySelector('[data-create-field="parameters"] [aria-invalid="true"]')).toBeNull();
  expect(sent).toHaveLength(0);
});

it('restores the strength, blocks a missing add-on and never transfers it to the tokenizer', async () => {
  state = 'missing';
  await renderFlash(hoppou, { hoppou_v3_scale: 1 });
  expect(field(labels.strength)?.value).toBe('1');
  expect(host.textContent).toContain(labels.missing);
  click(button('create')!);
  expect(sent).toHaveLength(0);
  await waitButton(hoppou.name);
  state = 'ready';
  click(button(hoppou.name)!);
  await vi.waitFor(async () => { await flush(); expect(field(labels.strength)?.getAttribute('aria-invalid')).toBeNull(); });
  click(button('create')!);
  expect(sent[0].parameters?.hoppou_v3_scale).toBe(1);
  await renderFlash(tokenizer, { hoppou_v3_scale: 1 }, 2);
  expect(field(labels.strength)).toBeNull();
  click(button('create')!);
  expect(sent[1].parameters).not.toHaveProperty('hoppou_v3_scale');
});

it('posts only the chosen recording and form text, applies CSV without generating or inventing a plan', async () => {
  await renderFlash(tokenizer);
  expect(button(labels.extract)?.disabled).toBe(true);
  pick('Morning');
  expect(writes).toEqual([]);
  tokenize.mockResolvedValueOnce(Response.json({ music_tokens: '0,1,32767' }));
  click(button(labels.extract)!);
  await flush();
  expect(writes).toEqual([{ url: '/v1/music/recipes/acemusic-cpp/tokenize', method: 'POST',
    body: { model: tokenizer.model, song_id: 'first', caption: 'jazz', lyrics: 'Blue sky' } }]);
  expect(field('Codes')?.value).toBe('0,1,32767');
  expect(sent).toHaveLength(0);
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ auto_duration: false, music_tokens: '0,1,32767', plan: '' });
  expect(sent[0].parameters).not.toHaveProperty('source_song_id');
});

it('uses one picker and sends only the chosen fragment with normal Create, keeping Auto', async () => {
  await renderFlash(tokenizer);
  pick('Morning');
  expect(field(labels.start)).toBeNull();
  expect(sent).toHaveLength(0);
  click(button('create')!);
  expect(sent[0].parameters).toEqual({ auto_duration: true, stream: true, music_tokens: '', plan: '' });
  click(button(labels.continue)!);
  expect(host.querySelectorAll(`[aria-label="${labels.song}"]`)).toHaveLength(1);
  expect(field(labels.song)?.value).toBe('Morning');
  expect(field(labels.start)?.value).toBe('0');
  expect(field(labels.end)?.placeholder).toBe(labels.toEnd);
  expect(button(labels.extract)).toBeUndefined();
  expect(sent).toHaveLength(1);
  click(button('create')!);
  expect(sent[1].parameters).toEqual({ ...sent[0].parameters, source_song_id: 'first', source_start: 0, source_end: -1 });
  expect(sent[1].duration_seconds).toBeUndefined();
  type(field(labels.start)!, '1.25');
  type(field(labels.end)!, '15.4');
  pick('Evening');
  click(button('create')!);
  expect(sent[2].parameters).toEqual({ ...sent[0].parameters, source_song_id: 'second', source_start: 1.25, source_end: 15.4 });
  expect(writes).toEqual([]);
  click(button(labels.exit)!);
  click(button('create')!);
  expect(sent[3].parameters).toEqual(sent[0].parameters);
  expect(button(labels.extract)?.disabled).toBe(false);
});

const fragment = { source_song_id: 'first', source_start: 10, source_end: 20 };

it('keeps the restored recording in the shared picker when leaving continuation', async () => {
  await renderFlash(tokenizer);
  pick('Morning');
  await renderFlash(tokenizer, { ...fragment, source_song_id: 'second' }, 2);
  expect(field(labels.song)?.value).toBe('Evening');
  click(button(labels.exit)!);
  expect(field(labels.song)?.value).toBe('Evening');
  expect(writes).toEqual([]);
  tokenize.mockResolvedValueOnce(Response.json({ music_tokens: '23' }));
  click(button(labels.extract)!);
  await flush();
  expect(writes[0].body).toMatchObject({ song_id: 'second' });
});

it('accepts a restored numeric sub-microsecond start but rejects typed exponents', async () => {
  await renderFlash(tokenizer, { ...fragment, source_start: 0.0000001 });
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_start: 0.0000001, source_end: 20 });
  type(field(labels.start)!, '');
  type(field(labels.start)!, '1e-7');
  click(button('create')!);
  expect(host.textContent).toContain(labels.badRange);
  expect(sent).toHaveLength(1);
  type(field(labels.start)!, '0.0000001');
  click(button('create')!);
  expect(sent[1].parameters).toMatchObject({ source_start: 0.0000001 });
});

it.each(['conflict', 'noRoom'] as const)('keeps the folded %s warning visible throughout a focus refresh', async issue => {
  localStorage.setItem('studio.createFolded', JSON.stringify(['native-settings']));
  await renderFlash(tokenizer, issue === 'conflict' ? { ...fragment, stream: false }
    : { ...fragment, source_end: 60, auto_duration: false });
  if (issue === 'noRoom') type(host.querySelector('[data-create-field="flash-duration"]')!, '30');
  const visibleWarning = () => [...host.querySelectorAll('[role="alert"]')]
    .some(node => !node.closest('[hidden]') && node.textContent === labels[issue]);
  expect(field(labels.start)?.closest('[hidden]')).toBeTruthy();
  expect(visibleWarning()).toBe(true);
  let release!: () => void;
  catalogueDelay = new Promise(resolve => { release = resolve; });
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(field(labels.start)?.closest('fieldset')?.disabled).toBe(true);
  expect(visibleWarning()).toBe(true);
  release();
  await flush();
  expect(visibleWarning()).toBe(true);
  click(button('create')!);
  expect(sent).toHaveLength(0);
});

it('restores a fragment during focus refresh without showing other model controls or transferring to another profile', async () => {
  await renderFlash(tokenizer, fragment);
  expect(field(labels.song)?.value).toBe('Morning');
  let release!: () => void;
  catalogueDelay = new Promise(resolve => { release = resolve; });
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(host.querySelector('[data-create-field="parameters"]')).toBeNull();
  expect(field(labels.start)?.value).toBe('10');
  expect(field(labels.end)?.value).toBe('20');
  release();
  await flush();
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject(fragment);
  await renderFlash(tokenizer, {}, 2, 'other');
  expect(field(labels.start)).toBeNull();
  click(button('create')!);
  expect(sent[1].parameters).not.toHaveProperty('source_song_id');
  await renderFlash(hoppou, fragment, 3);
  expect(button(labels.continue)).toBeUndefined();
  click(button('create')!);
  expect(sent[2].parameters).not.toHaveProperty('source_start');
});

it('rejects empty, invalid, reversed and sub-pair times and accepts a single float32 pair', async () => {
  await renderFlash(tokenizer);
  click(button(labels.continue)!);
  click(button('create')!);
  expect(host.textContent).toContain(labels.needSong);
  pick('Invalid');
  click(button('create')!);
  expect(host.textContent).toContain(labels.needSong);
  pick('Morning');
  for (const [from, to] of [['', '1'], ['a', '1'], ['0', 'foo'], ['-2', ''], ['601', ''], ['0', '601'],
    ['0', '-2'], ['2', '1'], ['1', '1'], ['0.08', '0.159'], ['180', '']]) {
    type(field(labels.start)!, from);
    type(field(labels.end)!, to);
    click(button('create')!);
    expect(host.textContent).toContain(labels.badRange);
  }
  expect(sent).toHaveLength(0);
  type(field(labels.start)!, '0');
  type(field(labels.end)!, '0.08');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_start: 0, source_end: 0.08 });
  expect(writes).toEqual([]);
});

it('requires room for continuation within a manual duration, including an open-ended recording', async () => {
  await renderFlash(tokenizer, { ...fragment, source_start: 60, source_end: -1, auto_duration: false });
  click(button('create')!);
  expect(host.textContent).toContain(labels.noRoom);
  type(field(labels.start)!, '0');
  type(field(labels.end)!, '120');
  click(button('create')!);
  expect(sent).toHaveLength(0);
  type(field(labels.end)!, '119.92');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_end: 119.92, auto_duration: false });
});

it('requires another recording even for a short fragment of an overlong source', async () => {
  await renderFlash(tokenizer);
  pick('Symphony');
  click(button(labels.continue)!);
  type(field(labels.end)!, '10');
  click(button('create')!);
  expect(sent).toHaveLength(0);
  expect(host.textContent).toContain(labels.sourceTooLong);
  expect(document.activeElement).toBe(field(labels.song));
  pick('Concerto');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_song_id: 'long', source_start: 0, source_end: 10 });
  expect(writes).toEqual([]);
});

it('limits the effective fragment to the recording without changing the requested end', async () => {
  await renderFlash(tokenizer, { source_song_id: 'short', source_start: 0, source_end: 120, auto_duration: false });
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_song_id: 'short', source_start: 0, source_end: 120 });
  expect(host.textContent).not.toContain(labels.noRoom);
});

it('enforces the frame ceiling for an unknown open end and reserves new music even in Auto', async () => {
  await renderFlash(tokenizer, { source_song_id: 'second', source_start: 600, source_end: -1 });
  click(button('create')!);
  expect(document.activeElement).toBe(field(labels.start));
  expect(host.textContent).toContain(labels.badRange);
  type(field(labels.start)!, '0');
  pick('Concerto');
  click(button('create')!);
  expect(host.textContent).toContain(labels.noRoom);
  expect(document.activeElement).toBe(field(labels.end));
  expect(sent).toHaveLength(0);
  type(field(labels.end)!, '599.92');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_song_id: 'long', source_end: 599.92, auto_duration: true });
});

it('keeps typed negative ends distinct from the numeric open-end sentinel and focuses only the invalid time', async () => {
  await renderFlash(tokenizer, { ...fragment, source_start: 0, source_end: -1 });
  const end = field(labels.end)!;
  expect(end.value).toBe('');
  for (const digit of '-15') type(end, end.value + digit);
  expect(end.value).toBe('-15');
  click(button('create')!);
  expect(sent).toHaveLength(0);
  expect(document.activeElement).toBe(end);
  expect(end.getAttribute('aria-invalid')).toBe('true');
  expect(field(labels.start)?.getAttribute('aria-invalid')).toBeNull();
  expect(host.querySelector('[data-create-field="parameters"] [aria-invalid="true"]')).toBeNull();
  type(end, '');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_end: -1 });
});

it.each([{ stream: false }, { music_tokens: '2,3' }])('blocks a conflict without erasing the draft: %j', async conflict => {
  await renderFlash(tokenizer, { ...fragment, ...conflict });
  click(button('create')!);
  expect(host.textContent).toContain(labels.conflict);
  expect(sent).toHaveLength(0);
  click(button(labels.exit)!);
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject(conflict);
  expect(sent[0].parameters).not.toHaveProperty('source_end');
});

it.each(['deleted', null])('blocks a folded restored fragment with missing recording %s until replaced', async id => {
  localStorage.setItem('studio.createFolded', JSON.stringify(['native-settings']));
  await renderFlash(tokenizer, { ...fragment, source_song_id: id } as RecipeParameters);
  expect(field(labels.start)?.closest('[hidden]')).toBeTruthy();
  expect(field(labels.song)?.value).not.toBe('Morning');
  expect(host.textContent).toContain(labels.needSong);
  click(button('create')!);
  expect(sent).toHaveLength(0);
  expect(field(labels.start)?.closest('[hidden]')).toBeNull();
  expect(document.activeElement).toBe(field(labels.song));
  expect(field(labels.song)?.getAttribute('aria-invalid')).toBe('true');
  expect(host.querySelector('[data-create-field="parameters"] [aria-invalid="true"]')).toBeNull();
  pick('Evening');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ ...fragment, source_song_id: 'second' });
});

it.each(['missing', 'removed'])('offers an explicit exit when the tokenizer becomes %s', async change => {
  await renderFlash(tokenizer, fragment);
  if (change === 'missing') state = 'missing';
  else extraId = 'unknown';
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  click(button('create')!);
  expect(host.textContent).toContain(labels.noTokenizer);
  expect(sent).toHaveLength(0);
  click(button(labels.exit)!);
  click(button('create')!);
  expect(sent[0].parameters).not.toHaveProperty('source_song_id');
});

it('surfaces library failure, blocks stale data and offers retry', async () => {
  libraryError = new Error('failed');
  await renderFlash(tokenizer, fragment);
  expect(host.textContent).toContain(labels.libraryError);
  click(button('create')!);
  expect(sent).toHaveLength(0);
  click(button(labels.retry)!);
  expect(retry).toHaveBeenCalledOnce();
  click(button(labels.exit)!);
  expect(button(labels.extract)?.disabled).toBe(true);
});

it('discards a late extraction after entering continuation mode', async () => {
  await renderFlash(tokenizer);
  pick('Morning');
  let finish!: (response: Response) => void;
  tokenize.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click(button(labels.extract)!);
  click(button(labels.continue)!);
  finish(Response.json({ music_tokens: '123' }));
  await flush();
  expect(field('Codes')?.value).toBe('');
  click(button('create')!);
  expect(sent[0].parameters).toMatchObject({ source_song_id: 'first', auto_duration: true, music_tokens: '' });
  expect(tokenize).toHaveBeenCalledOnce();
});

it('respects instrumental, preserves prior codes on errors and retries with valid CSV', async () => {
  await renderFlash(tokenizer, { music_tokens: '5', plan: 'verse' });
  click(host.querySelector('[role="switch"][aria-label="instrumentalOnly"]')!);
  pick('Evening');
  tokenize.mockResolvedValueOnce(Response.json({ error: 'failed' }, { status: 500 }));
  click(button(labels.extract)!);
  await flush();
  expect(writes[0].body).toMatchObject({ lyrics: '', song_id: 'second' });
  expect(host.textContent).toContain(labels.failed);
  tokenize.mockResolvedValueOnce(Response.json({ error: 'engine paused' }, { status: 409 }));
  click(button(labels.extract)!);
  await flush();
  expect(host.textContent).toContain(labels.unavailable);
  expect(host.textContent).not.toContain(labels.failed);
  for (const music_tokens of ['', '1,,2', '32768', '-1', '1,'.repeat(15000) + '0', 1]) {
    tokenize.mockResolvedValueOnce(Response.json({ music_tokens }));
    click(button(labels.extract)!);
    await flush();
    expect(host.textContent).toContain(labels.badCodes);
    expect(field('Codes')?.value).toBe('5');
  }
  tokenize.mockResolvedValueOnce(Response.json({ music_tokens: '10,20' }));
  click(button(labels.extract)!);
  await flush();
  expect(field('Codes')?.value).toBe('10,20');
  expect(field('Plan')?.value).toBe('verse');
  expect(host.textContent).not.toContain(labels.badCodes);
});

it.each(['during', 'after'])('keeps the recording and accepts codes returned %s a focus refresh', async timing => {
  await renderFlash(tokenizer);
  pick('Morning');
  let finish!: (response: Response) => void;
  tokenize.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click(button(labels.extract)!);
  let release!: () => void;
  catalogueDelay = new Promise(resolve => { release = resolve; });
  act(() => { window.dispatchEvent(new Event('focus')); });
  await flush();
  expect(field(labels.song)?.value).toBe('Morning');
  expect(host.textContent).toContain(labels.working);
  const response = Response.json({ music_tokens: '42,17' });
  if (timing === 'during') {
    finish(response);
    await flush();
  }
  release();
  await flush();
  if (timing === 'after') finish(response);
  await flush();
  expect(field(labels.song)?.value).toBe('Morning');
  expect(field('Codes')?.value).toBe('42,17');
  expect(tokenize).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(0);
});

it.each(['song', 'profile', 'codes', 'style', 'unmount'])('ignores late tokens after a change: %s', async change => {
  await renderFlash(tokenizer);
  pick('Morning');
  let finish!: (response: Response) => void;
  tokenize.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click(button(labels.extract)!);
  expect(host.textContent).toContain(labels.working);
  if (change === 'song') pick('Evening');
  if (change === 'profile') await renderFlash(tokenizer, {}, 2, 'other');
  if (change === 'codes') type(field('Codes')!, '9');
  if (change === 'style') type(host.querySelector('textarea[data-create-field="style"]')!, 'folk');
  if (change === 'unmount') act(() => root.render(null));
  finish(Response.json({ music_tokens: '123' }));
  await flush();
  expect(host.textContent).not.toContain(labels.working);
  if (change !== 'unmount') expect(field('Codes')?.value).toBe(change === 'codes' ? '9' : '');
  expect(localStorage.getItem('studio.nativeMusicProfiles')).not.toContain('"music_tokens":"123"');
});
