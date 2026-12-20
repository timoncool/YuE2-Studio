import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PreviewVolume, usePreviewVolume } from './PreviewVolume';

let language: 'en' | 'sl';
vi.mock('../../context/I18nContext', () => ({
  useI18n: () => ({ language }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const storageKey = 'studio.previewVolume';
let host: HTMLDivElement;
let root: Root;

function Preview({ audio = null }: { audio?: HTMLAudioElement | null }) {
  const player = useRef(audio);
  const [volume, setVolume] = usePreviewVolume(player);
  return <PreviewVolume value={volume} onChange={setVolume} />;
}

beforeEach(() => {
  language = 'en';
  localStorage.removeItem(storageKey);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  localStorage.removeItem(storageKey);
});

function mount(audio?: HTMLAudioElement) {
  act(() => root.render(<Preview audio={audio} />));
}

function slider() {
  return host.querySelector<HTMLInputElement>('input[type=range]')!;
}

function changeVolume(percent: number) {
  const input = slider();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(input, String(percent));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('keeps the source and trim previews in sync without restarting either player', () => {
  const a = new Audio();
  const b = new Audio();
  act(() => root.render(<><Preview audio={a} /><Preview audio={b} /></>));
  changeVolume(13);
  expect([a.volume, b.volume]).toEqual([0.13, 0.13]);
  expect([...host.querySelectorAll('input')].map(input => input.value)).toEqual(['13', '13']);
});

it('labels the slider in Slovenian with the current volume', () => {
  language = 'sl';
  mount();
  changeVolume(37);
  expect(slider().labels?.[0].textContent).toBe('Glasnost predogleda: 37%');
});

it('shows 50% in a new profile', () => {
  mount();
  expect(slider().value).toBe('50');
  expect(host.textContent).toContain('Preview volume: 50%');
});

it('updates the playing audio without replaying it and remembers mute after remount', () => {
  const audio = new Audio();
  const play = vi.spyOn(audio, 'play').mockResolvedValue(undefined);
  void audio.play();
  mount(audio);

  changeVolume(75);
  expect(audio.volume).toBe(0.75);
  expect(localStorage.getItem(storageKey)).toBe('0.75');
  changeVolume(0);
  expect(audio.volume).toBe(0);
  expect(play).toHaveBeenCalledOnce();

  act(() => root.unmount());
  root = createRoot(host);
  mount();
  expect(slider().value).toBe('0');
});

it.each(['', ' ', 'invalid', 'Infinity', '-1', '1.1'])('defaults to 50%% for invalid storage value "%s"', stored => {
  localStorage.setItem(storageKey, stored);
  mount();
  expect(slider().value).toBe('50');
});

it('defaults to 50% and stays adjustable when storage is unavailable', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Blocked'); });
  const audio = new Audio();
  mount(audio);
  expect(slider().value).toBe('50');
  changeVolume(75);
  expect(audio.volume).toBe(0.75);
  expect(slider().value).toBe('75');
});

it('renders on the server without a window', () => {
  vi.stubGlobal('window', undefined);
  expect(renderToString(<Preview />)).toContain('value="50"');
});
