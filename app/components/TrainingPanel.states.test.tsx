import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { TrainingPanel } from './TrainingPanel';
import { activeTrainingStrings } from '../i18n/activeTraining';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, songCount: String, language: 'en' }),
}));

const baseState = {
  pack: [], pack_ready: false, card_trains: true, listen: { ready: true }, runs: [] as unknown[],
  recipe_defaults: {}, recipe_fields: [],
  datasets: [{ id: 'set', name: 'Test songs', items: [{
    id: 'track', source: 'track.wav', title: 'Track', seconds: 10, lyrics_state: 'done', style_state: 'done',
  }] }],
};

async function mountTraining(state: Record<string, unknown> | (() => Response), extra: (url: string) => Response | undefined = () => undefined) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const answered = extra(url);
    if (answered) return answered;
    if (url === '/v1/training') return typeof state === 'function' ? state() : Response.json(state);
    return Response.json({});
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const press = async (text: string) => {
    const target = [...host.querySelectorAll('button')].find(button => button.textContent?.includes(text));
    expect(target, `a button "${text}"`).toBeDefined();
    await act(async () => target!.click());
  };
  const unmount = async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  };
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><TrainingPanel /></QueryClientProvider>));
  return { host, press, calls, unmount };
}

const couldNotOpen = (host: HTMLElement) => [...host.querySelectorAll('[role="alert"]')].filter(note => note.textContent?.includes('Could not open training.'));

it('shows a skeleton, not an offline note, until the service answers', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined));
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<TrainingPanel />));
    expect(host.querySelector('[aria-hidden="true"].space-y-3')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toBe('');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('says training could not be opened, with Retry that opens it', async () => {
  let up = false;
  const { host, press, unmount } = await mountTraining(() => (up ? Response.json(baseState) : new Response('down', { status: 503 })));
  try {
    expect(couldNotOpen(host)).toHaveLength(1);
    expect(host.querySelector('[aria-hidden="true"].space-y-3')).toBeNull();
    up = true;
    await press('Retry');
    expect(couldNotOpen(host)).toHaveLength(0);
    expect(host.textContent).toContain('Test songs');
  } finally {
    await unmount();
  }
});

it('keeps the loaded screen and offers Retry when a later read fails', async () => {
  let up = true;
  const failed = { dataset: 'set', finished: true, stages: [], pending: [], notices: [], failures: [{ item: '', step: 'job', error: 'boom' }] };
  const { host, press, unmount } = await mountTraining(
    () => (up ? Response.json({ ...baseState, prepare: failed }) : new Response('down', { status: 503 })),
  );
  try {
    await press('Test songs');
    up = false;
    await press('trainingRetrySong');
    expect(couldNotOpen(host)).toHaveLength(1);
    expect(host.textContent).toContain('Test songs');
    up = true;
    await press('Retry');
    expect(couldNotOpen(host)).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it('tells that a download of the components was cancelled, in a notice and not as an error', async () => {
  const { host, press, unmount } = await mountTraining({ ...baseState, download: { done: true, error: 'cancelled', downloaded_bytes: 1, total_bytes: 2 } });
  try {
    await press('Test songs');
    await press('2 · trainingStepTrain');
    expect(host.textContent).toContain('Download cancelled.');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await unmount();
  }
});

it('opens the folder of the own base through its own route, and says when that fails', async () => {
  let refuse = false;
  const { host, press, calls, unmount } = await mountTraining({
    ...baseState, pack_ready: true, training_own_base_folder: '/models/own',
    training_bases: [{ id: 'stock', label: 'Stock', bytes: 1, installed: true }, { id: 'own:base.safetensors', label: 'base', bytes: 1, installed: true }],
  }, url => (url === '/v1/training/own-base/reveal' && refuse ? new Response('no explorer', { status: 500 }) : undefined));
  try {
    await press('Test songs');
    await press('2 · trainingStepTrain');
    expect(host.textContent).not.toContain('/models/own');
    await press('Open folder');
    expect(calls.filter(call => call.url === '/v1/training/own-base/reveal').map(call => call.init?.method)).toEqual(['POST']);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    refuse = true;
    await press('Open folder');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not open the folder.');
  } finally {
    await unmount();
  }
});

it.each([
  ['driver', true],
  ['architecture', false],
])('offers the driver page only when the card needs %s', async (needs, link) => {
  const { host, press, unmount } = await mountTraining({ ...baseState, card_trains: false, card_needs: needs, trainer_driver: '580' });
  try {
    await press('Test songs');
    await press('2 · trainingStepTrain');
    const driver = [...host.querySelectorAll('a')].find(anchor => anchor.textContent === 'Download driver');
    expect(Boolean(driver)).toBe(link);
    if (driver) {
      expect(driver.getAttribute('href')).toBe('https://www.nvidia.com/Download/index.aspx');
      expect(driver.getAttribute('rel')).toContain('noopener');
      expect(host.textContent).toContain('Training needs NVIDIA driver 580 or newer.');
    }
  } finally {
    await unmount();
  }
});

it('folds the log of a run under a Disclosure', async () => {
  const run = {
    id: 'run', engine: 'yue2', dataset_id: 'set', dataset_name: 'Test songs', name: 'Run', trigger: '', status: 'failed', stage: '',
    stages: [], recipe: {}, steps: [], checkpoints: [], installed: [], error: 'stopped', log: ['first line', 'second line'],
  };
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [run] });
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    const fold = host.querySelector('details');
    expect(fold?.querySelector('summary')?.textContent).toContain('trainingLog');
    expect(fold?.textContent).toContain('first line');
    expect(fold?.open).toBe(false);
  } finally {
    await unmount();
  }
});

const stoppedRun = {
  id: 'run', engine: 'yue2', dataset_id: 'set', dataset_name: 'Test songs', name: 'Run', trigger: '', status: 'failed',
  stage: 'prepare', stages: ['prepare'], recipe: {}, steps: [], checkpoints: [], installed: [], error: 'prepare stopped (exit code: 1)',
};
const tooLong = 'YuE2 native preparation: every track exceeds the YuE2 context; none can train';
const writeFailure = 'YuE2 native preparation: cannot write dataset manifest: C:/private/songs.json';

it.each([
  [tooLong, 'Shorten them or split them'],
  [writeFailure, 'Check write permissions and free disk space'],
])('explains native yue2-cpp preparation failures: %s', async (reason, hint) => {
  const { host, press, unmount } = await mountTraining({
    ...baseState, runs: [{ ...stoppedRun, engine: 'yue2-cpp', log: [reason] }],
  });
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(hint);
  } finally {
    await unmount();
  }
});

