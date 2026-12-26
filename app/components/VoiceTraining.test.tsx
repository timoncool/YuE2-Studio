import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VoiceTraining } from './VoiceTraining';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('./kit/SoundSource', () => ({
  SoundSource: ({ label, onChange }: { label: string; onChange: (pick: unknown) => void }) => (
    <button type="button" onClick={() => onChange({ songId: 'mic-song', title: 'Recording', origin: 'mic' })}>{`mic:${label}`}</button>
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const button = (name: string) => [...host.querySelectorAll('button')].find(entry => entry.textContent === name)!;
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

const item = (id: string, seconds: number, instrumental = false) => ({ id, title: `Take ${id}`, artist: '', instrumental, seconds, source: `song:${id}` });
const set = (id: string, name: string, created: string, items: ReturnType<typeof item>[]) => ({ id, name, trigger: '', created_at: created, items });
const run = (over: Record<string, unknown>) => ({
  id: 'run', engine: 'rvc-burn', dataset_id: 'one', dataset_name: 'Anna', name: 'Anna', created_at: '1', status: 'done',
  recipe: { steps: 200 }, steps: [], stages: [], installed: [], checkpoints: [], ...over,
});
const state = (over: Record<string, unknown> = {}) => ({ datasets: [], runs: [], active: null, ...over }) as never;

function studio(cuda = true, extra: Record<string, (init?: RequestInit) => Response | Promise<Response>> = {}) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/training/rvc-burn' && !init?.method) {
      return Response.json({ ready: true, cuda, missing: [], installable: true, missing_bytes: 0, download: null });
    }
    const answer = extra[`${init?.method ?? 'GET'} ${url}`];
    return answer ? answer(init) : Response.json({});
  });
  vi.stubGlobal('fetch', request);
  return request;
}

const render = async (training: unknown, props: Partial<Parameters<typeof VoiceTraining>[0]> = {}) => {
  const handlers = { onRefresh: vi.fn(), onSingWith: vi.fn(), onSample: vi.fn() };
  act(() => root.render(<VoiceTraining training={training as never} {...handlers} {...props} />));
  await flush();
  await flush();
  return handlers;
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('lists every set and the new-set choice, and counts what is gathered', async () => {
  studio();
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 400)]), set('two', 'Bob', '1', [])] }));
  const field = host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Set of recordings"]')!;
  expect(field.value).toBe('Anna · 1 recording · 6:40');
  expect(host.textContent).toContain('Collected 6:40');
  expect(host.textContent).not.toContain('15–40');
  click(field);
  await flush();
  const options = [...document.querySelectorAll('[role="option"]')].map(option => option.textContent);
  expect(options).toEqual(['Anna · 1 recording · 6:40', 'Bob · 0 recordings · 0:00', 'New set']);
});

it('adds the advice on length once ten minutes are gathered, and keeps the button for one recording', async () => {
  studio();
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 750)])] }));
  expect(host.textContent).toContain('Collected 12:30 · 15–40 minutes is better');
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 30)])] }));
  expect(button('Train the voice').disabled).toBe(false);
});

it('tells a machine without NVIDIA and offers singing from a sample instead', async () => {
  studio(false);
  const { onSample } = await render(state());
  expect(host.textContent).toContain('Your own voice trains only on an NVIDIA graphics card.');
  expect(button('Train the voice')).toBeUndefined();
  click(button('Sing from a sample'));
  expect(onSample).toHaveBeenCalled();
});

it('makes a set of the first recording from the microphone and never prepares it as a song', async () => {
  const made = set('new', 'New set', '3', []);
  const request = studio(true, {
    'POST /v1/training/datasets': () => Response.json(made),
    'POST /v1/training/datasets/new/songs': () => Response.json({ ...made, items: [item('mic-song', 25)] }),
  });
  const { onRefresh } = await render(state());
  click(button('trainingRecordMic'));
  click(button('mic:trainingRecordMic'));
  await flush();
  await flush();
  const posts = request.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url);
  expect(posts).toEqual(['/v1/training/datasets', '/v1/training/datasets/new/songs']);
  expect(JSON.parse(String(request.mock.calls.find(([url]) => url === '/v1/training/datasets/new/songs')![1]?.body))).toEqual({ song_ids: ['mic-song'], as_recordings: true });
  expect(onRefresh).toHaveBeenCalled();
  expect(host.textContent).toContain('Collected 0:25');
});

