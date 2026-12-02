import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import catalogue from '../../docs/components/1/components.json';

const bundled = catalogue.voices;
import { I18nProvider } from '../context/I18nContext';
import { VoicesPage } from './VoicesPage';
import { MidiTool } from './midi/MidiTool';
import { toolDevicesFixture } from './toolDevicesFixture';

vi.mock('./VoiceTraining', () => ({ VoiceTraining: () => null }));

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

it('browses the voice catalogue and chooses an installed RVC voice', async () => {
  const high = bundled.voices.find(voice => voice.id === 'rvc-50ea3d733073550ef6f7')!;
  const drive = bundled.voices.find(voice => voice.id === 'rvc-5c72b2f2447908b9df55')!;
  const installed = { id: 'installed-tapok', model_name: 'voice.pth', index_name: 'voice.index',
    version: 2, origin: { name: high.name } };
  let refreshes = 0;
  const updatedName = `${high.name} (updated)`;
  const fetchStudio = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/rvc/catalog/refresh') {
      expect(init?.method).toBe('POST');
      refreshes += 1;
      return refreshes === 1 ? Response.json({ voices: bundled.voices.length, source: 'signed' })
        : Response.json({ error: 'Offline' }, { status: 503 });
    }
    if (url === '/v1/rvc/voices') return Response.json([installed]);
    if (url === '/v1/rvc/catalog') {
      const list = bundled.voices.map(voice => ({
        ...voice, installed_id: voice.id === high.id ? installed.id : null,
        name: refreshes && voice.id === high.id ? updatedName : voice.name,
        sample_audio_url: 'sample' in voice ? `/v1/rvc/catalog/sample/${voice.id}` : null,
      }));
      return Response.json(list);
    }
    if (url === '/v1/library/songs') return Response.json([]);
    if (url === '/v1/separation/status') return Response.json({ run: null, model: { installed: false }, stems: [] });
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    return Response.json(null);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    act(() => root.render(<QueryClientProvider client={query}><I18nProvider><VoicesPage /></I18nProvider></QueryClientProvider>));
    await flush();
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Voices')!.click());
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(radio => radio.textContent === 'Catalogue')!.click());
    await flush();
    const details = host;
    expect(localStorage.getItem('studio.rvc.voiceId')).toBeNull();
    expect(host.querySelector('h3')?.textContent).toBe('Voice catalogue');
    expect(details.querySelectorAll('li')).toHaveLength(40);
    expect(details.textContent).toContain(`Showing 40 of ${bundled.voices.length.toLocaleString('en')} voices`);
    const search = details.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(search), 'value')!.set!;
    act(() => {
      setValue.call(search, 'Radio Tapok');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(details.textContent).toContain(high.name);
    expect(details.textContent).toContain(drive.name);
    act(() => { details.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Vocal style"]')!.click(); });
    act(() => { [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Vocal style"] [role="option"]')].find(option => option.textContent === 'High')!.click(); });
    expect(details.querySelectorAll('li')).toHaveLength(1);
    expect(details.textContent).toContain(high.name);
    expect(details.textContent).not.toContain(drive.name);
    expect(details.querySelector('li button[aria-label^="Play source demo"]')).toBeNull();
    const select = details.querySelector<HTMLButtonElement>('li button[aria-label^="Select "]')!;
    expect(select.textContent).toBe('Select');
    expect(select.disabled).toBe(false);
    act(() => { select.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    expect(localStorage.getItem('studio.rvc.voiceId')).toBe(installed.id);
    expect(fetchStudio.mock.calls.some(([path]) => path === '/v1/rvc/catalog/install')).toBe(false);
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Replace');
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Voices')!.click());
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(radio => radio.textContent === 'Catalogue')!.click());
    await flush();
    const again = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      setValue.call(again, 'Radio Tapok');
      again.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { details.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Vocal style"]')!.click(); });
    act(() => { [...document.querySelectorAll<HTMLElement>('[role="listbox"][aria-label="Vocal style"] [role="option"]')].find(option => option.textContent === 'High')!.click(); });
    const refresh = [...details.querySelectorAll('button')].find(button => button.textContent === 'Update catalog')!;
    act(() => refresh.click());
    await flush();
    expect(details.textContent).toContain('Catalog updated');
    expect(details.querySelectorAll('li')).toHaveLength(1);
    expect(details.textContent).toContain(updatedName);
    act(() => refresh.click());
    await flush();
    expect(details.querySelector('[role=alert]')?.textContent).toContain('Could not update the catalog.');
    expect(details.querySelectorAll('li')).toHaveLength(1);
    expect(details.textContent).toContain(updatedName);

    const clear = [...details.querySelectorAll('button')].find(button => button.textContent === 'Clear filters')!;
    act(() => clear.click());
    act(() => [...details.querySelectorAll('label')].find(label => label.textContent === 'With a source demo')!.querySelector('input')!.click());
    expect(details.querySelectorAll('li')).toHaveLength(37);
    expect(details.querySelector('audio')).toBeNull();
    const play = [...details.querySelectorAll('button')].find(button => button.textContent === 'Play source demo')!;
    act(() => play.click());
    const audio = details.querySelector('audio')!;
    expect(audio.getAttribute('src')).toContain('/v1/rvc/catalog/sample/');
    act(() => audio.dispatchEvent(new Event('error')));
    expect(details.textContent).toContain('Demo unavailable. Try again.');
    const retry = [...details.querySelectorAll('button')].find(button => button.textContent === 'Play source demo')!;
    act(() => retry.click());
    expect(details.querySelector('audio')).not.toBeNull();
    expect(fetchStudio.mock.calls.some(([path]) => path === '/v1/rvc/catalog/install')).toBe(false);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    localStorage.removeItem('studio.rvc.voiceId');
    vi.unstubAllGlobals();
  }
});

it('queues the selected RVC voice on the track it was opened for and follows the job to its saved version', async () => {
  const track = { id: 'source-song', audio_path: 'source.wav', title: 'RVC source song', engine_id: 'manual',
    caption: '', lyrics: '', metadata: {}, generation_settings: {}, source: 'manual' };
  const voice = { id: 'installed-voice', model_name: 'voice.pth', index_name: null, version: 1 };
  const job = { id: 'job-1', kind: 'take', song_id: track.id, label: 'voice.pth', status: 'queued', waiting: 'song',
    take: null, existing_take_id: null, code: null, detail: null, request: { song_id: track.id, voice_id: voice.id } };
  let answers = 0;
  const fetchStudio = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/v1/rvc/voices') return Response.json([voice]);
    if (url === '/v1/library/songs') return Response.json([track]);
    if (url === '/v1/rvc/apply/setup') return Response.json({ effective_backend: 'audio.cpp', installing: false, backends: {
      'vocal-fast-rs': { ready: false }, 'audio.cpp': { ready: true },
    } });
    if (url === '/v1/rvc/quick' && _init?.method === 'POST') return Response.json(job, { status: 202 });
    if (url === '/v1/rvc/quick/job-1') {
      answers += 1;
      return Response.json(answers === 1 ? { ...job, status: 'converting', waiting: undefined } : { ...job, status: 'completed', waiting: undefined,
        take: { song_id: 'new-take', audio_url: '/v1/library/media/new-take', effective_backend: 'audio.cpp' } });
    }
    return Response.json(null);
  });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  localStorage.setItem('studio.rvc.voiceId', voice.id);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const onDisplayedJobChange = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={query}><I18nProvider>
      <VoicesPage initialSongId={track.id} onDisplayedJobChange={onDisplayedJobChange} />
    </I18nProvider></QueryClientProvider>));
    await advance(5);
    const tabs = [...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent);
    expect(tabs).toEqual(['Replace', 'Voices', 'Your voice']);
    expect(host.querySelector('h1')?.nextElementSibling?.tagName).not.toBe('P');
    expect(host.querySelector<HTMLInputElement>('input[role="combobox"]')?.value).toBe(track.title);
    const button = [...host.querySelectorAll('button:not([role="tab"])')].find(entry => entry.textContent === 'Replace vocal') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    act(() => button.click());
    await advance(5);
    const [, request] = fetchStudio.mock.calls.find(([url, init]) => url === '/v1/rvc/quick' && init?.method === 'POST')!;
    expect(JSON.parse(String(request?.body))).toMatchObject({ song_id: track.id, voice_id: voice.id, backend: 'auto', semitone_shift: 0 });
    expect(fetchStudio.mock.calls.some(([url]) => url === '/v1/rvc/apply')).toBe(false);
    expect(host.textContent).toContain('RVC source song · voice.pth');
    expect(host.textContent).toContain('Replacing the vocal');
    expect([...host.querySelectorAll('button')].some(entry => entry.textContent === 'Cancel')).toBe(true);
    expect(onDisplayedJobChange).toHaveBeenLastCalledWith(job.id);
    await advance(1300);
    expect(host.textContent).toContain('New version saved');
    expect([...host.querySelectorAll('button')].some(entry => entry.textContent === 'Open in the library')).toBe(true);
    expect(onDisplayedJobChange).toHaveBeenLastCalledWith(job.id);
    act(() => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === 'Your voice')!.click());
    expect(onDisplayedJobChange.mock.calls).toEqual([[job.id], [null]]);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    localStorage.removeItem('studio.rvc.voiceId');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('makes a song only from MIDI loaded for the selected track', async () => {
  const notes = { file: 'notes.mid', size: null, instruments: [], notes: [] };
  let finishSecondMidi!: (response: Response) => void;
  const secondMidi = new Promise<Response>(resolve => { finishSecondMidi = resolve; });
  const fetchStudio = vi.fn(async (url: string) => {
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/library/songs/first/midi') return Response.json(notes);
    if (url === '/v1/library/songs/second/midi') return secondMidi;
    if (url === '/v1/library/songs/second') return Response.json({ id: 'second', title: 'Second track' });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onCover = vi.fn();
  window.addEventListener('yue:cover-midi', onCover);
  const showTrack = (songId: string, songTitle: string) => act(async () => {
    root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId={songId} songTitle={songTitle} />
    </I18nProvider></QueryClientProvider>);
  });
  const makeSong = () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Song from notes')!;
  try {
    await showTrack('first', 'First track');
    expect(makeSong().disabled).toBe(false);

    await showTrack('second', 'Second track');
    expect(makeSong()).toBeUndefined();
    expect(fetchStudio.mock.calls.some(([url]) => url === '/v1/library/songs/second')).toBe(false);
    expect(onCover).not.toHaveBeenCalled();

    await act(async () => finishSecondMidi(Response.json(notes)));
    expect(makeSong().disabled).toBe(false);
    await act(async () => makeSong().click());
    expect(fetchStudio).toHaveBeenCalledWith('/v1/library/songs/second', { signal: expect.any(AbortSignal) });
    expect(onCover).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: { song: expect.objectContaining({ id: 'second' }) },
    }));
  } finally {
    act(() => root.unmount());
    window.removeEventListener('yue:cover-midi', onCover);
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});

it.each([
  { failure: 'a network error', read: async () => { throw new Error('MIDI request failed'); } },
  { failure: 'an HTTP error', read: async () => new Response(null, { status: 503 }) },
  { failure: 'invalid JSON', read: async () => new Response('invalid JSON') },
])('keeps saved MIDI and offers a retry after transcription hits $failure on refresh', async ({ read }) => {
  const midi = { file: 'notes.mid', size: null, instruments: ['piano'] };
  const note = { pitch: 60, start: 0, end: 1, instrument: 'piano' };
  let run: { song_id: string; started_ms: number; stage: 'reading' | 'done'; done: boolean } | null = null;
  let readMidi = async () => Response.json({ ...midi, notes: [note, { ...note, pitch: 64 }] });
  const fetchStudio = vi.fn(async (url: string, request?: RequestInit) => {
    if (url === '/v1/midi') return Response.json({ run, sizes: [] });
    if (url === '/v1/midi/transcribe' && request?.method === 'POST') {
      run = { song_id: 'source-song', started_ms: 1, stage: 'reading', done: false };
      return Response.json({});
    }
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/library/songs/source-song/midi') return readMidi();
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const button = (label: string, within: ParentNode = host) =>
    [...within.querySelectorAll('button')].find(entry => entry.textContent?.trim() === label);
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  try {
    await act(async () => root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId="source-song" songTitle="Source track" />
    </I18nProvider></QueryClientProvider>));
    await act(async () => button('Make MIDI again')!.click());
    await poll();
    expect(button('Make MIDI again')?.disabled).toBe(true);

    readMidi = read;
    run = { song_id: 'source-song', started_ms: 1, stage: 'done', done: true };
    await poll();
    const alert = host.querySelector('[role="alert"]');
    expect(alert).toHaveProperty('textContent', expect.stringContaining('Could not read the MIDI files'));
    expect(host.textContent).toContain('2 notes');
    expect(button('Save .mid')?.disabled).toBe(false);

    const pianoSolo = button('S')!;
    expect(pianoSolo.parentElement?.textContent).toContain('piano');
    act(() => pianoSolo.click());
    readMidi = async () => Response.json({ ...midi, instruments: ['guitar'], notes: [
      { ...note, instrument: 'guitar' }, { ...note, pitch: 64, instrument: 'guitar' },
    ] });
    await act(async () => button('Retry', alert!)!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('2 notes');
    expect(button('S')?.parentElement?.textContent).toContain('guitar');
    expect(host.contains(pianoSolo)).toBe(false);
    expect(button('Save .mid')?.disabled).toBe(false);

    readMidi = async () => new Response(null, { status: 404 });
    await act(async () => {
      window.dispatchEvent(new CustomEvent('yue:midi-changed', { detail: { songId: 'source-song' } }));
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button('Save .mid')).toBeUndefined();
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('clears the MIDI read error and discards a pending retry after deletion', async () => {
  const midi = { file: 'notes.mid', size: null, instruments: ['piano'],
    notes: [{ pitch: 60, start: 0, end: 1, instrument: 'piano' }] };
  const midiUrl = '/v1/library/songs/source-song/midi';
  let finishRetry!: (response: Response) => void;
  const retry = new Promise<Response>(resolve => { finishRetry = resolve; });
  const readMidi = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(midi))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockReturnValueOnce(retry)
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const fetchStudio = vi.fn(async (url: string, request?: RequestInit) => {
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === midiUrl) {
      if (request?.method === 'DELETE') return new Response(null, { status: 204 });
      return readMidi();
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const buttons = (label: string) =>
    [...host.querySelectorAll('button')].filter(entry => entry.textContent?.trim() === label);
  try {
    await act(async () => root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId="source-song" songTitle="Source track" />
    </I18nProvider></QueryClientProvider>));
    expect(buttons('Save .mid')).toHaveLength(1);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('yue:midi-changed', { detail: { songId: 'source-song' } }));
    });
    await act(async () => buttons('Retry')[0]!.click());
    const retryRequest = fetchStudio.mock.calls.filter(([url]) => url === midiUrl).at(-1)?.[1];
    expect(readMidi).toHaveBeenCalledTimes(3);
    expect(retryRequest?.signal?.aborted).toBe(false);

    act(() => buttons('Delete MIDI')[0]!.click());
    await act(async () => buttons('Delete MIDI')[1]!.click());
    expect(fetchStudio).toHaveBeenCalledWith(midiUrl, { method: 'DELETE' });
    expect.soft(retryRequest?.signal?.aborted).toBe(true);
    expect.soft(buttons('Retry')).toHaveLength(0);
    expect(buttons('Save .mid')).toHaveLength(0);

    await act(async () => finishRetry(Response.json(midi)));
    expect(buttons('Save .mid')).toHaveLength(0);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});

it('clears the deleted preview without aborting the newly selected track’s read', async () => {
  const note = { pitch: 60, start: 0, end: 1, instrument: 'piano' };
  const midi = { file: 'notes.mid', size: null, instruments: ['piano'], notes: [note] };
  const firstUrl = '/v1/library/songs/first/midi';
  const secondUrl = '/v1/library/songs/second/midi';
  let finishDelete!: (response: Response) => void;
  const deletion = new Promise<Response>(resolve => { finishDelete = resolve; });
  let finishSecondRead!: (response: Response) => void;
  const secondRead = new Promise<Response>(resolve => { finishSecondRead = resolve; });
  const fetchStudio = vi.fn(async (url: string, request?: RequestInit) => {
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === firstUrl) return request?.method === 'DELETE' ? deletion : Response.json(midi);
    if (url === secondUrl) return secondRead;
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const showTrack = (songId: string) => act(async () => {
    root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId={songId} songTitle={songId} />
    </I18nProvider></QueryClientProvider>);
  });
  const buttons = (label: string) =>
    [...host.querySelectorAll('button')].filter(entry => entry.textContent?.trim() === label);
  try {
    await showTrack('first');
    expect(buttons('Save .mid')).toHaveLength(1);
    act(() => buttons('Delete MIDI')[0]!.click());
    await act(async () => buttons('Delete MIDI')[1]!.click());
    expect(fetchStudio).toHaveBeenCalledWith(firstUrl, { method: 'DELETE' });

    await showTrack('second');
    const secondRequest = fetchStudio.mock.calls.find(([url]) => url === secondUrl)?.[1];
    await act(async () => finishDelete(new Response(null, { status: 204 })));
    expect(buttons('Save .mid')).toHaveLength(0);
    expect(secondRequest?.signal?.aborted).toBe(false);

    await act(async () => finishSecondRead(Response.json({ ...midi, notes: [note, { ...note, pitch: 64 }] })));
    expect(host.textContent).toContain('2 notes');
    expect(buttons('Save .mid')).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});

it('loads a replacement saved while the MIDI delete response is pending', async () => {
  const note = { pitch: 60, start: 0, end: 1, instrument: 'piano' };
  const midi = { file: 'notes.mid', size: null, instruments: ['piano'], notes: [note] };
  const replacement = { ...midi, instruments: ['guitar'], notes: [{ ...note, instrument: 'guitar' }] };
  const midiUrl = '/v1/library/songs/source-song/midi';
  let finishDelete!: (response: Response) => void;
  const deletion = new Promise<Response>(resolve => { finishDelete = resolve; });
  let finishSaveRead!: (response: Response) => void;
  const saveRead = new Promise<Response>(resolve => { finishSaveRead = resolve; });
  const readMidi = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(Response.json(midi))
    .mockReturnValueOnce(saveRead)
    .mockResolvedValueOnce(Response.json(replacement));
  const fetchStudio = vi.fn(async (url: string, request?: RequestInit) => {
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === midiUrl) return request?.method === 'DELETE' ? deletion : readMidi();
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const buttons = (label: string) =>
    [...host.querySelectorAll('button')].filter(entry => entry.textContent?.trim() === label);
  try {
    await act(async () => root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId="source-song" songTitle="Source track" />
    </I18nProvider></QueryClientProvider>));
    expect(buttons('S')[0]?.parentElement?.textContent).toContain('piano');
    act(() => buttons('Delete MIDI')[0]!.click());
    await act(async () => buttons('Delete MIDI')[1]!.click());
    expect(fetchStudio).toHaveBeenCalledWith(midiUrl, { method: 'DELETE' });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('yue:midi-changed', { detail: { songId: 'source-song' } }));
    });
    expect(readMidi).toHaveBeenCalledTimes(2);
    await act(async () => finishDelete(new Response(null, { status: 204 })));
    await act(async () => finishSaveRead(Response.json(replacement)));
    expect(buttons('S')[0]?.parentElement?.textContent).toContain('guitar');
    expect(buttons('Save .mid')).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});

it('keeps the selected track’s MIDI when a previous track responds late', async () => {
  const midi = { file: 'notes.mid', size: null, instruments: ['piano'] };
  const firstNote = { pitch: 60, start: 0, end: 1, instrument: 'piano' };
  const secondNote = { ...firstNote, pitch: 64 };
  let finishFirstMidi!: (response: Response) => void;
  const firstMidi = new Promise<Response>(resolve => { finishFirstMidi = resolve; });
  const fetchStudio = vi.fn(async (url: string, _request?: RequestInit) => {
    if (url === '/v1/midi') return Response.json({ run: null, sizes: [] });
    if (url === '/v1/tools/devices') return Response.json(toolDevicesFixture);
    if (url === '/v1/library/songs/first/midi') return firstMidi;
    if (url === '/v1/library/songs/second/midi') return Response.json({ ...midi, notes: [firstNote, secondNote] });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchStudio);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.setItem('language', 'en');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const showTrack = (songId: string, songTitle: string) => act(async () => {
    root.render(<QueryClientProvider client={query}><I18nProvider>
      <MidiTool songId={songId} songTitle={songTitle} />
    </I18nProvider></QueryClientProvider>);
  });
  const makeSong = () => [...host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Song from notes');
  try {
    await showTrack('first', 'First track');
    const firstRequest = fetchStudio.mock.calls.find(([url]) => url === '/v1/library/songs/first/midi');
    expect(firstRequest).toBeDefined();

    await showTrack('second', 'Second track');
    expect(host.textContent).toContain('2 notes');
    expect(makeSong()?.disabled).toBe(false);

    await act(async () => finishFirstMidi(Response.json({ ...midi, notes: [firstNote] })));
    expect(host.textContent).toContain('2 notes');
    expect(makeSong()?.disabled).toBe(false);
    expect(firstRequest?.[1]?.signal?.aborted).toBe(true);
  } finally {
    act(() => root.unmount());
    query.clear();
    host.remove();
    localStorage.removeItem('language');
    vi.unstubAllGlobals();
  }
});
