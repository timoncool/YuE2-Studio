import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Voice } from '../services/rvcVoices';
import { VoicesPage } from './VoicesPage';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('./VoiceTraining', () => ({
  VoiceTraining: ({ onSample, onRefresh, onSingWith }: {
    onSample: () => void; onRefresh: () => void; onSingWith: (id: string) => void;
  }) => <>
    <button type="button" onClick={onSample}>training</button>
    <button type="button" onClick={onRefresh}>refresh training</button>
    <button type="button" onClick={() => onSingWith('trained')}>sing trained</button>
  </>,
}));
vi.mock('./RvcReplace', () => ({
  RvcReplace: ({ onOpenPick, initialKind, trainingActive, voices }: {
    onOpenPick: () => void; initialKind: string; trainingActive: boolean; voices: Voice[] | null;
  }) => <>
    <button type="button" onClick={onOpenPick}>open-pick</button>
    <p>{`kind:${initialKind} training:${trainingActive}`}</p>
    {voices?.map(voice => <span key={voice.id}>{voice.model_name}</span>)}
  </>,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
let host: HTMLDivElement;
let root: Root;
const buttonNamed = (text: string) => [...host.querySelectorAll('button')].find(button => button.textContent === text);
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const openTab = (name: string) => click([...host.querySelectorAll('[role="tab"]')].find(tab => tab.textContent === name)!);
const openSegment = (name: string) => click([...host.querySelectorAll('[role="radio"]')].find(radio => radio.textContent === name)!);
const render = async () => { act(() => root.render(<VoicesPage />)); await flush(); };

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('studio.rvc.voiceId');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows the title, no explanation and the three tabs of vocal replacement', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json([])));
  await render();
  expect(host.querySelector('h1')?.textContent).toBe('Vocal replacement');
  expect(host.querySelector('h1')?.nextElementSibling?.getAttribute('role')).toBe('tablist');
  expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent))
    .toEqual(['Replace', 'Voices', 'Your voice']);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Replace');
  openTab('Your voice');
  expect(host.textContent).toContain('training');
});

it('imports paired RVC files into my voices and selects the new voice', async () => {
  const original = { id: 'one', model_name: 'Original.pth', index_name: null, version: 1 };
  const imported = { id: 'two', model_name: 'Singer.pt', index_name: 'Singer.index', version: 2 };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/import') ? imported : [original])));
  localStorage.setItem('studio.rvc.voiceId', original.id);
  await render();
  openTab('Voices');
  expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Mine');
  const [model, index] = host.querySelectorAll<HTMLInputElement>('input[type="file"]');
  const [modelPick, indexPick] = [...host.querySelectorAll<HTMLButtonElement>('button[aria-describedby]')];
  expect(document.getElementById(modelPick.getAttribute('aria-describedby')!)?.textContent).toContain('(.pth)');
  expect(document.getElementById(indexPick.getAttribute('aria-describedby')!)?.textContent).toContain('(.index)');
  const button = buttonNamed('Import voice')!;
  expect(button.disabled).toBe(true);
  const selectFile = (input: HTMLInputElement, name: string) => {
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['fixture'], name)] });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  selectFile(model, imported.model_name);
  selectFile(index, imported.index_name);
  click(button);
  await flush();
  const [, request] = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/import'))!;
  const form = request?.body as FormData;
  expect((form.get('model') as File).name).toBe(imported.model_name);
  expect((form.get('index') as File).name).toBe(imported.index_name);
  expect(host.textContent).toContain('Singer.pt');
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(imported.id);
});

it('retries a failed voices request and sends people without voices to the catalogue', async () => {
  let asked = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/catalog')) return Response.json([]);
    if (url === '/v1/rvc/voices' && ++asked === 1) return Response.json({ error: 'Catalog unavailable' }, { status: 503 });
    return Response.json([]);
  }));
  await render();
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Details')?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Catalog unavailable');
  click(buttonNamed('Retry loading voices')!);
  await flush();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  click(buttonNamed('open-pick')!);
  await flush();
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Voices');
  expect(host.textContent).toContain('No voices yet.');
  click(buttonNamed('Pick from the catalogue')!);
  await flush();
  expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Catalogue');
});