const interrupted = {
  id: 'paused', engine: 'yue2-cpp', dataset_id: 'set', dataset_name: 'Test songs', name: 'Paused run',
  status: 'interrupted', stage: 'train', stages: ['train'], recipe: { steps: 80 }, steps: [], checkpoints: [], installed: [],
};
const resumable = { ...interrupted, resume_step: 20, checkpoints: [20] };
const failed = { ...interrupted, status: 'failed', error: 'CUDA out of memory' };
const retryReady = { ...failed, low_vram_retry_ready: true };

it.each([failed, { ...failed, low_vram_retry_ready: false }, { ...interrupted, low_vram_retry_ready: true }])(
  'hides the VRAM retry without a server-approved failure: %j', async run => {
    const { host, press, unmount } = await mountTraining({ ...baseState, runs: [run] });
    try {
      await press('Test songs');
      await press('3 · trainingStepResult');
      const result = host.querySelector('#training-run-paused');
      expect(result).not.toBeNull();
      expect(result?.textContent).not.toContain(activeTrainingStrings.en.retryLowVram);
    } finally {
      await unmount();
    }
  },
);

it('blocks VRAM retry while busy and posts only the explicit choice once when free', async () => {
  let active: string | null = 'other';
  let run = retryReady;
  const { host, press, calls, unmount } = await mountTraining(() => Response.json({ ...baseState, active, runs: [run] }));
  const posts = () => calls.filter(call => call.init?.method === 'POST');
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    const button = [...host.querySelectorAll('button')].find(entry => entry.textContent === activeTrainingStrings.en.retryLowVram)!;
    expect(host.textContent).toContain(activeTrainingStrings.en.retryLowVramHint);
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    active = null;
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(button.disabled).toBe(false);
    expect(posts()).toHaveLength(0);
    run = { ...retryReady, status: 'running', error: '', low_vram_retry_ready: false };
    await act(async () => { button.click(); button.click(); });
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe('/v1/training/runs/paused/continue');
    expect(JSON.parse(String(posts()[0].init?.body))).toEqual({ retry_low_vram: true });
    expect(host.textContent).toContain('trainingStatus_running');
    expect(host.textContent).not.toContain(activeTrainingStrings.en.retryLowVram);
  } finally {
    await unmount();
  }
});

