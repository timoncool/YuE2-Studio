import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Song, YueRequest } from '../types';
import type { MusicRecipe, RecipeParameters } from '../services/musicRecipes';
import { queryClient } from '../services/studioQueries';
import { flashExtras } from '../i18n/flashExtras';
import { CreatePanel } from './CreatePanel';

vi.mock('../context/I18nContext', async original => ({
  ...await original<typeof import('../context/I18nContext')>(),
  useI18n: () => ({ language: 'en', t: (key: string) => key, songCount: String }),
}));
vi.mock('../services/studioQueries', async original => ({
  ...await original<typeof import('../services/studioQueries')>(),
  useLibrarySongs: () => ({ isSuccess: true, data: [
    { id: 'first', title: 'Morning', audioUrl: 'morning.wav', ditModel: 'imported-audio' },
    { id: 'second', title: 'Evening', audioUrl: 'evening.wav', ditModel: 'imported-audio' },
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
let state: 'missing' | 'base' | 'installing' | 'ready';
let catalogueDelay: Promise<void> | undefined;
let pair: Pair;
let extraId: string;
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
  catalogueDelay = undefined;
  writes.length = sent.length = 0;
  tokenize.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'DELETE') {
      writes.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
      if (url.endsWith('/tokenize')) return tokenize();
      if (init.method === 'DELETE') state = 'missing';
      else if (state === 'missing') state = 'installing';
      return Response.json({ installing: state === 'installing', ready: state === 'ready' });
    }
    if (url !== pair.catalogue) return Response.json({});
    if (catalogueDelay) await catalogueDelay;
    const installing = state === 'base' || state === 'installing';
    const profile = { id: pair.model, ready: !installing, installing, installable: true, install_path: pair.install,
      recipe, missing: state === 'base' ? ['weights'] : [], recommended: true,
      flash_extra: { id: extraId, ready: state === 'ready', missing_bytes: 12345678 } };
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
  it(`keeps a base download out of the ${target.id} installer`, async () => {
    state = 'base';
    await renderFlash(target);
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
    expect(writes).toEqual([install, { url: target.install, method: 'DELETE', body: install.body }]);
    state = 'ready';
    click(button(target.name)!);
    await vi.waitFor(async () => {
      await flush();
      expect(field(target === hoppou ? labels.strength : labels.song)).toBeTruthy();
    });
    expect(writes.at(-1)).toEqual(install);
    expect(sent).toHaveLength(0);
  });

  it(`recovers ${target.id} cancellation when the base temporarily reports not ready`, async () => {
    state = 'installing';
    await renderFlash(target);
    await waitButton('cancelDownload');
    expect(host.querySelectorAll('[role="progressbar"]')).toHaveLength(1);
    expect(button('cancelDownload')!.closest('[data-create-field="model"]')).toBeNull();
    click(button('cancelDownload')!);
    await waitButton(target.name);
    expect(writes).toEqual([{ url: target.install, method: 'DELETE', body: { model: target.model } }]);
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
