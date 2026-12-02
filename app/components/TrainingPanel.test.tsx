import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TrainingPanel } from './TrainingPanel';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, songCount: String, language: 'en' }),
}));

const field = (host: HTMLElement, label: string) => host.querySelector<HTMLInputElement>(`input[role="combobox"][aria-label="${label}"]`);
const pick = async (host: HTMLElement, label: string, option: string) => {
  await act(async () => field(host, label)!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>(`[role="listbox"][aria-label="${label}"] [role="option"]`)].find(node => node.textContent === option)!.click());
};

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

it('shows a second page of a long dataset without changing which songs it contains', async () => {
  const items = Array.from({ length: 26 }, (_, index) => ({
    id: `item-${index + 1}`, title: `Recording ${index + 1}`, source: `item-${index + 1}.wav`,
    seconds: 12, lyrics_state: 'done', style_state: 'done', style: 'Ready',
  }));
  const state = { runs: [], datasets: [{ id: 'set', name: 'Paged dataset', items }],
    recipe_defaults: {}, recipe_fields: [], pack: [], listen: { ready: true } };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async () => Response.json(state));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TrainingPanel />));
    const open = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Paged dataset'))!;
    await act(async () => open.click());
    expect(host.textContent).toContain('1–25 / 26');
    expect(host.textContent).not.toContain('Recording 26');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="trainingNextPage"]')!.click());
    expect(host.textContent).toContain('26–26 / 26');
    expect(host.textContent).toContain('Recording 26');
    expect(host.textContent).not.toContain('Recording 25');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="trainingPreviousPage"]')!.click());
    expect(host.textContent).toContain('Recording 25');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

describe('dataset list display mode', () => {
  const host = document.createElement('div');
  let root: ReturnType<typeof createRoot>;
  const showAllLabel = 'Show all recordings on one page';
  const showByPagesLabel = 'Browse by page';
  const button = (label: string) => [...host.querySelectorAll('button')]
    .find(button => button.textContent?.trim() === label);
  const navigation = () => host.querySelector('nav[aria-label="trainingDatasets"]');
  const recordings = () => [...host.querySelectorAll('button[aria-expanded] span.block.truncate.text-sm')]
    .map(title => title.textContent);
  const titles = (count: number) => Array.from({ length: count }, (_, index) => `Recording ${index + 1}`);
  const openDataset = async (count: number) => {
    const items = titles(count).map((title, index) => ({
      id: `item-${index + 1}`, title, source: `item-${index + 1}.wav`,
      seconds: 12, lyrics_state: 'done', style_state: 'done', style: 'Ready',
    }));
    const state = { runs: [], datasets: [{ id: 'set', name: 'Paged dataset', items }],
      recipe_defaults: {}, recipe_fields: [], pack: [], listen: { ready: true } };
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', async () => Response.json(state));
    root = createRoot(host);
    await act(async () => root.render(<TrainingPanel />));
    const open = [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Paged dataset'))!;
    await act(async () => open.click());
  };

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it('starts with the first page and offers to show all recordings', async () => {
    await openDataset(26);
    expect(recordings()).toEqual(titles(25));
    expect(navigation()?.textContent).toBe('1–25 / 26');
    expect(button(showAllLabel)).toBeDefined();
  });

  it('puts every recording in the DOM and closes the expanded row in all-recordings mode', async () => {
    await openDataset(26);
    const firstRecording = [...host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
      .find(button => button.textContent?.includes('Recording 1Ready'))!;
    await act(async () => firstRecording.click());
    expect(firstRecording.getAttribute('aria-expanded')).toBe('true');
    await act(async () => button(showAllLabel)!.click());
    expect(recordings()).toEqual(titles(26));
    expect(firstRecording.getAttribute('aria-expanded')).toBe('false');
    expect(navigation()).toBeNull();
    expect(host.textContent).not.toContain('/ 26');
    expect(button(showByPagesLabel)).toBeDefined();
  });

  it('restores pagination when leaving all-recordings mode', async () => {
    await openDataset(26);
    await act(async () => button(showAllLabel)!.click());
    await act(async () => button(showByPagesLabel)!.click());
    expect(navigation()?.textContent).toBe('1–25 / 26');
    expect(recordings()).toEqual(titles(25));
  });

  it('does not offer a display mode switch when all recordings fit on one page', async () => {
    await openDataset(25);
    expect(recordings()).toEqual(titles(25));
    expect(navigation()).toBeNull();
    expect(button(showAllLabel)).toBeUndefined();
    expect(button(showByPagesLabel)).toBeUndefined();
  });
});

it.each([undefined, 'ruach-rs-tw-2.0x0.75'])('starts the trainer with training base %s', async base => {
  const state = {
    pack: [], pack_ready: true, trainer_weights_ready: true, training_shared_weights_ready: true,
    training_bases: base ? [{ id: 'stock', label: 'Stock', bytes: 300, installed: false },
      { id: base, label: 'Ruach', bytes: 400, installed: true }] : undefined,
    card_trains: true, listen: { ready: true }, runs: [],
    recipe_defaults: { preset: 'balanced', seed: 42 }, recipe_fields: [],
    trainers: [{ id: 'music-train-bundled', label: 'Bundled', version: 'original', installed: true, bytes: 500 }],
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
    if (base) {
      await pick(host, 'trainingBase', 'Ruach');
      await press('trainingBackSongs');
      await press('2 · trainingStepTrain');
      expect(field(host, 'trainingBase')?.value).toBe('Ruach');
    }
    await press('trainingStart');
    expect(start).toHaveBeenCalledWith({ dataset_id: 'set', name: 'Test vocals', recipe: state.recipe_defaults,
      ...(base ? { base_id: base } : {}) });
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
    expect(options.map(node => node.textContent)).toEqual(['YuE2', 'HeartMuLa 3B · HOT-Step', 'Stable Audio 3 Medium · HOT-Step']);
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
