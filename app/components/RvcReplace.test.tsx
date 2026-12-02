import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RvcReplace } from './RvcReplace';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({
  libraryChanged: vi.fn(),
  useLibrarySongs: () => ({ data: [{ id: 'song', title: 'Song', durationSeconds: 120 }], isSuccess: true }),
}));
vi.mock('./ToolDevice', () => ({ ToolDevice: () => null }));
vi.mock('./HeartMuLaControls', () => ({ AudioCppModelInstall: () => null }));
vi.mock('./RvcNativeRuntime', () => ({ RvcNativeRuntime: () => <div>native-runtime</div> }));
vi.mock('./kit/RefTrim', () => ({
  RefTrim: ({ onApply }: { onApply: (start: number, end: number) => void }) => (
    <button type="button" onClick={() => onApply(10, 30)}>Apply trim</button>
  ),
}));
vi.mock('./kit/SoundSource', () => ({
  recordingTime: (seconds: number) => String(seconds),
  SoundSource: ({ label, value, onChange }: { label: string; value: { title: string } | null; onChange: (pick: unknown) => void }) => (
    <button type="button" aria-label={label} onClick={() => onChange({ songId: label === 'Song' ? 'song' : 'sample', title: label === 'Song' ? 'Song' : 'Anna', origin: 'library', seconds: 60 })}>
      {label}:{value?.title ?? '-'}
    </button>
  ),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const button = (name: string) => [...host.querySelectorAll('button')].find(entry => entry.textContent === name)!;
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const voice = { id: 'voice-1', model_name: 'v.pth', index_name: 'v.index', version: 2 };
const job = { id: 'job', kind: 'take', song_id: 'song', label: 'v.pth', status: 'queued', take: null, existing_take_id: null, code: null, detail: null, request: { song_id: 'song' } };

function studio(answers: Record<string, (init?: RequestInit) => Response>) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/rvc/apply/setup') return Response.json({ effective_backend: 'audio.cpp', installing: false, backends: {
      'vocal-fast-rs': { ready: false, runtime: null }, 'audio.cpp': { ready: true },
    } });
    if (url === '/v1/seed-vc') return Response.json({ ready: true, model_ready: true, runtime_ready: true, bytes: 1, missing_bytes: 0, installable: true,
      model_source_url: '', soulx: { ready: true, model_ready: true, soxr_ready: true, bytes: 1, missing_bytes: 0, installable: true } });
    const answer = answers[`${init?.method ?? 'GET'} ${url}`];
    if (answer) return answer(init);
    return Response.json(null);
  });
  vi.stubGlobal('fetch', request);
  return request;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  localStorage.setItem('studio.rvc.voiceId', voice.id);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('studio.rvc.voiceId');
  vi.unstubAllGlobals();
});

const render = async () => {
  act(() => root.render(<RvcReplace voices={[voice]} onOpenPick={vi.fn()} />));
  await flush();
  await flush();
};

it('queues a voice take with its pitch and closeness and never calls the synchronous route', async () => {
  const request = studio({
    'POST /v1/rvc/quick': () => Response.json(job, { status: 202 }),
    'GET /v1/rvc/quick/job': () => Response.json(job),
  });
  await render();
  expect(button('Replace vocal').disabled).toBe(true);
  click(button('Song:-'));
  expect(button('Replace vocal').disabled).toBe(false);
  click(button('Replace vocal'));
  await flush();
  const [, init] = request.mock.calls.find(([url, options]) => url === '/v1/rvc/quick' && options?.method === 'POST')!;
  expect(JSON.parse(String(init?.body))).toEqual({ song_id: 'song', voice_id: 'voice-1', backend: 'auto', semitone_shift: 0, retrieval_blend: 0 });
  expect(request.mock.calls.some(([url]) => url === '/v1/rvc/apply')).toBe(false);
  expect(host.textContent).toContain('Queued');
});

it.each([
  { scenario: 'without bounds for an untrimmed 60-second sample', trim: false, bounds: {} },
  { scenario: 'with the manually applied bounds', trim: true, bounds: { start_seconds: 10, end_seconds: 30 } },
])('queues a take from a library vocal sample $scenario', async ({ trim, bounds }) => {
  const request = studio({ 'POST /v1/rvc/quick': () => Response.json({ ...job, label: 'by sample “Anna”' }, { status: 202 }) });
  await render();
  click(button('Song:-'));
  click(host.querySelector<HTMLElement>('[role="radio"][data-value="sample"]')!);
  click(button('Sample:-'));
  if (trim) {
    click(button('Change the piece'));
    click(button('Apply trim'));
  }
  click(button('Replace vocal'));
  await flush();
  const [, init] = request.mock.calls.find(([url, options]) => url === '/v1/rvc/quick' && options?.method === 'POST')!;
  expect(JSON.parse(String(init?.body))).toEqual({ song_id: 'song', reference: {
    song_id: 'sample', ...bounds, separate: true, title: 'Anna', model: 'seed_vc',
  } });
});

it('tells a refusal by its code in the window’s language and offers the repeat', async () => {
  studio({ 'POST /v1/rvc/quick': () => Response.json({ error: 'raw', code: 'song_trashed' }, { status: 409 }) });
  await render();
  click(button('Song:-'));
  click(button('Replace vocal'));
  await flush();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('The song is in the trash.');
  expect(host.querySelector('[role="alert"]')?.textContent).not.toContain('raw');
});

it('answers a version that already exists with an Open action instead of a new take', async () => {
  const same = { ...job, status: 'completed', existing_take_id: 'old', take: { song_id: 'old', audio_url: '/v1/library/media/old' } };
  studio({ 'POST /v1/rvc/quick': () => Response.json(same, { status: 202 }) });
  await render();
  click(button('Song:-'));
  click(button('Replace vocal'));
  await flush();
  expect(host.textContent).toContain('This version already exists');
  expect(button('Open')).toBeDefined();
});

it('says a voice is training before the button is pressed, and not otherwise', async () => {
  const request = studio({});
  act(() => root.render(<RvcReplace voices={[voice]} onOpenPick={vi.fn()} trainingActive />));
  await flush();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('A voice is training now');
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  act(() => root.render(<RvcReplace voices={[voice]} onOpenPick={vi.fn()} />));
  await flush();
  expect(host.textContent).not.toContain('A voice is training now');
});

it('opens on the sample choice when sent there from the training tab', async () => {
  studio({});
  act(() => root.render(<RvcReplace voices={[voice]} onOpenPick={vi.fn()} initialKind="sample" />));
  await flush();
  expect(host.querySelector('[role="radio"][data-value="sample"]')?.getAttribute('aria-checked')).toBe('true');
});