it('clears the rejected VRAM retry error when the next explicit retry succeeds', async () => {
  let run = retryReady;
  const { host, press, calls, unmount } = await mountTraining(
    () => Response.json({ ...baseState, runs: [run] }),
    url => url.endsWith('/continue') && run === retryReady
      ? Response.json({ error: 'Training is busy' }, { status: 409 }) : undefined,
  );
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    await press(activeTrainingStrings.en.retryLowVram);
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(1);
    expect(host.textContent).toContain('Training is busy');
    run = { ...retryReady, status: 'running', error: '', low_vram_retry_ready: false };
    await press(activeTrainingStrings.en.retryLowVram);
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(2);
    expect(host.textContent).toContain('trainingStatus_running');
    expect(host.textContent).not.toContain('Training is busy');
  } finally {
    await unmount();
  }
});

const flashRecording = {
  ...interrupted, id: 'flash', engine: 'hotstep', recipe: { preset: 'hotstep-flash', steps: 80 },
  stage: 'flash-lm-train', stages: ['flash-corpus', 'flash-lm-train'], flash_settings: { source: 'recordings' },
};
const activeRun = { ...interrupted, id: 'live', dataset_id: 'a', dataset_name: 'Songs A', name: 'Live run', status: 'running' };
const twoSets = {
  ...baseState, active: activeRun.id, runs: [resumable, activeRun],
  datasets: [{ ...baseState.datasets[0], id: 'a', name: 'Songs A' }, ...baseState.datasets],
};

async function tryBusyContinuation(host: HTMLElement, press: (text: string) => Promise<void>) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="trainingContinueTo"]')!;
  const button = [...host.querySelectorAll('button')].find(entry => entry.textContent === 'trainingContinue');
  expect(button?.disabled).toBe(true);
  expect(host.textContent).toContain('Wait for the current training run or preparation');
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await press('trainingContinue');
}

it.each(['lm', 'dit'])('opens the exact interrupted Flash %s recording run after restart and continues only on request', async profile => {
  const stage = 'flash-' + profile + '-train';
  const run = { ...flashRecording, stage, stages: ['flash-corpus', stage], resume_step: 20, steps: [{ step: 24, loss: 1 }] };
  const { host, press, calls, unmount } = await mountTraining({ ...baseState, runs: [run, interrupted] });
  try {
    expect(host.textContent).toContain('After a restart');
    expect(host.querySelector('#training-run-flash')).toBeNull();
    await press('Open result');
    expect(document.activeElement?.id).toBe('training-run-flash');
    expect(document.activeElement?.textContent).toContain(profile === 'lm' ? 'HOT-Step LM' : 'HOT-Step DiT');
    expect(document.activeElement?.querySelector('input')?.placeholder).toBe('80');
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
    await press('trainingContinue');
    const posts = calls.filter(call => call.init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/v1/training/runs/flash/continue');
    expect(JSON.parse(String(posts[0].init?.body))).toEqual({ steps: 80 });
  } finally {
    await unmount();
  }
});

it('explains why interrupted Flash recordings cannot resume without a checkpoint', async () => {
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [{ ...flashRecording, resume_refused: 'no_checkpoint' }] });
  try {
    expect(host.textContent).not.toContain('After a restart');
    await press('Open result');
    expect(host.textContent).toContain('trainingResume_no_checkpoint');
    expect(host.textContent).not.toContain('trainingContinue');
  } finally {
    await unmount();
  }
});

const pausedFlash = {
  ...flashRecording, name: 'Flash run', status: 'cancelled', code: 'flash_paused',
  steps: [{ step: 20, loss: 1 }], resume_step: 20,
};

