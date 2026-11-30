import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiUrl } from '../../services/apiBase';
import { AUDIO_ACCEPT } from '../../services/audioFiles';
import { SoundSource } from './SoundSource';

const { useLibrarySongs } = vi.hoisted(() => ({ useLibrarySongs: vi.fn() }));
vi.mock('../../services/studioQueries', () => ({ useLibrarySongs }));
vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const fetchAudio = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'imported', title: 'Imported sound' }) }));

beforeEach(() => {
  localStorage.removeItem('studio.soundSource.sound-source-test');
  useLibrarySongs.mockReturnValue({ isSuccess: true, data: [], error: null });
  fetchAudio.mockClear();
  vi.stubGlobal('fetch', fetchAudio);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function mount(props: Partial<React.ComponentProps<typeof SoundSource>> = {}) {
  act(() => root.render(<SoundSource place="sound-source-test" label="Reference"
    sources={['library', 'file']} value={null} onChange={vi.fn()} {...props} />));
}

function chooseFile(name: string) {
  const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File(['audio'], name)] });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

it.each(['a.mp4', 'a.MP4'])('imports %s into the library', async name => {
  const onChange = vi.fn();
  mount({ defaultSource: 'file', onChange });
  expect(host.querySelector<HTMLInputElement>('input[type=file]')?.accept).toBe(AUDIO_ACCEPT);
  expect(host.textContent).toContain('The file is added to the library.');
  await act(async () => chooseFile(name));
  expect(fetchAudio).toHaveBeenCalledWith(apiUrl('/v1/library/import'), { method: 'POST', body: expect.any(FormData) });
  expect(onChange).toHaveBeenCalledWith({ songId: 'imported', title: 'Imported sound', origin: 'file' });
});

it('refuses a.opus without importing it', () => {
  mount({ defaultSource: 'file' });
  act(() => chooseFile('a.opus'));
  expect(host.textContent).toContain('a.opus is not a sound file.');
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('shows the library pick after switching to File and clears it with Replace', () => {
  const onChange = vi.fn();
  useLibrarySongs.mockReturnValue({ isSuccess: true, data: [{ id: 's1', title: 'Reference track', audioUrl: '/s1.wav' }], error: null });
  mount({ value: { songId: 's1', title: '', origin: 'library' }, onChange });
  act(() => host.querySelector<HTMLButtonElement>('[role=radio][data-value=file]')!.click());
  expect(host.textContent).toContain('Reference track');
  const replace = [...host.querySelectorAll('button')].find(button => button.textContent === 'Replace');
  act(() => replace!.click());
  expect(onChange).toHaveBeenCalledWith(null);
});

it('does not highlight or import a drop while disabled', () => {
  mount({ defaultSource: 'file', disabled: true });
  const zone = host.querySelector('input[type=file]')!.parentElement!;
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File(['audio'], 'a.wav')] } });
  act(() => { zone.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true })); });
  expect(zone.textContent).not.toContain('Release the file');
  act(() => { zone.dispatchEvent(drop); });
  expect(fetchAudio).not.toHaveBeenCalled();
});

it('shows the library load failure and retries the query', () => {
  const refetch = vi.fn();
  useLibrarySongs.mockReturnValue({ isSuccess: false, error: new Error('Library unavailable'), refetch });
  mount();
  const alert = host.querySelector('[role=alert]')!;
  expect(alert.textContent).toContain('Could not load the songs');
  expect(host.textContent).not.toContain('The library is empty');
  const retry = [...alert.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  act(() => retry!.click());
  expect(refetch).toHaveBeenCalledOnce();
});

it('omits the excluded track from the library options', () => {
  useLibrarySongs.mockReturnValue({ isSuccess: true, error: null, data: [
    { id: 's1', title: 'Excluded track', audioUrl: '/s1.wav', ditModel: 'imported-audio' },
    { id: 's2', title: 'Other track', audioUrl: '/s2.wav', ditModel: 'imported-audio' },
  ] });
  mount({ exclude: ['s1'] });
  act(() => host.querySelector<HTMLInputElement>('[role=combobox]')!.click());
  expect([...document.querySelectorAll('[role=option]')].map(option => option.textContent)).toEqual(['Other track']);
});
