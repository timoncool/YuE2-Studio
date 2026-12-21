import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { TrainingPanel } from './TrainingPanel';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, songCount: String, language: 'en' }),
}));

const field = (host: HTMLElement, label: string) => host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`);
const pick = async (host: HTMLElement, label: string, option: string) => {
  await act(async () => field(host, label)!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>(`[role="listbox"][aria-label="${label}"] [role="option"]`)].find(node => node.textContent === option)!.click());
};

it('keeps at least one matching Flash song for training without changing the requested holdout', async () => {
  let changed = false;
  const state = {
    flash_limits: { max_seconds: 600, frames_per_second: 25, dit_min_frames: 8 },
    pack: [], card_trains: true, flash_trainer_ready: true, listen: { ready: true }, runs: [],
    recipe_defaults: {}, recipe_fields: [],
    datasets: [{ id: 'qa', name: 'Three songs', items: ['pop', 'rock', 'pop'].map((style, i) => ({
      id: String(i), source: i + '.wav', title: style, style, seconds: 120, lyrics: 'Sing', lyrics_state: 'done', style_state: 'done',
    })) }],
  };
  vi.stubGlobal('fetch', async (url: string) => Response.json(url === '/v1/training' ? state : {
    engine: 'hotstep', profiles: changed
      ? [{ id: 'bf16', label: 'BF16', ready: true, recipe: { trainer: 'flash-lm-train' } }]
      : ['q4', 'q8'].map(id => ({ id, label: id.toUpperCase(), ready: true, recipe: { trainer: 'flash-lm-train', dit_adapter_format: 'flash-dit-lora-v1' } })),
  }));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.includes(text))!;
  const enter = async (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<TrainingPanel />));
    await act(async () => button('Three songs').click());
    await act(async () => button('2 · trainingStepTrain').click());
    await pick(host, 'Training engine', 'ACE Music V1 Flash · HOT-Step');
    await act(async () => button('Generate new songs').click());
    await pick(host, 'ACE Music V1 Flash · HOT-Step', 'Q8');
    const holdout = host.querySelector<HTMLInputElement>('form input[aria-invalid="true"]')!;
    expect(holdout.value).toBe('3');
    expect(holdout.max).toBe('2');
    expect(host.textContent).toContain('Leave at least one matching song');
    await act(async () => host.querySelector<HTMLInputElement>('form input[type="checkbox"]')!.click());
    expect(button('trainingStart').disabled).toBe(true);
    await enter(holdout, '');
    expect(host.textContent).not.toContain('NaN');
    expect(button('trainingStart').disabled).toBe(true);
    await enter(holdout, '2');
    expect(button('trainingStart').disabled).toBe(false);
    await enter(host.querySelector<HTMLInputElement>('form details input:not([type])')!, 'pop');
    expect(holdout.max).toBe('1');
    expect(holdout.value).toBe('2');
    expect(button('trainingStart').disabled).toBe(true);
    await pick(host, 'LoRA target', 'DiT');
    expect(host.textContent).toContain('Gradient accumulation');
    expect(host.textContent).not.toContain('Held out');
    expect(button('trainingStart').disabled).toBe(true);
    await enter(host.querySelector<HTMLInputElement>('form details input:not([type])')!, 'rock');
    await act(async () => host.querySelector<HTMLInputElement>('form input[type="checkbox"]')!.click());
    expect(button('trainingStart').disabled).toBe(false);
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(host.querySelector<HTMLInputElement>('form input[type="checkbox"]')!.checked).toBe(false);
    expect(button('trainingStart').disabled).toBe(true);
    changed = true;
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(field(host, 'ACE Music V1 Flash · HOT-Step')?.value).toBe('BF16');
    expect(host.textContent).not.toContain('Gradient accumulation');
    expect(host.textContent).toContain('Held out');
    expect(button('trainingStart').disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['scheduled', 'other dataset', 'finished', 'unscheduled', 'no job'])('keeps YuE2 auto-start separate from Flash: %s', async mode => {
  const prepare = mode === 'no job' ? null : {
    dataset: mode === 'other dataset' ? 'other' : 'set', finished: mode === 'finished',
    train_after: mode !== 'unscheduled', stages: [], pending: [], failures: [], notices: [],
  };
  const state = {
    prepare, pack: [], pack_ready: false, card_trains: true, flash_trainer_ready: true,
    flash_limits: { max_seconds: 600, frames_per_second: 25, dit_min_frames: 8 },
    listen: { ready: true }, runs: [], recipe_defaults: {}, recipe_fields: [],
    datasets: [{ id: 'set', name: 'Test songs', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 120, style: 'pop', lyrics: 'Sing', lyrics_state: 'done', style_state: 'done',
    }] }],
  };
  const posts = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts(url, init.body ? JSON.parse(String(init.body)) : null);
      if (prepare && url === '/v1/training/prepare/train-after') prepare.train_after = false;
      return Response.json({});
    }
    return Response.json(url === '/v1/training' ? state : {
      engine: 'hotstep', profiles: [{ id: 'q8', label: 'Q8', ready: true, recipe: { trainer: 'flash-lm-train' } }],
    });
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.includes(text))!;
  const schedule = () => [...host.querySelectorAll('label')].find(label => label.textContent?.includes('trainingTrainWhenReady'));
  try {
    await act(async () => root.render(<TrainingPanel />));
    await act(async () => button('Test songs').click());
    if (mode === 'unscheduled') expect(schedule()?.textContent).toBe('YuE2: trainingTrainWhenReadyNeedsPack');
    await act(async () => button('2 · trainingStepTrain').click());
    expect(schedule()?.textContent).toBe(mode === 'scheduled' ? 'YuE2: trainingTrainWhenReady' : undefined);
    const flash = 'ACE Music V1 Flash · HOT-Step';
    await pick(host, 'Training engine', flash);
    expect(field(host, 'Training engine')?.value).toBe(flash);
    expect(posts).not.toHaveBeenCalled();
    if (mode === 'scheduled') {
      expect(schedule()?.textContent).toBe('YuE2: trainingTrainWhenReady');
      const checkbox = schedule()!.querySelector('input')!;
      expect(checkbox.checked).toBe(true);
      await act(async () => checkbox.click());
      expect(posts.mock.calls).toEqual([['/v1/training/prepare/train-after', { train: null }]]);
      expect(field(host, 'Training engine')?.value).toBe(flash);
    }
    expect(schedule()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('shows a failed preparation download and retries that job', async () => {
  const error = 'download the speech recogniser: Hugging Face is unreachable';
  const state = {
    pack: [], pack_ready: true, listen: { ready: true }, runs: [], recipe_defaults: {}, recipe_fields: [],
    datasets: [{ id: 'set', name: 'Test songs', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 10, lyrics_state: 'wanted', style_state: 'wanted',
    }] }],
    prepare: {
      dataset: 'set', finished: true, stages: [], pending: [], notices: [],
      failures: [{ item: '', step: 'job', error }],
    },
  };
  const retry = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/training/datasets/set/prepare') retry(JSON.parse(String(init?.body)));
    return Response.json(url === '/v1/training' ? { ...state, prepare: retry.mock.calls.length ? null : state.prepare } : {});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TrainingPanel />));
    const open = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Test songs'))!;
    await act(async () => open.click());
    const note = host.querySelector('[role="alert"]')!;
    expect(note.textContent).toContain('trainingJob_job: trainingStatus_failed');
    const details = [...note.querySelectorAll('button')].find(button => button.textContent === 'Details')!;
    await act(async () => details.click());
    expect(note.textContent).toContain(error);
    const retryButton = [...note.querySelectorAll('button')].find(button => button.textContent === 'trainingRetrySong')!;
    expect(retryButton.disabled).toBe(false);
    await act(async () => retryButton.click());
    expect(retry).toHaveBeenCalledWith({ lyrics: 'none', style: 'none', retry: true });
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('uses the selected recipe after revisiting songs (automatic start: %s)', async automatic => {
  const state = {
    pack: [], pack_ready: true, card_trains: true, listen: { ready: true }, runs: [],
    recipe_defaults: { preset: 'balanced', seed: 42 },
    recipe_fields: [{ key: 'preset', kind: 'choice', group: 'stop', choices: ['fast', 'balanced'] }],
    datasets: [{ id: 'set', name: 'Test songs', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 10, lyrics_state: 'done', style_state: 'done',
    }] }],
    prepare: automatic ? { dataset: 'set', finished: false, stages: [], pending: [], failures: [], notices: [] } : null,
  };
  const requests = new Map<string, unknown>();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.body) requests.set(url, JSON.parse(String(init.body)));
    return Response.json(url === '/v1/training' ? state : {});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const press = async (text: string) => {
    const target = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes(text));
    expect(target?.disabled).toBe(false);
    await act(async () => target!.click());
  };
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Test songs');
    await press('2 · trainingStepTrain');
    await pick(host, 'trainingField_preset', 'trainingChoice_fast');
    await press('1 · trainingStepSongs');
    const recipe = { preset: 'fast', seed: 42 };
    if (automatic) {
      const label = Array.from(host.querySelectorAll('label')).find(node => node.textContent?.includes('trainingTrainWhenReady'));
      await act(async () => label!.querySelector('input')!.click());
      expect(requests.get('/v1/training/prepare/train-after')).toEqual({ train: { name: 'Test songs', recipe } });
    } else {
      await press('2 · trainingStepTrain');
      expect(field(host, 'trainingField_preset')?.value).toBe('trainingChoice_fast');
      await press('trainingStart');
      expect(requests.get('/v1/training/runs')).toEqual({ dataset_id: 'set', name: 'Test songs', recipe });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['manual', 'automatic', 'legacy', 'fixed', 'cancel'])('scopes memory settings and checks planner timing: %s', async mode => {
  const automatic = mode === 'automatic' || mode === 'cancel';
  const tape = { key: 'low_vram', kind: 'toggle', group: 'stop' };
  const tuned = [{ field: 'preset', values: ['tuned'] }];
  const state = {
    pack: [], pack_ready: true, separator_ready: true, card_trains: true, listen: { ready: true }, runs: [],
    recipe_defaults: { preset: 'balanced', lyric_timing: true, cursor_weight: 0.08, low_vram: false, ar_crop_frames: 0 },
    recipe_fields: [
      { key: 'preset', kind: 'choice', group: 'stop', choices: ['balanced', 'tuned'] },
      { key: 'lyric_timing', kind: 'toggle', group: 'lyrics', shown_when: tuned },
      { key: 'cursor_weight', kind: 'number', group: 'lyrics', shown_when: tuned },
    ],
    trainers: [
      { id: 'old', label: 'Original', installed: true },
      { id: 'new', label: 'Current', installed: true, memory_recipe_fields: [
        tape, tape, { key: 'ar_crop_frames', kind: 'integer', group: 'window', min: 0, max: 15000, step: 500, shown_when: tuned },
      ], recipe_presets: [{ id: 'short', label: { en: 'Short window' }, values: { preset: 'tuned', ar_crop_frames: 500 } }] },
    ],
    training_bases: [{ id: 'stock', label: 'Stock', installed: true }],
    datasets: [{ id: 'set', name: 'Test songs', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 10, lyrics_state: 'done', style_state: 'done',
    }] }],
    prepare: automatic ? { dataset: 'set', finished: false, train_after: mode === 'cancel', stages: [], pending: [], failures: [], notices: [] } : null,
  };
  const posts = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posts(url, JSON.parse(String(init.body)));
    return Response.json(url === '/v1/training' ? state : {});
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find(node => node.textContent?.includes(text))!;
  const press = async (text: string) => {
    expect(button(text)?.disabled).toBe(false);
    await act(async () => button(text).click());
  };
  const input = (key: string) => [...host.querySelectorAll('label')].find(label => label.textContent?.includes(key))?.querySelector('input');
  const enter = async (key: string, value: string) => act(async () => {
    const control = input(key)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Test songs');
    await press('2 · trainingStepTrain');
    expect(input('trainingField_low_vram')).toBeUndefined();
    await pick(host, 'trainingTrainer', 'Current');
    await press('trainingAdvanced');
    expect(input('trainingField_ar_crop_frames')).toBeUndefined();
    expect(host.textContent?.match(/trainingField_low_vram/g)).toHaveLength(1);
    await act(async () => input('trainingField_low_vram')!.click());
    await press('Short window');
    expect(input('trainingField_ar_crop_frames')?.value).toBe('500');
    const resets = () => [...host.querySelectorAll('button')].filter(node => node.textContent === 'trainingResetRecipe');
    expect(resets()).toHaveLength(1);
    await press('trainingAdvanced');
    expect(input('trainingField_ar_crop_frames')).toBeUndefined();
    expect(resets()).toHaveLength(1);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('trainingPlannerTimingConflict');
    await press('trainingResetRecipe');
    expect(resets()).toHaveLength(0);
    expect(host.textContent).not.toContain('trainingPlannerTimingConflict');
    expect(field(host, 'trainingField_preset')?.value).toBe('trainingChoice_balanced');
    expect(input('trainingField_low_vram')?.checked).toBe(false);
    await press('trainingAdvanced');
    await pick(host, 'trainingField_preset', 'trainingChoice_tuned');
    expect(input('trainingField_ar_crop_frames')?.value).toBe('0');
    expect(input('trainingField_ar_crop_frames')?.max).toBe('15000');
    await act(async () => input('trainingField_low_vram')!.click());
    await enter('trainingField_ar_crop_frames', '1234');
    expect(host.textContent).toContain('trainingPlannerTimingConflict');
    expect(button('trainingStart').disabled).toBe(true);
    await pick(host, 'trainingTrainer', 'Original');
    expect(input('trainingField_low_vram')).toBeUndefined();
    expect(field(host, 'trainingField_preset')?.value).toBe('trainingChoice_balanced');
    if (mode === 'legacy') {
      await press('trainingStart');
      expect(posts).toHaveBeenCalledWith('/v1/training/runs', {
        dataset_id: 'set', name: 'Test songs', trainer_id: 'old', base_id: 'stock',
        recipe: { preset: 'balanced', lyric_timing: true, cursor_weight: 0.08 },
      });
      return;
    }
    await pick(host, 'trainingTrainer', 'Current');
    expect(input('trainingField_ar_crop_frames')?.value).toBe('1234');
    expect(input('trainingField_low_vram')?.checked).toBe(true);
    if (automatic) {
      await press('trainingBackSongs');
      expect(host.textContent).toContain('trainingPlannerTimingConflict');
      const schedule = input('trainingTrainWhenReady')!;
      expect(schedule.closest('label')?.textContent).toBe('YuE2: trainingTrainWhenReady');
      expect(schedule.disabled).toBe(mode !== 'cancel');
      await act(async () => schedule.click());
      if (mode === 'cancel') {
        expect(posts).toHaveBeenCalledWith('/v1/training/prepare/train-after', { train: null });
        return;
      }
      expect(posts).not.toHaveBeenCalled();
      await press('2 · trainingStepTrain');
      await press('trainingAdvanced');
      await act(async () => input('trainingField_lyric_timing')!.click());
    } else if (mode === 'fixed') {
      await pick(host, 'trainingField_preset', 'trainingChoice_balanced');
    } else {
      await enter('trainingField_cursor_weight', '0');
    }
    expect(host.textContent).not.toContain('trainingPlannerTimingConflict');
    const train = { name: 'Test songs', trainer_id: 'new', base_id: 'stock', recipe: {
      preset: mode === 'fixed' ? 'balanced' : 'tuned', low_vram: true, ar_crop_frames: mode === 'fixed' ? 0 : 1234,
      lyric_timing: !automatic, cursor_weight: mode === 'manual' ? 0 : 0.08,
    } };
    if (automatic) {
      await press('trainingBackSongs');
      await act(async () => input('trainingTrainWhenReady')!.click());
      expect(posts).toHaveBeenCalledWith('/v1/training/prepare/train-after', { train });
    } else {
      await press('trainingStart');
      expect(posts).toHaveBeenCalledWith('/v1/training/runs', { dataset_id: 'set', ...train });
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('refreshes signed trainer settings without sending them to a legacy trainer (legacy: %s)', async legacy => {
  const schema = {
    schema: 1, id: 'joint-extra', revision: 'first',
    fields: [{ key: 'capture_stats', kind: 'toggle', label: { en: 'Capture statistics' }, default: false }],
  };
  const trainers = [
    { id: 'music-train-bundled', label: 'Bundled trainer', installed: true },
    { id: 'catalogue-joint', label: 'Signed trainer', installed: false, recipe_schema: schema },
  ];
  const state = {
    pack: [], pack_ready: true, card_trains: true, listen: { ready: true }, runs: [], trainers,
    recipe_defaults: { preset: 'balanced', seed: 42 }, recipe_fields: [],
    training_bases: [{ id: 'stock', label: 'Stock', installed: true }],
    datasets: [{ id: 'set', name: 'Test songs', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 10, lyrics_state: 'done', style_state: 'done',
    }] }],
  };
  const requests = new Map<string, unknown>();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') requests.set(url, init.body ? JSON.parse(String(init.body)) : null);
    if (url === '/v1/training/bases/stock/install?trainer_id=catalogue-joint') trainers[1].installed = true;
    return Response.json(url === '/v1/training' ? state : {});
  });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Capture statistics"]');
  const press = async (text: string) => {
    const button = [...host.querySelectorAll('button')].find(node => node.textContent?.includes(text));
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Test songs');
    await press('2 · trainingStepTrain');
    expect(toggle()).toBeNull();
    await pick(host, 'trainingTrainer', 'Signed trainer');
    await press('trainingDownload · Signed trainer');
    expect(requests.has('/v1/training/bases/stock/install?trainer_id=catalogue-joint')).toBe(true);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle()!.click());
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    schema.revision = 'refreshed';
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await act(async () => toggle()!.click());
    if (legacy) {
      await pick(host, 'trainingTrainer', 'Bundled trainer');
      expect(toggle()).toBeNull();
    }
    await press('trainingStart');
    const extension = { schema: 1, id: 'joint-extra', revision: 'refreshed', values: { capture_stats: true } };
    expect(requests.get('/v1/training/runs')).toEqual({
      dataset_id: 'set', name: 'Test songs', base_id: 'stock', trainer_id: legacy ? 'music-train-bundled' : 'catalogue-joint',
      recipe: { preset: 'balanced', seed: 42, ...(legacy ? {} : { extension }) },
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('displays Burn training progress and offers to retry the installation of a voice that was not installed after Stop', async () => {
  const run = {
    id: 'burn-run', engine: 'rvc-burn', dataset_id: 'voice-set', dataset_name: 'Isolated vocals',
    name: 'My voice', trigger: '', status: 'running', stage: 'rvc-burn', stages: ['rvc-burn'],
    recipe: { preset: 'rvc-burn', steps: 12 },
    steps: [{ step: 2, loss: 48.5 }], checkpoints: [], installed: [],
    rvc_best_checkpoint: { step: 1, mel: 48.5 }, rvc_checkpoint_ready: false, rvc_voice_id: null as string | null,
    install_error: null as { code: string; error: string } | null,
  };
  const state = {
    pack: [], pack_ready: false, card_trains: true, listen: { ready: true }, recipe_defaults: {}, recipe_fields: [],
    datasets: [{ id: 'voice-set', name: 'Isolated vocals', trigger: '', items: [] }],
    runs: [run],
  };
  const actions: string[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      actions.push(url);
      if (url.endsWith('/cancel')) {
        run.status = 'cancelled';
        run.stage = '';
        run.rvc_checkpoint_ready = true;
        run.install_error = { code: 'voice_install_failed', error: 'disk is full' };
        return Response.json({ cancelled: true });
      }
      if (url.endsWith('/install')) {
        run.rvc_voice_id = 'installed-voice';
        run.install_error = null;
        return Response.json({ id: run.rvc_voice_id });
      }
    }
    return Response.json(url === '/v1/training' ? state : {});
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.includes(text));
  const press = async (text: string) => {
    const target = button(text);
    expect(target?.disabled).toBe(false);
    await act(async () => target!.click());
  };
  try {
    const client = new QueryClient();
    await act(async () => root.render(<QueryClientProvider client={client}><TrainingPanel /></QueryClientProvider>));
    await press('Isolated vocals');
    expect(host.textContent).toContain('trainingStep 2');
    expect(host.textContent).toContain('Mel 48.500');
    await press('trainingStop');
    expect(actions).toContain('/v1/training/runs/burn-run/cancel');
    expect(host.textContent).toContain('trainingStatus_cancelled');
    expect(host.textContent).toContain('Mel 48.500');
    expect(host.textContent).toContain('The voice is trained but was not installed: disk is full.');
    await press('Retry the installation');
    expect(actions).toContain('/v1/training/rvc-burn/burn-run/install');
    expect(host.textContent).toContain('Voice “My voice” is ready');
    expect(button('Retry the installation')).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('searches across dataset pages and returns to page one when the query changes', async () => {
  const items = Array.from({ length: 60 }, (_, index) => ({
    id: `item-${index + 1}`, title: `Recording ${index + 1}`, source: `item-${index + 1}.wav`,
    seconds: 12, lyrics: index === 53 ? 'Midnight chorus' : '', lyrics_state: 'done',
    style: index === 58 ? 'Bossa nova' : 'Ready', style_state: 'done',
  }));
  const state = { runs: [], datasets: [{ id: 'set', name: 'Paged dataset', items }],
    recipe_defaults: {}, recipe_fields: [], pack: [], listen: { ready: true } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async () => Response.json(state));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TrainingPanel />));
    const shortcut = () => new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
    expect(window.dispatchEvent(shortcut())).toBe(true);
    const open = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Paged dataset'))!;
    await act(async () => open.click());
    expect(host.textContent).toContain('1–25 / 60');
    expect(host.textContent).not.toContain('Recording 26');
    const next = () => act(async () => host.querySelector<HTMLButtonElement>('[aria-label="trainingNextPage"]')!.click());
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const typeQuery = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(window.dispatchEvent(shortcut())).toBe(false);
    expect(document.activeElement).toBe(search);
    await next();
    await typeQuery('Recording');
    expect(host.textContent).toContain('1–25 / 60');
    await typeQuery(' RECORDING 47 ');
    expect(host.textContent).toContain('Recording 47');
    expect(host.textContent).not.toContain('Recording 25');
    await typeQuery('MIDNIGHT');
    expect(host.textContent).toContain('Recording 54');
    await typeQuery('bossa');
    expect(host.textContent).toContain('Recording 59');
    await typeQuery('no such recording');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('No results found');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click());
    expect(search.value).toBe('');
    expect(host.textContent).toContain('1–25 / 60');
    expect(host.textContent).toContain('Recording 25');
    await next();
    await next();
    expect(host.textContent).toContain('51–60 / 60');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([undefined, 'ruach-rs-tw-2.0x0.75', 'gguf:YuE2-RS-FTW-4.6B-Q8_0.gguf', 'ruach-rs-ftw-4.6b'])('starts the trainer with training base %s', async base => {
  const native = Boolean(base?.toLowerCase().includes('ftw'));
  const state = {
    pack: [], pack_ready: true, trainer_weights_ready: true, training_shared_weights_ready: true,
    training_bases: base ? [{ id: 'stock', label: 'Stock', bytes: 300, installed: false },
      { id: base, label: 'Ruach', bytes: 400, installed: true, requires_native_bases: native }] : undefined,
    card_trains: true, listen: { ready: true }, runs: [],
    recipe_defaults: { preset: 'balanced', seed: 42 }, recipe_fields: [],
    trainers: [
      { id: 'music-train-bundled', label: 'Bundled', version: 'original', installed: true, bytes: 500 },
      ...(native ? [{ id: 'next', label: 'Native', version: 'new', installed: true, bytes: 500, supports_native_bases: true }] : []),
    ],
    datasets: [{ id: 'set', name: 'Test vocals', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 12, lyrics_state: 'done', style_state: 'done',
    }] }],
  };
  const start = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/training/runs' && init?.method === 'POST') start(JSON.parse(String(init.body)));
    return Response.json(url === '/v1/training' ? state : { id: 'run' });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const press = async (text: string) => {
    const target = [...host.querySelectorAll('button')].find(button => button.textContent?.includes(text))!;
    expect(target.disabled).toBe(false);
    await act(async () => target.click());
  };
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Test vocals');
    await press('2 · trainingStepTrain');
    if (native) {
      expect(field(host, 'trainingBase')).toBeNull();
      await pick(host, 'trainingTrainer', 'Native');
    }
    if (base) {
      await pick(host, 'trainingBase', 'Ruach');
      await press('trainingBackSongs');
      await press('2 · trainingStepTrain');
      expect(field(host, 'trainingBase')?.value).toBe('Ruach');
    }
    await press('trainingStart');
    expect(start).toHaveBeenCalledWith({ dataset_id: 'set', name: 'Test vocals', recipe: state.recipe_defaults,
      ...(native ? { trainer_id: 'next' } : {}),
      ...(base ? { base_id: base } : {}) });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it('installs and starts the selected 5.5 trainer when only stock is compatible', async () => {
  const retained = { id: 'music-train-5.5', label: 'HOT-Step 5.5', installed: false, bytes: 500 };
  const state = {
    pack: [], pack_ready: true, trainer_weights_ready: true, training_shared_weights_ready: true,
    card_trains: true, listen: { ready: true }, runs: [], recipe_defaults: {}, recipe_fields: [],
    trainers: [{ id: 'music-train-bundled', label: 'Current', installed: true, supports_native_bases: true }, retained],
    training_bases: [{ id: 'stock', label: 'Stock', installed: true },
      { id: 'ruach-rs-ftw-4.6b', label: 'FTW', installed: true, requires_native_bases: true }],
    datasets: [{ id: 'set', name: 'Training vocals', items: [
      { id: 'track', source: 'track.wav', title: 'Track', seconds: 12, lyrics_state: 'done', style_state: 'done' },
    ] }],
  };
  const posts: string[] = [];
  const start = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(url);
      if (url === '/v1/training/bases/stock/install?trainer_id=music-train-5.5') retained.installed = true;
      if (url === '/v1/training/runs') start(JSON.parse(String(init.body)));
    }
    return Response.json(url === '/v1/training' ? state : { started: true });
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (text: string) => [...host.querySelectorAll('button')].find(el => el.textContent?.includes(text));
  const press = async (text: string) => {
    expect(button(text)?.disabled).toBe(false);
    await act(async () => button(text)!.click());
  };
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Training vocals');
    await press('2 · trainingStepTrain');
    await pick(host, 'trainingBase', 'FTW');
    await pick(host, 'trainingTrainer', retained.label);
    expect(field(host, 'trainingBase')).toBeNull();
    expect(button('trainingStart')?.disabled).not.toBe(false);
    await press('trainingDownload');
    expect(posts).toEqual(['/v1/training/bases/stock/install?trainer_id=music-train-5.5']);
    await press('trainingStart');
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ trainer_id: retained.id, base_id: 'stock' }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['sa3', 'heartmula'])('starts %s training with its native defaults', async target => {
  const endpoint = `/v1/training/hotstep-${target}`;
  const state = {
    pack: [], pack_ready: false, card_trains: false, listen: { ready: true }, runs: [],
    recipe_defaults: { preset: 'balanced', seed: 42 }, recipe_fields: [],
    datasets: [{ id: 'instrumental-set', name: 'Instrumentals', items: [{
      id: 'track', source: 'track.wav', title: 'Track', seconds: 4, lyrics_state: 'instrumental',
      style_state: 'done', instrumental: target === 'sa3', style: 'Steady piano', lyrics: target === 'heartmula' ? 'We rise with the morning light' : '',
    }] }],
  };
  const start = vi.fn();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/v1/training') return Response.json(state);
    if (url === endpoint && init?.method === 'POST') {
      start(JSON.parse(String(init.body)));
      return Response.json({ id: 'run' });
    }
    if (url === endpoint) return Response.json({
      cuda: true, installable: true, ready: true, installing: false, missing_bytes: 0, missing: [],
    });
    return Response.json({});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const press = async (text: string) => {
    const button = [...host.querySelectorAll('button')].find(item => item.textContent?.includes(text));
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<TrainingPanel />));
    await press('Instrumentals');
    await press('2 · trainingStepTrain');
    const engine = field(host, 'Training engine');
    expect(engine?.value).toBe('YuE2');
    await act(async () => engine!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Training engine"] [role="option"]')];
    expect(options.map(node => node.textContent)).toEqual(['YuE2', 'ACE Music V1 Flash · HOT-Step', 'HeartMuLa 3B · HOT-Step', 'Stable Audio 3 Medium · HOT-Step']);
    await act(async () => options
      .find(node => node.textContent === (target === 'sa3' ? 'Stable Audio 3 Medium · HOT-Step' : 'HeartMuLa 3B · HOT-Step'))!.click());
    await press('trainingStart');
    expect(start).toHaveBeenCalledWith({
      dataset_id: 'instrumental-set', name: 'Instrumentals',
      settings: { steps: 200, rank: 8, alpha: 8, learning_rate: 0.0001, duration_seconds: 30, seed: 42 },
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