it.each(['flash-lm-train', 'flash-dit-train'])('translates preparation and %s for paused Flash recordings', async stage => {
  const run = { ...pausedFlash, stage, stages: ['flash-prepare', stage] };
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [run] });
  try {
    await press('Open result');
    const result = host.querySelector('#training-run-flash');
    expect(result?.textContent).toContain('trainingStage_prepare');
    expect(result?.textContent).toContain('trainingStage_train');
    expect(result?.textContent).not.toContain('trainingStage_flash-prepare');
  } finally {
    await unmount();
  }
});

it('opens a planned Flash pause and resumes to 80 only on request, including after another pause', async () => {
  let run = pausedFlash;
  const { host, press, calls, unmount } = await mountTraining(() => Response.json({ ...baseState, runs: [run] }));
  const posts = () => calls.filter(call => call.init?.method === 'POST');
  try {
    expect(host.textContent).toContain('Paused');
    expect(host.textContent).toContain('trainingContinue');
    expect(host.textContent).not.toContain('After a restart');
    expect(host.textContent).not.toContain('Training interrupted');
    await press('Open result');
    expect(document.activeElement?.id).toBe('training-run-flash');
    expect(host.textContent).toContain('Paused');
    expect(host.textContent).not.toContain('trainingStatus_cancelled');
    expect(host.textContent).not.toContain('trainingInterruptedAt');
    expect(host.querySelector('input')?.placeholder).toBe('80');
    expect(posts()).toHaveLength(0);
    run = { ...pausedFlash, status: 'running' };
    await press('trainingContinue');
    expect(posts()).toHaveLength(1);
    expect(posts()[0].url).toBe('/v1/training/runs/flash/continue');
    expect(JSON.parse(String(posts()[0].init?.body))).toEqual({ steps: 80 });
    expect(host.textContent).toContain('trainingStatus_running');
    expect(host.textContent).not.toContain('Paused');
    run = { ...pausedFlash, resume_step: 40, steps: [{ step: 40, loss: 1 }] };
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(host.textContent).toContain('Paused');
    expect(host.querySelector('input')?.placeholder).toBe('80');
    expect(posts()).toHaveLength(1);
    await press('trainingContinue');
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(String(posts()[1].init?.body))).toEqual({ steps: 80 });
  } finally {
    await unmount();
  }
});

it('explains a missing Flash pair without offering continuation or reporting a failure', async () => {
  const run = { ...pausedFlash, resume_step: undefined, resume_refused: 'no_checkpoint', error: 'cancelled' };
  const { host, press, calls, unmount } = await mountTraining({ ...baseState, runs: [run] });
  try {
    expect(host.textContent).toContain('Paused');
    expect(host.textContent).not.toContain('trainingContinue');
    await press('Open result');
    expect(host.textContent).toContain('trainingResume_no_checkpoint');
    expect(host.textContent).not.toContain('trainingContinue');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it.each([
  { code: undefined },
  { flash_settings: { source: 'prompts' } },
  { engine: 'yue2-cpp' },
])('keeps ordinary cancellation for runs outside planned Flash recording pauses: %j', async patch => {
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [{ ...pausedFlash, ...patch }] });
  try {
    expect(host.textContent).not.toContain('Open result');
    await press('Test songs');
    await press('3 · trainingStepResult');
    expect(host.textContent).toContain('trainingStatus_cancelled');
    expect(host.textContent).not.toContain('Paused');
  } finally {
    await unmount();
  }
});

it('checks Flash recording targets against the saved step and exclusive limit for Enter and clicks', async () => {
  const run = { ...flashRecording, resume_step: 20, steps: [{ step: 24, loss: 1 }] };
  const { host, press, calls, unmount } = await mountTraining({ ...baseState, runs: [run] });
  try {
    await press('Open result');
    const input = host.querySelector<HTMLInputElement>('input[aria-label="trainingContinueTo"]')!;
    const button = [...host.querySelectorAll('button')].find(entry => entry.textContent === 'trainingContinue')!;
    const type = (text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (const value of ['19', '20', '20.5', '-80', '2147483647', '2147483648']) {
      await type(value);
      expect(button.disabled).toBe(true);
      await act(async () => { enter(); button.click(); });
    }
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
    for (const value of ['', '21', '2147483646']) {
      await type(value);
      expect(button.disabled).toBe(false);
    }
    await act(async () => { enter(); enter(); button.click(); });
    const posts = calls.filter(call => call.init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0].init?.body))).toEqual({ steps: 2147483646 });
  } finally {
    await unmount();
  }
});

