import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ArtistReferencePanel } from './ArtistReferencePanel';
import { setupStatusChanged } from '../services/studioQueries';

const library = vi.hoisted(() => ({ loaded: false, error: null as Error | null, songs: [] as {
  id: string; title: string; ditModel: string; nativeReplayAvailable: boolean; audioUrl: string; fromPerson?: boolean; isGenerating?: boolean;
}[] }));
vi.mock('./LibrarySongPicker', () => ({ useFinishedSongs: () => library }));
vi.mock('../services/studioQueries', () => ({ setupStatusChanged: vi.fn() }));
vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/apiBase', () => ({ apiUrl: (path: string) => 'http://127.0.0.1:8791' + path }));

it('loads only requested library media, stops on close or source changes and saves only the applied draft', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const first = { id: 'one/a ?', title: 'Blue sky', ditModel: 'yue2-cpp', nativeReplayAvailable: true, audioUrl: 'https://external.invalid/song' };
  const second = { ...first, id: 'two', title: 'Snow' };
  library.songs = [first, second, { ...first, id: 'other', ditModel: 'other' }, { ...first, id: 'import', nativeReplayAvailable: false }];
  const request = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal('fetch', request);
  const start = vi.fn();
  const stop = vi.fn();
  vi.stubGlobal('AudioContext', class {
    async decodeAudioData() { return { duration: 12.75, getChannelData: () => new Float32Array(160) }; }
    createGain() { return { gain: { value: 1 }, connect: vi.fn() }; }
    createBufferSource() { return { start, stop, connect: vi.fn(), disconnect: vi.fn() }; }
    async resume() {}
    async close() {}
  });
  const key = 'studio.experimentalYueArtists.v1';
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const change = vi.fn();
  const render = () => act(() => root.render(<ArtistReferencePanel value={null} onChange={change} controlClassName="" />));
  const click = async (name: string) => act(async () => {
    [...host.querySelectorAll('button')].find(button => button.textContent === name)!.click();
  });
  const select = (title: string) => {
    act(() => host.querySelector<HTMLInputElement>('[aria-label="YuE2 song with replay data"]')!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role=option]')];
    expect(options.map(option => option.title)).toEqual(['Blue sky', 'Snow']);
    act(() => options.find(option => option.title === title)!.click());
  };
  const input = (selector: string, value: string) => act(() => {
    const field = host.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const draft = () => [...host.querySelectorAll<HTMLInputElement>('input[type=number]')].map(field => field.valueAsNumber);
  try {
    render();
    act(() => host.querySelector('summary')!.click());
    select('Blue sky');
    expect(request).not.toHaveBeenCalled();
    await click('Select on waveform');
    const scrollArea = host.querySelector('input[type=range]')!.closest('.overflow-y-auto');
    expect(scrollArea?.classList.contains('max-h-[32vh]')).toBe(true);
    expect(scrollArea?.contains(host.querySelector('input[type=number]'))).toBe(true);
    expect(request).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:8791/v1/library/media/one%2Fa%20%3F');
    await click('Listen to the piece');
    expect(start).toHaveBeenLastCalledWith(0, 0, 10);
    await click('close');
    expect(stop).toHaveBeenCalledTimes(1);
    await click('Select on waveform');
    await click('Listen to the piece');
    select('Snow');
    expect(stop).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(2);
    await click('Select on waveform');
    expect(request).toHaveBeenLastCalledWith('http://127.0.0.1:8791/v1/library/media/two');
    input('input[type=range]', '5');
    input('input[maxlength="100"]', 'Winter intro');
    await click('Listen to the piece');
    expect(start).toHaveBeenLastCalledWith(0, 5, 5);
    expect(draft()).toEqual([0, 10]);
    await click('Keep this piece');
    expect(draft()).toEqual([5, 5]);
    expect(change).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBeNull();
    await click('save');
    const reference = { song_id: 'two', start_seconds: 5, length_seconds: 5 };
    expect(change).toHaveBeenCalledExactlyOnceWith(reference);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([{ ...reference, name: 'Winter intro', id: expect.any(String) }]);
    await click('Select on waveform');
    await click('Listen to the piece');
    library.songs = [first];
    render();
    expect(stop).toHaveBeenCalledTimes(4);
    library.songs = [first, second];
    render();
    expect(request).toHaveBeenCalledTimes(4);
    expect(host.querySelector('input[type=range]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(key);
    library.songs = [];
    vi.unstubAllGlobals();
  }
});

it('prepares imports explicitly, controls only its current tokenizer job and waits for readiness', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const recording = { id: 'rec', title: 'Voice', ditModel: 'imported-audio', fromPerson: true,
    nativeReplayAvailable: false, audioUrl: 'https://external.invalid/voice' };
  library.songs = [recording, { ...recording, id: 'other', fromPerson: false },
    { ...recording, id: 'draft', isGenerating: true }, { ...recording, id: 'empty', audioUrl: '' },
    { ...recording, id: 'song', title: 'Song', ditModel: 'yue2-cpp', nativeReplayAvailable: true }];
  const job = { id: 'mine & yours', component_ids: ['tokenizer-q8'], status: 'downloading' as const,
    total_bytes: 2000, downloaded_bytes: 500, error: null };
  const request = vi.fn(async (url: string, _options: RequestInit) =>
    url === '/setup/download' ? Response.json(job, { status: 202 }) : Response.json({}));
  vi.stubGlobal('fetch', request);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  type Setup = NonNullable<React.ComponentProps<typeof ArtistReferencePanel>['setup']>;
  const missing = { ready: false, missing_bytes: 2000000 };
  let updatedAt = 1;
  const render = (active?: Setup['active'], audio_tokenizer: Setup['audio_tokenizer'] = missing) =>
    act(() => root.render(<ArtistReferencePanel value={null} onChange={vi.fn()} controlClassName=""
      setup={{ active, audio_tokenizer }} setupUpdatedAt={updatedAt} />));
  const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(name));
  const prepare = () => button('Prepare recordings');
  const clickTwice = async (button: HTMLButtonElement) => act(async () => { button.click(); button.click(); });
  const titles = () => {
    act(() => host.querySelector<HTMLInputElement>('[role=combobox]')!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role=option]')];
    act(() => options[0].click());
    return options.map(option => option.title);
  };
  try {
    render(null, null);
    act(() => host.querySelector('summary')!.click());
    expect(prepare()).toBeUndefined();
    expect(titles()).toEqual(['Song']);
    render(job);
    expect(prepare()?.disabled).toBe(true);
    expect(button('cancel')).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
    render(null);
    expect(prepare()?.textContent).toContain('2 MB');
    request.mockResolvedValueOnce(new Response('refused', { status: 409 }));
    await clickTwice(prepare()!);
    expect(request).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('409');
    await clickTwice(prepare()!);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith('/setup/download', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ audio_tokenizer: true }),
    }));
    expect(setupStatusChanged).toHaveBeenCalled();
    expect(prepare()?.disabled).toBe(true);
    expect(button('cancel')).toBeUndefined();
    render(job);
    expect(host.querySelector('progress')?.value).toBe(25);
    render(job, { ready: true, missing_bytes: 0 });
    expect(button('cancel')).toBeUndefined();
    render(null, null);
    expect(prepare()).toBeUndefined();
    const songs = library.songs;
    library.songs = [];
    render(job);
    expect(button('cancel')).toBeUndefined();
    library.songs = songs;
    render({ ...job, downloaded_bytes: 1000 });
    expect(host.querySelector('progress')?.value).toBe(50);
    await clickTwice(button('cancel')!);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenLastCalledWith('/setup/cancel?job_id=mine%20%26%20yours',
      expect.objectContaining({ method: 'POST', body: '{}' }));
    render({ ...job, status: 'cancelled' });
    await clickTwice(prepare()!);
    render({ ...job, component_ids: ['backbone'] });
    expect(button('cancel')).toBeUndefined();
    render({ ...job, id: 'another', status: 'completed' });
    const next = { ...job, id: 'next', component_ids: ['tokenizer-f32'] };
    request.mockResolvedValueOnce(Response.json(next, { status: 202 }));
    await clickTwice(prepare()!);
    render(next);
    expect(button('cancel')).toBeDefined();
    render({ ...next, id: 'foreign' });
    expect(button('cancel')).toBeUndefined();
    expect(host.querySelector('progress')).toBeNull();
    render({ ...next, status: 'completed' });
    expect(titles()).toEqual(['Song']);
    render(null);
    let accept!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise<Response>(resolve => { accept = resolve; }));
    await clickTwice(prepare()!);
    const beforeAcceptance = request.mock.calls.length;
    updatedAt++;
    render(null);
    await act(async () => { accept(Response.json(job, { status: 202 })); });
    expect(prepare()?.disabled).toBe(true);
    await clickTwice(prepare()!);
    expect(request).toHaveBeenCalledTimes(beforeAcceptance);
    updatedAt++;
    render(null);
    expect(prepare()?.disabled).toBe(false);
    request.mockImplementationOnce(() => new Promise<Response>(resolve => { accept = resolve; }));
    await clickTwice(prepare()!);
    const observed = { ...job, id: 'observed & active' };
    updatedAt++;
    render(observed);
    await act(async () => { accept(Response.json(observed, { status: 202 })); });
    expect(button('cancel')?.disabled).toBe(false);
    const beforeConflict = request.mock.calls.length;
    vi.mocked(setupStatusChanged).mockClear();
    request.mockResolvedValueOnce(new Response('job changed', { status: 409 }));
    await clickTwice(button('cancel')!);
    expect(request).toHaveBeenCalledTimes(beforeConflict + 1);
    expect(request).toHaveBeenLastCalledWith('/setup/cancel?job_id=observed%20%26%20active',
      expect.objectContaining({ method: 'POST', body: '{}' }));
    expect(setupStatusChanged).toHaveBeenCalledTimes(1);
    expect(button('cancel')).toBeUndefined();
    render({ ...observed, id: 'replacement' });
    expect(button('cancel')).toBeUndefined();
    expect(prepare()?.disabled).toBe(true);
    expect(request.mock.calls.filter(([url]) => url.startsWith('/setup/cancel'))).toHaveLength(2);
    render(null, { ready: true, missing_bytes: 0 });
    expect(titles()).toEqual(['Voice', 'Song']);
    expect(prepare()).toBeUndefined();
  } finally {
    act(() => root.unmount());
    host.remove();
    library.songs = [];
    vi.unstubAllGlobals();
  }
});

it('lets the user remove a stale reference only after a successful library lookup', () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const key = 'studio.experimentalYueArtists.v1';
  const profiles = ['gone', 'another'].map(id => ({ id, name: id, song_id: id, start_seconds: 0, length_seconds: 10 }));
  localStorage.setItem(key, JSON.stringify(profiles));
  const host = document.createElement('div');
  const root = createRoot(host);
  const change = vi.fn();
  const render = () => act(() => root.render(<ArtistReferencePanel value={null} onChange={change} controlClassName="" />));
  const remove = () => Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'delete · gone');
  try {
    render();
    expect(remove()).toBeUndefined();
    library.loaded = true;
    library.error = new Error('offline');
    render();
    expect(remove()).toBeUndefined();
    library.error = null;
    render();
    act(() => remove()!.click());
    expect(remove()).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(profiles.slice(1));
    expect(change).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(key);
    library.loaded = false;
    library.error = null;
  }
});