it('removes a recording from the set', async () => {
  const request = studio(true, {
    'DELETE /v1/training/datasets/one/items/a': () => Response.json(set('one', 'Anna', '2', [])),
  });
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)])] }));
  click(host.querySelector('button[aria-label="Remove the recording"]')!);
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/datasets/one/items/a' && init?.method === 'DELETE')).toBe(true);
  expect(host.textContent).not.toContain('Collected');
});

it('confirms removing an interrupted run without targeting its recording set or installed voice', async () => {
  const route = 'DELETE /v1/training/runs/interrupted?interrupted_rvc=true';
  const request = studio(false, { [route]: () => new Response(null, { status: 204 }) });
  const interrupted = run({ id: 'interrupted', status: 'interrupted', rvc_voice_id: 'installed-voice' });
  const { onRefresh } = await render(state({
    datasets: [set('one', 'Anna', '2', [item('a', 40)])],
    runs: [interrupted, run({ id: 'singable', rvc_voice_id: 'installed-voice', created_at: '3' })],
  }));
  host.querySelector('details')!.open = true;
  click(button('Remove training run'));
  expect(host.textContent).toContain('Recordings and installed voices will stay');
  click(button('cancel'));
  expect(request.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

  click(button('Remove training run'));
  click(button('delete'));
  await flush();
  expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url))
    .toEqual(['/v1/training/runs/interrupted?interrupted_rvc=true']);
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(button('Sing with this voice')).toBeDefined();
});

it('never offers removal for active, successful, failed or non-RVC runs', async () => {
  studio();
  const runs = [
    run({ id: 'active', status: 'interrupted' }),
    run({ id: 'running', status: 'running' }),
    run({ id: 'done' }),
    run({ id: 'completed', status: 'completed' }),
    run({ id: 'failed', status: 'failed' }),
    run({ id: 'lora', engine: 'yue2-cpp', status: 'cancelled' }),
  ];
  await render(state({ runs, active: 'active' }));
  expect(button('Remove training run')).toBeUndefined();
});

it('keeps the cancelled run and reports a rejected deletion from a stale list', async () => {
  let respond!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { respond = resolve; });
  const route = 'DELETE /v1/training/runs/cancelled?interrupted_rvc=true';
  const request = studio(true, { [route]: () => pending });
  const { onRefresh } = await render(state({
    runs: [run({ id: 'cancelled', status: 'cancelled', name: 'Old attempt' })],
    active: 'other-run',
  }));
  host.querySelector('details')!.open = true;
  click(button('Remove training run'));
  click(button('delete'));
  expect(button('Remove training run').disabled).toBe(true);
  expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);

  respond(Response.json({ error: 'stop the run before removing it' }, { status: 400 }));
  await flush();
  expect(host.textContent).toContain('Could not remove the training run.');
  expect(host.textContent).toContain('stop the run before removing it');
  expect(host.textContent).toContain('Old attempt');
  expect(button('Remove training run').disabled).toBe(false);
  expect(onRefresh).not.toHaveBeenCalled();
});

it('shows the running training with its progress and cancels it', async () => {
  const request = studio(true, { 'POST /v1/training/runs/run/cancel': () => new Response(null, { status: 204 }) });
  const running = run({ status: 'running', steps: [{ step: 50, loss: 1 }] });
  const { onRefresh } = await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)])], runs: [running], active: 'run' }));
  const bar = host.querySelector('progress[aria-label="Anna"]') as HTMLProgressElement;
  expect([bar.value, bar.max]).toEqual([50, 200]);
  expect(button('Train the voice').disabled).toBe(true);
  click(button('cancel'));
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/runs/run/cancel' && init?.method === 'POST')).toBe(true);
  expect(onRefresh).toHaveBeenCalled();
});

