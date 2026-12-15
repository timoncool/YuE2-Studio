import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ScoreView } from './ScoreView';

const playback = vi.hoisted(() => ({ seconds: 0 }));
const saveFile = vi.hoisted(() => vi.fn(async (_name: string, _source: { blob: Blob }) => false));

vi.mock('../services/saveFile', () => ({ saveFile }));

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));

vi.mock('./midi/midiSynth', () => ({
  MidiSynth: class {
    get currentTime() { return playback.seconds; }
    async playAlone() {}
    dispose() {}
  },
}));

it('offers ABC with a Unicode filename when score rendering fails, without changing the draft on cancel', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.useFakeTimers();
  saveFile.mockClear();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const abc = 'X:1\nT:Ёлочка\nK:C';
  const option = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')]
    .find(button => button.textContent === name)!;
  try {
    act(() => root.render(<ScoreView abc={abc} title="Ёлочка 60" onChange={onChange} />));
    act(() => { vi.advanceTimersByTime(250); });
    act(() => [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreDownload')!.click());
    expect(option('MIDI').disabled).toBe(true);
    expect(option('PDF').disabled).toBe(true);
    expect(option('.abc').disabled).toBe(false);
    expect(saveFile).not.toHaveBeenCalled();
    await act(async () => option('.abc').click());
    expect(saveFile).toHaveBeenCalledOnce();
    const [name, { blob }] = saveFile.mock.calls[0];
    expect(name).toBe('Ёлочка 60.abc');
    expect(blob.type).toBe('text/vnd.abc');
    expect(await blob.text()).toBe(`${abc}\n`);
    expect(onChange).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([1, 1.5])('follows the playing line without moving the window at %sx interface scale', async zoom => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.report([{ isIntersecting: true }]); }
    disconnect() {}
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });

  const previousZoom = document.documentElement.style.zoom;
  document.documentElement.style.zoom = String(zoom);
  const startingScroll = window.scrollY;
  const windowScrollTo = vi.spyOn(window, 'scrollTo');
  const windowScrollBy = vi.spyOn(window, 'scrollBy');
  const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  playback.seconds = 0;

  const container = document.createElement('div');
  container.style.overflowY = 'auto';
  document.body.append(container);
  const root = createRoot(container);
  try {
    const abc = `X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:C\n${'CDEF|'.repeat(16)}`;
    act(() => root.render(<ScoreView abc={abc} />));
    const frame = container.querySelector('.score-view')!.parentElement!;
    frame.style.overflowY = 'auto';
    Object.defineProperties(frame, {
      clientHeight: { value: 100 },
      clientTop: { value: 2 },
      scrollHeight: { value: 320 },
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === frame) return new DOMRect(0, 20, 400 * zoom, 104 * zoom);
      const noteTop = this.classList.contains('abcjs-l0') ? 30 : 152;
      return new DOMRect(0, 20 + (noteTop - frame.scrollTop) * zoom, 10 * zoom, 10 * zoom);
    });

    act(() => { vi.advanceTimersByTime(250); });
    const listen = [...container.querySelectorAll('button')].find(button => button.textContent === 'scoreListen')!;
    expect(listen.disabled).toBe(false);
    await act(async () => { listen.click(); });
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(frame.scrollTop).toBe(0);

    playback.seconds = 31;
    act(() => { vi.advanceTimersToNextFrame(); });
    expect(frame.scrollTop).toBe(60);
    expect(container.scrollTop).toBe(0);
    expect(window.scrollY).toBe(startingScroll);
    expect(windowScrollTo).not.toHaveBeenCalled();
    expect(windowScrollBy).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    container.remove();
    document.documentElement.style.zoom = previousZoom;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