it.each([null, 'CC BY-NC 4.0'])('installs a catalogue voice into my voices and sings with it (license: %s)', async license => {
  const entry = { id: 'curated-one', name: 'Example Voice', source_repo: 'owner/voices',
    source_url: 'https://huggingface.co/owner/voices', license, weights: { size: 15_000_000 }, index: null, installed_id: null };
  const voice = { id: 'installed-id', model_name: 'voice.pth', index_name: null, version: 2, origin: { name: entry.name } };
  const request = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url.endsWith('/catalog/install')) return Response.json(voice);
    if (url.endsWith('/catalog')) return Response.json([entry]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', request);
  await render();
  openTab('Voices');
  openSegment('Catalogue');
  await flush();
  const row = host.querySelector('li')!;
  expect(row.textContent).not.toContain('License');
  if (license) {
    expect(row.textContent).not.toContain(license);
    expect(row.querySelector(`[title*="${license}"]`)).toBeNull();
  }
  expect(row.querySelector('button[aria-label="owner/voices"]')).not.toBeNull();
  click(host.querySelector<HTMLButtonElement>('button[aria-label="Install Example Voice"]')!);
  await flush();
  const [, options] = request.mock.calls.find(([url]) => url.endsWith('/catalog/install'))!;
  expect(JSON.parse(String(options?.body))).toEqual({ id: entry.id });
  expect(host.querySelector('button[aria-label="Select Example Voice"]')).not.toBeNull();
  openSegment('Mine');
  expect(host.textContent).toContain('Example Voice');
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(voice.id);
  click(buttonNamed('Sing with this voice')!);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Replace');
});

