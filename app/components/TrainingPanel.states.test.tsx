import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { TrainingPanel } from './TrainingPanel';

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