it('blocks Flash recording continuation during preparation', async () => {
  const { host, press, calls, unmount } = await mountTraining({
    ...baseState, runs: [{ ...flashRecording, resume_step: 20 }],
    prepare: { dataset: 'set', finished: false, stages: [], pending: [], notices: [], failures: [] },
  });
  try {
    await press('Open result');
    await tryBusyContinuation(host, press);
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it('blocks both ways to continue B and opens the exact active result in A without stopping it', async () => {
  const { host, press, calls, unmount } = await mountTraining(twoSets);
  try {
    expect(host.textContent).toContain('Songs A · Live run');
    expect(host.textContent).not.toContain('Training interrupted');
    await press('Test songs');
    await press('3 · trainingStepResult');
    await tryBusyContinuation(host, press);
    await press('Open result');
    expect(document.activeElement?.textContent).toContain('trainingStatus_running');
    expect(host.textContent).toContain('trainingStop');
    expect(host.textContent).not.toContain('Paused run');
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it.each([
  { active: 'unknown', prepare: null },
  { active: 'live', prepare: null },
  { active: null, prepare: { dataset: 'a', finished: false, stages: [], pending: [], notices: [], failures: [] } },
])('blocks continuation without inventing an active link: %j', async ({ active, prepare }) => {
  const { host, press, calls, unmount } = await mountTraining({ ...baseState, active, prepare, runs: active ? [resumable, activeRun] : [resumable] });
  try {
    if (active) expect(host.textContent).not.toContain('Open result');
    await press('Test songs');
    await press('3 · trainingStepResult');
    await tryBusyContinuation(host, press);
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it('keeps the selected result on refresh and resumes from 20 to 80 only on request', async () => {
  let busy = true;
  const { host, press, calls, unmount } = await mountTraining(() => Response.json(busy ? twoSets : {
    ...twoSets, active: null, runs: [resumable, { ...activeRun, status: 'done' }],
  }));
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    await tryBusyContinuation(host, press);
    busy = false;
    await act(async () => { window.dispatchEvent(new Event(MUSIC_CATALOGUE_CHANGED)); });
    expect(host.querySelector<HTMLInputElement>('input[aria-label="trainingContinueTo"]')?.placeholder).toBe('80');
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
    await press('trainingContinue');
    const posts = calls.filter(call => call.init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/v1/training/runs/paused/continue');
    expect(JSON.parse(String(posts[0].init?.body))).toEqual({ steps: 80 });
  } finally {
    await unmount();
  }
});

it.each(Object.entries(activeTrainingStrings))('uses the continuation button label in %s recovery instructions', (_language, words) => {
  expect(words.resume).toContain('{action}');
});

it.each(['yue2-cpp', 'yue2'])('offers manual recovery alongside songs for %s', async engine => {
  const { host, press, calls, unmount } = await mountTraining({ ...baseState, active: null, runs: [{ ...resumable, engine }] });
  try {
    expect(host.textContent).toContain('After a restart');
    expect(host.textContent).toContain('select “trainingContinue”');
    await press('Test songs');
    expect(host.textContent).toContain('trainingNextTrain');
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="trainingDatasets"]')!.click());
    await press('Open result');
    expect(host.textContent).toContain('trainingContinue');
    expect(calls.filter(call => call.init?.method === 'POST')).toHaveLength(0);
  } finally {
    await unmount();
  }
});

it.each(['no_checkpoint', 'prepared_gone'])('explains %s even with no checkpoints', async resume_refused => {
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [{ ...interrupted, resume_refused }] });
  try {
    expect(host.textContent).not.toContain('After a restart');
    await press('Open result');
    expect(host.textContent).toContain(`trainingResume_${resume_refused}`);
    expect(host.textContent).not.toContain('trainingContinue');
  } finally {
    await unmount();
  }
});

it.each([
  { runs: [{ ...resumable, id: 'newer', status: 'done' }, interrupted] },
  { runs: [{ ...resumable, id: 'newer', status: 'done' }, flashRecording] },
  { runs: [{ ...flashRecording, flash_settings: { source: 'prompts' } }] },
  { runs: [{ ...flashRecording, flash_settings: {} }] },
  { runs: [{ ...interrupted, engine: 'hotstep' }] },
  { runs: [{ ...interrupted, engine: 'rvc-burn' }] },
])('does not advertise recovery for newer success or another engine: %j', async ({ runs }) => {
  const { host, unmount } = await mountTraining({ ...baseState, runs });
  try {
    expect(host.textContent).not.toContain('Training interrupted');
    expect(host.textContent).not.toContain('Open result');
  } finally {
    await unmount();
  }
});

it('uses only the last native reason in each old run and keeps log paths out of Details', async () => {
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [
    { ...stoppedRun, log: [tooLong, writeFailure, 'Safetensors ' + tooLong] },
    { ...stoppedRun, id: 'next', error: 'prepare stopped (exit status: 1)', log: [writeFailure, tooLong] },
    { ...stoppedRun, id: 'empty', log: [] },
    { ...stoppedRun, id: 'missing' },
    { ...stoppedRun, id: 'unknown', log: [tooLong, 'YuE2 native preparation: unknown', 'progress ' + writeFailure] },
    { ...stoppedRun, id: 'no-prefix', log: ['Safetensors ' + tooLong, 'progress ' + writeFailure] },
  ] });
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    const notes = host.querySelectorAll('[role="alert"]');
    expect(notes).toHaveLength(6);
    expect(notes[0].textContent).toContain('Check write permissions and free disk space');
    expect(notes[1].textContent).toContain('Shorten them or split them');
    for (const note of [...notes].slice(2)) {
      expect(note.textContent).toContain('Open Details and copy the error message.');
      expect(note.textContent).not.toContain('YuE2 native preparation:');
      expect([...note.querySelectorAll('button')].map(button => button.textContent)).toEqual(expect.arrayContaining(['Details', 'Copy']));
    }
    expect(host.querySelector('details')?.open).toBe(false);
    expect(host.querySelector('details')?.textContent).toContain(writeFailure);
    await press('Details');
    expect(notes[0].textContent).toContain(stoppedRun.error);
    expect(notes[0].textContent).not.toContain('private');
  } finally {
    await unmount();
  }
});

it.each([
  ['cannot create payload directory: C:/private', 'Check write permissions'],
  ['YuE2 native preparation: cannot write prepared latent payload C:/private', 'Check write permissions'],
  ['unknown error C:/private', 'Open Details and copy the error message.'],
])('prefers the explicit error over conflicting log lines: %s', async (reason, hint) => {
  const run = { ...stoppedRun, error: stoppedRun.error + ': ' + reason, log: [writeFailure, tooLong] };
  const { host, press, unmount } = await mountTraining({ ...baseState, runs: [run] });
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    const note = host.querySelector('[role="alert"]');
    expect(note?.textContent).toContain(hint);
    expect(note?.textContent).not.toContain('private');
    await press('Details');
    expect(note?.textContent).toContain(run.error);
  } finally {
    await unmount();
  }
});

it('keeps the default hint for other engines, statuses, stages and exit codes', async () => {
  const runs = [
    { engine: 'hotstep' }, { status: 'cancelled' }, { status: 'running' },
    { stage: 'train' }, { error: 'train stopped (exit code: 1)' }, { error: 'prepare stopped (exit code: 2)' },
  ].map((change, index) => ({ ...stoppedRun, id: String(index), log: [tooLong], ...change }));
  const { host, press, unmount } = await mountTraining({ ...baseState, runs });
  try {
    await press('Test songs');
    await press('3 · trainingStepResult');
    const notes = host.querySelectorAll('[role="alert"]');
    expect(notes).toHaveLength(runs.length);
    for (const note of notes) expect(note.textContent).toContain('What to do: copy the text');
  } finally {
    await unmount();
  }
});
