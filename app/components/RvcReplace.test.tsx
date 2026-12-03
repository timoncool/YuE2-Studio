import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RvcReplace } from './RvcReplace';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({
  libraryChanged: vi.fn(),
  useLibrarySongs: () => ({ data: [
    { id: 'song', title: 'Song', durationSeconds: 120 },
    { id: 'other-song', title: 'Other song', durationSeconds: 120 },
  ], isSuccess: true }),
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
const replaceHint = () => {
  const id = button('Replace vocal').getAttribute('aria-describedby');
  return id ? document.getElementById(id)?.textContent : undefined;
};
const click = (element: Element) => act(() => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const voice = { id: 'voice-1', model_name: 'v.pth', index_name: 'v.index', version: 2 };
const job = { id: 'job', kind: 'take', song_id: 'song', label: 'v.pth', status: 'queued', take: null, existing_take_id: null, code: null, detail: null, request: { song_id: 'song' } };

function studio(answers: Record<string, (init?: RequestInit) => Response>) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const answer = answers[`${init?.method ?? 'GET'} ${url}`];
    if (answer) return answer(init);
    if (url === '/v1/rvc/apply/setup') return Response.json({ effective_backend: 'audio.cpp', installing: false, backends: {
      'vocal-fast-rs': { ready: false, runtime: null }, 'audio.cpp': { ready: true },
    } });
    if (url === '/v1/seed-vc') return Response.json({ ready: true, model_ready: true, runtime_ready: true, bytes: 1, missing_bytes: 0, installable: true,
      model_source_url: '', soulx: { ready: true, model_ready: true, soxr_ready: true, bytes: 1, missing_bytes: 0, installable: true } });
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

const render = async (props: Partial<ComponentProps<typeof RvcReplace>> = {}) => {
  act(() => root.render(<RvcReplace voices={[voice]} onOpenPick={vi.fn()} {...props} />));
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
  expect(replaceHint()).toBe('Choose a song to replace its vocals.');
  click(button('Song:-'));
  expect(button('Replace vocal').disabled).toBe(false);
  expect(replaceHint()).toBeUndefined();
  click(button('Replace vocal'));
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('Wait for the current vocal operation to finish.');
  await flush();
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('Wait for the current vocal operation to finish.');
  const [, init] = request.mock.calls.find(([url, options]) => url === '/v1/rvc/quick' && options?.method === 'POST')!;
  expect(JSON.parse(String(init?.body))).toEqual({ song_id: 'song', voice_id: 'voice-1', backend: 'auto', semitone_shift: 0, retrieval_blend: 0 });
  expect(request.mock.calls.some(([url]) => url === '/v1/rvc/apply')).toBe(false);
  expect(host.textContent).toContain('Queued');
});

it.each([
  { voices: null, selection: voice.id, hint: 'Waiting for the voice list.', catalog: false },
  { voices: [voice], selection: null, hint: 'Choose a voice for the replacement.', catalog: false },
  { voices: [], selection: null, hint: 'No voices installed. Pick one to download.', catalog: true },
  { voices: [voice], selection: 'missing-voice', hint: 'The saved voice isn’t installed. Download it or choose another.', catalog: true },
])('explains unavailable voice input: $hint', async ({ voices, selection, hint, catalog }) => {
  studio({});
  if (selection === null) localStorage.removeItem('studio.rvc.voiceId');
  else localStorage.setItem('studio.rvc.voiceId', selection);
  const onOpenPick = vi.fn();
  await render({ initialSongId: 'song', voices, onOpenPick });
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe(hint);
  if (catalog) {
    click(button('Open voice catalog'));
    expect(onOpenPick).toHaveBeenCalledOnce();
  }
});

it('says it is checking the engine before setup is known', async () => {
  studio({});
  act(() => root.render(<RvcReplace voices={[voice]} initialSongId="song" onOpenPick={vi.fn()} />));
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('Checking conversion backends…');
  await flush();
  expect(button('Replace vocal').disabled).toBe(false);
  expect(replaceHint()).toBeUndefined();
  expect(host.textContent).not.toContain('Checking conversion backends…');
});

it('offers a retry if the engine check failed', async () => {
  const setup = vi.fn()
    .mockImplementationOnce(() => Response.json({ error: 'Unavailable' }, { status: 503 }))
    .mockImplementation(() => Response.json({
      effective_backend: 'audio.cpp', installing: false,
      backends: { 'vocal-fast-rs': { ready: false, runtime: null }, 'audio.cpp': { ready: true } },
    }));
  studio({ 'GET /v1/rvc/apply/setup': setup });
  await render({ initialSongId: 'song' });
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('Couldn’t check the engine. Try again.');
  click(button('Retry checking components'));
  await flush();
  expect(setup).toHaveBeenCalledTimes(2);
  expect(button('Replace vocal').disabled).toBe(false);
  expect(replaceHint()).toBeUndefined();
});

it('keeps Replace vocal visible and offers the existing engine download until the engine is ready', async () => {
  let ready = false;
  const request = studio({
    'GET /v1/rvc/apply/setup': () => Response.json({
      effective_backend: ready ? 'audio.cpp' : null, installing: false,
      backends: { 'vocal-fast-rs': { ready: false, runtime: null }, 'audio.cpp': { ready } },
    }),
    'POST /v1/rvc/apply/setup': () => {
      ready = true;
      return Response.json({});
    },
  });
  await render({ initialSongId: 'song' });
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('The voice engine isn’t ready. Install it or choose another.');
  click(button('Download'));
  await flush();
  expect(request).toHaveBeenCalledWith('/v1/rvc/apply/setup', { method: 'POST' });
  expect(button('Replace vocal').disabled).toBe(false);
  expect(replaceHint()).toBeUndefined();
});

it('names the sample model when it is the missing engine', async () => {
  studio({
    'GET /v1/seed-vc': () => Response.json({ ready: false, installable: true, missing_bytes: 1, model_source_url: '' }),
  });
  await render({ initialSongId: 'song', initialKind: 'sample' });
  click(button('Sample:-'));
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('The sample model isn’t ready. Install it or choose another.');
});

it.each([
  { scenario: 'without bounds for an untrimmed 60-second sample', trim: false, bounds: {} },
  { scenario: 'with the manually applied bounds', trim: true, bounds: { start_seconds: 10, end_seconds: 30 } },
])('queues a take from a library vocal sample $scenario', async ({ trim, bounds }) => {
  const request = studio({ 'POST /v1/rvc/quick': () => Response.json({ ...job, label: 'by sample “Anna”' }, { status: 202 }) });
  await render();
  click(button('Song:-'));
  click(host.querySelector<HTMLElement>('[role="radio"][data-value="sample"]')!);
  expect(button('Replace vocal').disabled).toBe(true);
  expect(replaceHint()).toBe('Record or choose a vocal sample.');
  click(button('Sample:-'));
  expect(button('Replace vocal').disabled).toBe(false);
  expect(replaceHint()).toBeUndefined();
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

it('compares the resumed take against its source without changing the song picked in the form', async () => {
  studio({
    'GET /v1/rvc/quick': () => Response.json([job]),
    'GET /v1/rvc/quick/job': () => Response.json({ ...job, status: 'completed',
      take: { song_id: 'new-take', audio_url: '/v1/library/media/new-take' },
    }),
  });
  await render({ initialSongId: 'other-song' });
  expect(button('Song:Other song')).toBeDefined();
  const result = host.querySelector('section[aria-label="Vocal replacements"]')!;
  expect(result.querySelector('p')?.textContent).toBe('Song · v.pth');
  expect([...result.querySelectorAll('audio')].map(audio => audio.getAttribute('src'))).toEqual([
    '/v1/library/media/song', '/v1/library/media/new-take',
  ]);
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