it('finds catalogue voices by name or source label, filters by vocal style and pages through the rest', async () => {
  const voice = { id: 'voice', name: 'Acoustic Singer', source_repo: 'owner/voices',
    source_url: 'https://huggingface.co/owner/voices', license: null, weights: { size: 15_000_000 }, installed_id: null };
  const list = [
    { ...voice, id: 'high', name: 'Tapok Concert', weights: undefined, has_index: true, download_bytes: 23_000_000,
      metadata: { source_labels: ['Radio Tapok'], vocal_style: 'high' } },
    { ...voice, id: 'low', name: 'Tapok Studio', index: null, metadata: { source_labels: ['Radio Tapok'], vocal_style: 'low' } },
    { ...voice, id: 'legacy', name: 'Unclassified Voice', index: null, metadata: null },
    ...Array.from({ length: 81 }, (_, offset) => ({ ...voice, id: `extra-${offset}`, name: `Голос 音楽 ${offset}`, index: null })),
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/catalog') ? list : [])));
  await render();
  openTab('Voices');
  openSegment('Catalogue');
  await flush();
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(search), 'value')!.set!;
  const type = (text: string) => act(() => {
    valueSetter.call(search, text);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  type('Radio Tapok');
  expect(host.querySelectorAll('li')).toHaveLength(2);
  click([...host.querySelectorAll('[role="radio"]')].find(radio => radio.textContent === 'High')!);
  expect(host.querySelectorAll('li')).toHaveLength(1);
  expect(host.querySelector('li')?.textContent).toContain('Tapok Concert');
  expect(host.querySelector('li')?.textContent).toContain('23 MB');
  expect(host.textContent).not.toContain('Retrieval index');
  click(buttonNamed('Clear filters')!);
  expect(host.querySelectorAll('li')).toHaveLength(40);
  expect(host.textContent).toContain('Showing 40 of 84 voices');
  for (const expected of [80, 84]) {
    click(buttonNamed('Show more')!);
    expect(host.querySelectorAll('li')).toHaveLength(expected);
  }
  type('голос 音楽');
  expect(host.textContent).toContain('Showing 40 of 81 voices');
});

const removeVoice = (name: string) => {
  click(host.querySelector(`button[aria-label="moreActions: ${name}"]`)!);
  click([...document.querySelectorAll('[role="menuitem"], [role="option"], button')].find(item => item.textContent === 'delete')!);
  click([...document.querySelectorAll('button')].filter(button => button.textContent === 'delete').at(-1)!);
};

it('keeps the voice on a failed delete and offers it again in the catalogue after a successful one', async () => {
  const voice = { id: 'local-id', model_name: 'Singer.pth', index_name: 'Singer.index', version: 2 };
  const entry = { id: 'curated-id', name: 'Singer', source_repo: 'owner/repo', license: 'MIT',
    source_url: 'https://huggingface.co/owner/repo', installed_id: voice.id, download_bytes: 1000, has_index: true };
  let fail = true;
  let installed = true;
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      if (fail) return Response.json({ error: 'Voice files are locked' }, { status: 500 });
      installed = false;
      return Response.json({ id: voice.id, removed: true });
    }
    if (url.endsWith('/catalog/install')) return Response.json(voice, { status: 201 });
    if (url.endsWith('/catalog')) return Response.json([{ ...entry, installed_id: installed ? voice.id : null }]);
    return Response.json(installed ? [voice] : []);
  });
  vi.stubGlobal('fetch', request);
  localStorage.setItem('studio.rvc.voiceId', voice.id);
  await render();
  openTab('Voices');
  removeVoice(voice.model_name);
  await flush();
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Details')?.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Voice files are locked');
  expect(host.textContent).toContain('Singer.pth');
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(voice.id);
  fail = false;
  removeVoice(voice.model_name);
  await flush();
  expect(host.textContent).not.toContain('Singer.pth');
  expect(localStorage.getItem('studio.rvc.voiceId')).toBeNull();
  openSegment('Catalogue');
  await flush();
  const row = host.querySelector('li')!;
  expect(row.textContent).not.toContain(entry.license);
  expect(row.querySelector(`[title*="${entry.license}"]`)).toBeNull();
  click(host.querySelector<HTMLButtonElement>('button[aria-label="Install Singer"]')!);
  await flush();
  openSegment('Mine');
  expect(host.textContent).toContain('Singer');
  expect(request.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => url))
    .toEqual(['/v1/rvc/voices/local-id', '/v1/rvc/voices/local-id']);
});

it('tells the first tab about a running training from the one read of the training state', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/training' ? { datasets: [], runs: [], active: 'run' } : [])));
  await render();
  expect(host.textContent).toContain('kind:voice training:true');
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/v1/training')).toHaveLength(1);
});

const originalVoice = { id: 'original', model_name: 'Original.pth', index_name: null, version: 1 };
const trainedVoice = { ...originalVoice, id: 'trained', model_name: 'Trained.pth' };
const running = { id: 'run', engine: 'rvc-burn', status: 'running' };
const completed = { ...running, status: 'done', rvc_voice_id: trainedVoice.id };
const trainingState = (...runs: (typeof running & { rvc_voice_id?: string; install_error?: { error: string } })[]) =>
  Response.json({ datasets: [], runs, active: runs.find(run => run.status === 'running')?.id ?? null });
const pollTraining = () => act(async () => { await vi.advanceTimersByTimeAsync(2500); });

