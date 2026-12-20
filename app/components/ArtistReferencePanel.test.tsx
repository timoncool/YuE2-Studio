import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ArtistReferencePanel } from './ArtistReferencePanel';

const library = vi.hoisted(() => ({ loaded: false, error: null as Error | null, songs: [] as {
  id: string; title: string; ditModel: string; nativeReplayAvailable: boolean; audioUrl: string;
}[] }));
vi.mock('./LibrarySongPicker', () => ({ useFinishedSongs: () => library }));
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
