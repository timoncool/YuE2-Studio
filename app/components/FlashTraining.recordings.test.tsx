import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import type { Dataset, TrainingState } from '../services/training';
import { FlashTraining } from './FlashTraining';

const profileLabel = 'ACE Music V1 Flash · HOT-Step';
const dataset: Dataset = {
  id: 'set', name: 'Takes', trigger: '', created_at: '',
  items: ['pop', 'rock'].map(style => ({
    id: style, title: style + ' take', artist: '', lyrics_source: '', style, lyrics: 'Sing',
    instrumental: false, file: style + '.wav', source: style + '.mp3', seconds: 120,
    lyrics_state: 'done', style_state: 'done',
  })),
};
const tools = { ready: true, missing_bytes: 0 };
const limits = { max_seconds: 600, frames_per_second: 25, dit_min_frames: 8 };
const common = {
  adapter_type: 'lora', rank: 16, alpha: 16, lr: 0.0001, wd: 0, steps: 2000,
  save_every: 250, warmup: 50, seed: 1, stats_every: 0, caption_filter: '',
};
const click = async (node: HTMLElement) => act(async () => node.click());
const button = (text: string) => [...document.querySelectorAll('button')].find(node => node.textContent?.includes(text));
const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const enter = async (name: string, value: string) => act(async () => {
  const field = input(name);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
const combo = (label: string) => document.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`)!;
const pick = async (label: string, value: string) => {
  await click(combo(label));
  await click([...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent === value)!);
};

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function setup(overrides: Partial<TrainingState> = {}) {
  const profiles = ['Q4', 'Q8', 'LM only'].map(label => ({
    id: label.toLowerCase(), label, ready: true, recipe: {
      trainer: 'flash-lm-train', dit_adapter_format: label === 'LM only' ? undefined : 'flash-dit-lora-v1',
    },
  }));
  const state = {
    card_trains: true, flash_trainer_ready: false,
    flash_limits: { ...limits, recordings: { lm: tools, dit: tools } }, ...overrides,
  } as TrainingState;
  const post = vi.fn(async (_url: string, _body: unknown) => Response.json({ id: 'run' }));
  const catalogue = vi.fn(async () => Response.json({ engine: 'hotstep', profiles }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => init?.method === 'POST'
    ? post(url, init.body ? JSON.parse(String(init.body)) : null)
    : catalogue());
  const onStarted = vi.fn();
  const onError = vi.fn();
  const onRefresh = vi.fn();
  const onCommit = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  const render = async (busy = false, data = dataset) => act(async () => root.render(
    <React.Profiler id="flash" onRender={onCommit}>
      <FlashTraining dataset={data} state={state} busy={busy} language="en" card="" control="" primary=""
        labels={{ start: 'Start', steps: 'Steps', rank: 'Rank', lr: 'LR', alpha: 'Alpha', seed: 'Seed' }}
        onStarted={onStarted} onError={onError} onRefresh={onRefresh} />
    </React.Profiler>,
  ));
  await render();
  return { render, state, post, profiles, catalogue, onStarted, onError, onRefresh, onCommit };
}

it('shows complete Flash variants in both modes and submits the selected catalogue id', async () => {
  const { catalogue, profiles, post } = await setup({ flash_trainer_ready: true });
  const variants = ['BF16', 'King Balance · Q8_0', 'King Diverse · Q4_K_M'];
  catalogue.mockResolvedValueOnce(Response.json({ engine: 'hotstep', profiles: variants.map((variant, index) => ({
    ...profiles[index], label: `ACE Music V1 Flash · HOT-Step-CPP · ${variant}`,
    recipe: { ...profiles[index].recipe, variant },
  })) }));
  await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  expect(combo(profileLabel).value).toBe('BF16');
  await pick(profileLabel, 'King Diverse · Q4_K_M');
  expect(combo(profileLabel).value).toBe('King Diverse · Q4_K_M');
  await click(button('Generate new songs')!);
  expect(combo(profileLabel).value).toBe('King Diverse · Q4_K_M');
  await pick(profileLabel, 'King Balance · Q8_0');
  await click(button('My tracks')!);
  expect(combo(profileLabel).value).toBe('King Balance · Q8_0');
  await click(button('Start')!);
  expect(post.mock.calls[0][1]).toMatchObject({ flash: { profile: profiles[1].id } });
});

it('keeps catalogue labels for missing, blank and duplicate variants', async () => {
  const { catalogue, profiles } = await setup();
  const recipe = profiles[0].recipe;
  catalogue.mockResolvedValueOnce(Response.json({ engine: 'hotstep', profiles: [
    profiles[0],
    { ...profiles[1], recipe: { ...recipe, variant: '  ' } },
    { id: 'a', label: 'Set A · BF16', ready: true, recipe: { ...recipe, variant: 'BF16' } },
    { id: 'b', label: 'Set B · BF16', ready: true, recipe: { ...recipe, variant: ' BF16 ' } },
  ] }));
  await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  await click(combo(profileLabel));
  expect([...document.querySelectorAll('[role="option"]')].map(node => node.textContent))
    .toEqual(['Q4', 'Q8', 'Set A · BF16', 'Set B · BF16']);
});

it.each(['revision', 'trainer'])('blocks DiT submission before the %s refresh effect clears the catalogue', async change => {
  const { state, render, profiles, post, onCommit } = await setup();
  await pick('Training target', 'DiT · Sound');
  expect(button('Start')?.disabled).toBe(false);
  profiles[0].recipe.dit_adapter_format = undefined;
  const submit = vi.fn(() => {
    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  onCommit.mockImplementationOnce(submit);
  if (change === 'revision') {
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  } else {
    state.flash_trainer_ready = true;
    await render();
  }
  expect(submit).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
  expect(button('Start')?.disabled).toBe(true);
  await pick(profileLabel, 'Q8');
  expect(button('Start')?.disabled).toBe(false);
});

it.each(['error', 'empty'])('allows returning to recordings and cancelling a download with an %s catalogue', async mode => {
  const { catalogue, post } = await setup({
    flash_trainer_ready: true,
    flash_recording_download: { done: false, downloaded_bytes: 0, total_bytes: 1024 },
  });
  await click(button('Generate new songs')!);
  catalogue.mockResolvedValueOnce(mode === 'error' ? new Response(null, { status: 500 })
    : Response.json({ engine: 'hotstep', profiles: [] }));
  await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  expect(button('Start')).toBeUndefined();
  await click(button('My tracks')!);
  await click(button('Cancel')!);
  expect(post.mock.calls).toEqual([['/v1/training/pack/cancel?recordings=true', null]]);
});

it('defaults to recordings even without tools and clears prompt consent on exit', async () => {
  const { post } = await setup({ flash_limits: limits, flash_trainer_ready: true });
  expect(document.body.textContent).toContain('My tracks');
  expect(document.body.textContent).toContain('Train on the audio from your recordings');
  expect(document.body.textContent).toContain('Update components');
  expect(button('Start')).toBeUndefined();
  expect(document.querySelector('input[required][type="checkbox"]')).toBeNull();
  await enter('rank', '12');
  await click(button('Generate new songs')!);
  const consent = () => document.querySelector<HTMLInputElement>('input[required][type="checkbox"]')!;
  await click(consent());
  expect(consent().checked).toBe(true);
  await click(button('My tracks')!);
  expect(input('rank').value).toBe('12');
  await click(button('Generate new songs')!);
  expect(consent().checked).toBe(false);
  expect(post).not.toHaveBeenCalled();
});

it('requires the target package, installs explicitly and blocks starts during downloads and busy state', async () => {
  const { state, render, post, onRefresh } = await setup({ flash_trainer_ready: true,
    flash_limits: { ...limits, recordings: { lm: { ready: false, missing_bytes: 1024 }, dit: tools } } });
  expect(button('Start')).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
  await click(button('Install for training · LM')!);
  expect(post).toHaveBeenCalledWith('/v1/training/hotstep-flash/install?recordings=lm', null);
  expect(onRefresh).toHaveBeenCalledOnce();
  await pick('Training target', 'DiT · Sound');
  expect(button('Start')?.disabled).toBe(false);
  await enter('accum', '4');
  state.flash_recording_download = { done: false, downloaded_bytes: 0, total_bytes: 1024 };
  await render();
  expect(button('Cancel')).toBeDefined();
  expect(button('Start')?.disabled).toBe(true);
  state.flash_recording_download = null;
  await render(true);
  expect(button('Start')?.disabled).toBe(true);
  await render();
  expect(input('accum').value).toBe('4');
  expect(post).toHaveBeenCalledOnce();
});

it.each(['install', 'cancel'])('keeps a pending %s when visiting prompts and returning to recordings', async action => {
  const { post, onRefresh, onError } = await setup({
    flash_trainer_ready: action === 'install',
    flash_limits: { ...limits, recordings: { lm: { ready: false, missing_bytes: 1024 } } },
    flash_recording_download: action === 'cancel' ? { done: false, downloaded_bytes: 0, total_bytes: 1024 } : null,
  });
  const actionButton = () => button(action === 'cancel' ? 'Cancel' : 'Install for training')!;
  const original = actionButton();
  for (const attempt of [1, 2]) {
    let finish!: (response: Response) => void;
    let fail!: (error: Error) => void;
    post.mockImplementationOnce(() => new Promise<Response>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    }));
    await click(original);
    await click(button('Generate new songs')!);
    expect(original.closest('[hidden]')).not.toBeNull();
    expect(document.querySelectorAll('form')).toHaveLength(1);
    expect(input('rank')).toBeNull();
    await click(button('My tracks')!);
    expect(actionButton()).toBe(original);
    expect(original.closest('[hidden]')).toBeNull();
    expect(original.disabled).toBe(true);
    await click(original);
    expect(post).toHaveBeenCalledTimes(attempt);
    if (attempt === 1) {
      await act(async () => { fail(new Error('request failed')); });
      expect(onError).toHaveBeenCalledWith('request failed');
      expect(onRefresh).not.toHaveBeenCalled();
      expect(original.disabled).toBe(false);
    } else {
      await act(async () => { finish(Response.json({ started: true, cancelled: true })); });
      expect(onRefresh).toHaveBeenCalledOnce();
      expect(onError).toHaveBeenCalledOnce();
    }
  }
});

it.each(['install', 'cancel'])('keeps a pending %s across catalogue refreshes', async action => {
  const cancel = action === 'cancel';
  const { post, state, render, onRefresh, onError, catalogue, profiles } = await setup({
    flash_limits: { ...limits, recordings: { lm: { ready: false, missing_bytes: 1024 } } },
    flash_recording_download: cancel ? { done: false, downloaded_bytes: 0, total_bytes: 1024 } : null,
  });
  const actionButton = () => button(cancel ? 'Cancel' : 'Install for training')!;
  let finish!: (response: Response) => void;
  post.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
  await click(actionButton());
  await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  expect(actionButton().disabled).toBe(true);
  await click(actionButton());
  expect(post).toHaveBeenCalledOnce();

  let refresh!: (response: Response) => void;
  catalogue.mockImplementationOnce(() => new Promise<Response>(resolve => { refresh = resolve; }));
  state.flash_trainer_ready = true;
  await render();
  expect(document.body.textContent).toContain('HOT-Step…');
  await act(async () => {
    finish(cancel ? Response.json({ error: 'cancel failed' }, { status: 400 }) : Response.json({ started: true }));
  });
  if (cancel) expect(onError).toHaveBeenCalledWith('cancel failed');
  else {
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(actionButton().disabled).toBe(true);
  }
  await act(async () => { refresh(Response.json({ engine: 'hotstep', profiles })); });
  expect(actionButton().disabled).toBe(false);
});

it('checks actual WAVs and filtered tracks, rejects invalid settings and submits LM only once', async () => {
  const { render, post, onStarted } = await setup();
  await render(false, { ...dataset, items: [{ ...dataset.items[0], file: 'bad.mp3' }] });
  expect(document.body.textContent).toContain('Check the style, lyrics and duration of your recordings: pop take');
  expect(button('Start')?.disabled).toBe(true);
  await render();
  expect(document.body.textContent).toContain('Matching recordings: 2');
  await enter('caption_filter', 'jazz');
  expect(document.body.textContent).toContain('Matching recordings: 0');
  expect(button('Start')?.disabled).toBe(true);
  await enter('caption_filter', 'pop');
  await enter('holdout', '1');
  expect(button('Start')?.disabled).toBe(true);
  await enter('holdout', '0');
  await enter('score_every', '1');
  expect(button('Start')?.disabled).toBe(true);
  await enter('score_every', '5');
  const start = button('Start')!;
  await act(async () => {
    start.click();
    start.click();
    start.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  expect(post.mock.calls).toEqual([['/v1/training/hotstep-flash', {
    dataset_id: 'set', name: 'Takes', generate_from_prompts: false,
    flash: { profile: 'q4', source: 'recordings', settings: {
      ...common, target: 'lm', caption_filter: 'pop', window: 512, holdout: 0, chunk: 1024,
      depth: 2, soft: false, abc_dropout: 0.5, score_every: 5, score_window: 256,
    } },
  }]]);
  expect(onStarted).toHaveBeenCalledOnce();
});

it('keeps separate drafts, blocks incompatible DiT and retries the selected profile after an error', async () => {
  const { post, onError, onStarted } = await setup();
  await enter('rank', '8');
  await pick('Training target', 'DiT · Sound');
  expect(input('rank').value).toBe('16');
  await enter('accum', '3');
  await pick(profileLabel, 'LM only');
  expect(combo('Training target').value).toBe('DiT · Sound');
  expect(button('Start')?.disabled).toBe(true);
  await pick('Training target', 'LM · Musical structure');
  expect(input('rank').value).toBe('8');
  await pick(profileLabel, 'Q8');
  await pick('Training target', 'DiT · Sound');
  post.mockResolvedValueOnce(Response.json({ error: 'disk full' }, { status: 400 }));
  await click(button('Start')!);
  expect(onError).toHaveBeenCalledWith('disk full');
  expect(onStarted).not.toHaveBeenCalled();
  expect(input('accum').value).toBe('3');
  await click(button('Start')!);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenLastCalledWith('/v1/training/hotstep-flash', {
    dataset_id: 'set', name: 'Takes', generate_from_prompts: false,
    flash: { profile: 'q8', source: 'recordings', settings: { ...common, target: 'dit', window: 768, accum: 3 } },
  });
  expect(onStarted).toHaveBeenCalledOnce();
});

it('requires a new explicit choice when the selected set disappears', async () => {
  const { profiles, post } = await setup();
  await pick(profileLabel, 'Q8');
  await pick('Training target', 'DiT · Sound');
  profiles[1].ready = false;
  await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
  expect(combo(profileLabel).value).toBe('');
  expect(button('Start')?.disabled).toBe(true);
  expect(post).not.toHaveBeenCalled();
  await pick(profileLabel, 'Q4');
  await click(button('Start')!);
  expect(post.mock.calls[0][1]).toMatchObject({ flash: { profile: 'q4', settings: { target: 'dit' } } });
});