it('refreshes both tabs once on RVC completion without changing the selected voice or tab', async () => {
  vi.useFakeTimers();
  localStorage.setItem('studio.rvc.voiceId', originalVoice.id);
  let run = running;
  const readVoices = vi.fn(() => Response.json(run === completed ? [originalVoice, trainedVoice] : [originalVoice]));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/v1/training' ? trainingState(run) : readVoices()));
  await act(async () => root.render(<VoicesPage />));
  openTab('Your voice');
  run = { ...completed, engine: 'other' };
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(1);
  run = running;
  await pollTraining();
  run = completed;
  await pollTraining();
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Your voice');
  openTab('Voices');
  expect(host.textContent).toContain(trainedVoice.model_name);
  openTab('Replace');
  expect(host.textContent).toContain(trainedVoice.model_name);
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(originalVoice.id);
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(2);
  openTab('Your voice');
  click(buttonNamed('sing trained')!);
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(trainedVoice.id);
  expect(readVoices).toHaveBeenCalledTimes(2);
});

it('refreshes after installation retry and ignores a superseded training poll and initial voices read', async () => {
  vi.useFakeTimers();
  let finishPoll!: (response: Response) => void;
  let finishList!: (response: Response) => void;
  const failed = { ...completed, install_error: { error: 'locked' } };
  const past = { ...completed, id: 'past', rvc_voice_id: originalVoice.id };
  const readTraining = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(trainingState(past, failed))
    .mockReturnValueOnce(new Promise(resolve => { finishPoll = resolve; }))
    .mockImplementation(async () => trainingState(past, completed));
  const readVoices = vi.fn<() => Promise<Response>>()
    .mockReturnValueOnce(new Promise(resolve => { finishList = resolve; }))
    .mockImplementation(async () => Response.json([originalVoice, trainedVoice]));
  vi.stubGlobal('fetch', vi.fn((url: string) => url === '/v1/training' ? readTraining() : readVoices()));
  await act(async () => root.render(<VoicesPage />));
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(1);
  openTab('Your voice');
  await act(async () => buttonNamed('refresh training')!.click());
  openTab('Replace');
  expect(host.textContent).toContain(trainedVoice.model_name);
  await act(async () => {
    finishList(Response.json([]));
    finishPoll(trainingState(running));
  });
  expect(host.textContent).toContain('training:false');
  expect(host.textContent).toContain(trainedVoice.model_name);
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(2);
});

it('detects another run reinstalling a deleted voice and shares its pending refresh with Sing with', async () => {
  vi.useFakeTimers();
  let run = running;
  let finish!: (response: Response) => void;
  const readVoices = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json([originalVoice, trainedVoice]))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return Response.json({ id: trainedVoice.id, removed: true });
    if (url === '/v1/training') return trainingState({ ...completed, id: 'past' }, run);
    return readVoices();
  }));
  await act(async () => root.render(<VoicesPage />));
  openTab('Voices');
  removeVoice(trainedVoice.model_name);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(host.textContent).not.toContain(trainedVoice.model_name);
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(1);
  openTab('Your voice');
  run = completed;
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(2);
  click(buttonNamed('sing trained')!);
  expect(localStorage.getItem('studio.rvc.voiceId')).toBe(trainedVoice.id);
  expect(readVoices).toHaveBeenCalledTimes(2);
  await act(async () => finish(Response.json([originalVoice, trainedVoice])));
  expect(host.textContent).toContain(trainedVoice.model_name);
});

it('rechecks the installed list when DELETE returns after another run installed the same voice', async () => {
  vi.useFakeTimers();
  let run = running;
  let finishDelete!: (response: Response) => void;
  const deletion = new Promise<Response>(resolve => { finishDelete = resolve; });
  const reinstalled = { ...trainedVoice, model_name: 'Reinstalled.pth' };
  const readVoices = vi.fn()
    .mockReturnValueOnce(Response.json([trainedVoice]))
    .mockReturnValueOnce(Response.json([reinstalled]));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return deletion;
    if (url === '/v1/training') return trainingState({ ...completed, id: 'past' }, run);
    return readVoices();
  }));
  await act(async () => root.render(<VoicesPage />));
  openTab('Voices');
  removeVoice(trainedVoice.model_name);
  run = completed;
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(1);
  await act(async () => finishDelete(Response.json({ id: trainedVoice.id, removed: true })));
  expect(host.textContent).toContain(reinstalled.model_name);
  openTab('Replace');
  expect(host.textContent).toContain(reinstalled.model_name);
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(2);
});