it('says another set is training instead of starting a second training', async () => {
  studio();
  const other = run({ id: 'other', dataset_id: 'two', name: 'Other voice', status: 'running' });
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)]), set('two', 'Bob', '1', [item('b', 40)])], runs: [other], active: 'other' }));
  expect(button('Train the voice').disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Other voice');
});

it('offers the finished voice, and the repeat of an installation that failed', async () => {
  const request = studio(true, { 'POST /v1/training/rvc-burn/failed/install': () => Response.json({ id: 'voice' }) });
  const done = run({ id: 'done', rvc_voice_id: 'voice-1', created_at: '3' });
  const unplaced = run({ id: 'failed', name: 'Earlier', dataset_id: 'two', created_at: '2', rvc_voice_id: 'voice-2', install_error: { code: 'voice_install_failed', error: 'disk full' } });
  const { onSingWith, onRefresh } = await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)])], runs: [done, unplaced] }));
  expect(host.textContent).toContain('Voice “Anna” is ready');
  click(button('Sing with this voice'));
  expect(onSingWith).toHaveBeenCalledWith('voice-1');
  const past = [...host.querySelectorAll('details')].find(details => details.textContent?.includes('Past trainings'))!;
  expect(past.textContent).toContain('Earlier');
  click(button('Retry the installation'));
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/rvc-burn/failed/install' && init?.method === 'POST')).toBe(true);
  expect(onRefresh).toHaveBeenCalled();
});

it('tells a failed training by its code with the server text under details', async () => {
  studio();
  const failed = run({ status: 'failed', error: 'out of memory' });
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)])], runs: [failed] }));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Training stopped');
});

it('renames the recording set and deletes it after a confirmation', async () => {
  const renamed = set('one', 'My voice', '2', [item('a', 40)]);
  const request = studio(true, {
    'PATCH /v1/training/datasets/one': () => Response.json(renamed),
    'DELETE /v1/training/datasets/one': () => new Response(null, { status: 204 }),
  });
  await render(state({ datasets: [set('one', 'Anna', '2', [item('a', 40)])] }));
  const input = [...host.querySelectorAll<HTMLInputElement>('input[aria-label="Set of recordings"]')].at(-1)!;
  const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
  act(() => { setValue.call(input, 'My voice'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(input.value).toBe('My voice');
  act(() => { input.focus(); input.blur(); });
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/datasets/one' && init?.method === 'PATCH')).toBe(true);
  expect(JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === 'PATCH')![1]?.body))).toEqual({ name: 'My voice' });
  expect(input.value).toBe('My voice');
  expect(host.querySelectorAll('li')).toHaveLength(1);
  expect([...host.querySelectorAll('button[title]')].map(button => button.getAttribute('title'))).toContain('trainingDeleteDataset');

  click(host.querySelector('button[title="trainingDeleteDataset"]')!);
  await flush();
  click(button('trainingDelete'));
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/datasets/one' && init?.method === 'DELETE')).toBe(true);
  expect(host.querySelector('button[title="trainingDeleteDataset"]')).toBeNull();
});

it('marks a library recording as voice before it can train', async () => {
  const requested = set('one', 'Anna', '2', [item('a', 40, true)]);
  const withVoice = set('one', 'Anna', '2', [item('a', 40, false)]);
  const request = studio(true, { 'PATCH /v1/training/datasets/one/items/a': () => Response.json(withVoice) });
  await render(state({ datasets: [requested] }));
  click(button('Use as voice'));
  await flush();
  expect(request.mock.calls.some(([url, init]) => url === '/v1/training/datasets/one/items/a' && init?.method === 'PATCH')).toBe(true);
  expect(JSON.parse(String(request.mock.calls.find(([, init]) => init?.method === 'PATCH')![1]?.body))).toEqual({ instrumental: false });
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Use as voice"]')).toBeNull();
});