it('does not restore a voice deleted while the post-training refresh was pending', async () => {
  vi.useFakeTimers();
  let run = running;
  let finish!: (response: Response) => void;
  const readVoices = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json([originalVoice]))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return Response.json({ id: originalVoice.id, removed: true });
    if (url === '/v1/training') return trainingState(run, { ...completed, id: 'past', rvc_voice_id: originalVoice.id });
    return readVoices();
  }));
  await act(async () => root.render(<VoicesPage />));
  openTab('Voices');
  run = completed;
  await pollTraining();
  removeVoice(originalVoice.model_name);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(host.textContent).not.toContain(originalVoice.model_name);
  await act(async () => finish(Response.json([originalVoice, trainedVoice])));
  await pollTraining();
  expect(host.textContent).not.toContain(originalVoice.model_name);
  expect(host.textContent).toContain(trainedVoice.model_name);
  expect(readVoices).toHaveBeenCalledTimes(2);
});

it('keeps the old list and offers retry when the post-training refresh fails', async () => {
  vi.useFakeTimers();
  let run = running;
  const readVoices = vi.fn()
    .mockReturnValueOnce(Response.json([originalVoice]))
    .mockReturnValueOnce(Response.json({ error: 'offline' }, { status: 503 }))
    .mockReturnValueOnce(Response.json([originalVoice, trainedVoice]));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/v1/training' ? trainingState(run) : readVoices()));
  await act(async () => root.render(<VoicesPage />));
  run = completed;
  await pollTraining();
  await pollTraining();
  expect(readVoices).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(originalVoice.model_name);
  await act(async () => buttonNamed('Retry loading voices')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain(trainedVoice.model_name);
});

it('names a failed read of the training state and reads it again on retry', async () => {
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url !== '/v1/training') return Response.json([]);
    return ++reads === 1 ? Response.json({ error: 'Training is away' }, { status: 503 }) : Response.json({ datasets: [], runs: [], active: null });
  }));
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not open training.');
  click(buttonNamed('Retry')!);
  await flush();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('training:false');
});

it('sends a machine without NVIDIA from the training tab to singing by a sample', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url === '/v1/training' ? { datasets: [], runs: [], active: null } : [])));
  await render();
  openTab('Your voice');
  click(buttonNamed('training')!);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Replace');
  expect(host.textContent).toContain('kind:sample');
});

it('shows installation progress at the catalogue voice being installed', async () => {
  const entry = { id: 'download', name: 'Example Voice', source_repo: 'owner/voices',
    source_url: 'https://huggingface.co/owner/voices', license: null, weights: { size: 15_000_000 },
    index: { size: 1_000_000 }, installed_id: null };
  const voice = { id: 'installed', model_name: 'voice.pth', index_name: 'voice.index', version: 2, origin: { name: entry.name } };
  let finish!: (response: Response) => void;
  const installation = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/install')) return installation;
    if (url.endsWith('/progress/download')) return Response.json({ stage: 'downloading_index', downloaded_bytes: 500_000, total_bytes: 1_000_000 });
    if (url.endsWith('/catalog')) return Response.json([entry]);
    return Response.json([]);
  }));
  await render();
  openTab('Voices');
  openSegment('Catalogue');
  await flush();
  click(host.querySelector<HTMLButtonElement>('button[aria-label="Install Example Voice"]')!);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
  const progress = host.querySelector('li [role="progressbar"]')!;
  expect(progress.getAttribute('aria-label')).toBe('Installing…');
  expect(progress.getAttribute('aria-valuenow')).toBe('50');
  finish(Response.json(voice));
  await flush();
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(host.textContent).toContain('Installed Example Voice');
});
