import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { soundSourceStrings } from '../../i18n/soundSource';
import { RefTrim } from './RefTrim';

vi.mock('../../context/I18nContext', () => ({ useI18n: () => ({ language: 'en' }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.unstubAllGlobals(); });

class TestSource {
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

function mockAudio(duration: number) {
  const players: TestSource[] = [];
  const gains: { value: number }[] = [];
  const buffers: object[] = [];
  const resume = vi.fn(async (): Promise<void> => {});
  vi.stubGlobal('AudioContext', class {
    async decodeAudioData() {
      const buffer = { duration, getChannelData: () => new Float32Array(160).fill(0.5) };
      buffers.push(buffer);
      return buffer;
    }
    createGain() {
      const gain = { value: 1 };
      gains.push(gain);
      return { gain, connect: vi.fn() };
    }
    createBufferSource() {
      const source = new TestSource();
      players.push(source);
      return source;
    }
    resume = resume;
    async close() {}
  });
  return { players, gains, buffers, resume };
}

async function mountTrim(initial: [number, number], duration = 8, min = 0.5, limit = 8, wholeSeconds = false) {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onApply = vi.fn();
  const { players } = mockAudio(duration);
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1])));
  const render = (url: string, busy = false, bounds = initial) => act(async () => root.render(
    <RefTrim url={url} initial={bounds} busy={busy} min={min} limit={limit} onApply={onApply}
      wholeSeconds={wholeSeconds} maxStart={wholeSeconds ? 360 : undefined} />
  ));
  await render('/a');
  const wave = host.querySelector('svg[viewBox="0 0 480 40"]') as SVGSVGElement;
  const bounds = vi.spyOn(wave, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 400, 40));
  wave.setPointerCapture = vi.fn();
  const pointer = (type: string, clientX: number, pointerId = 1) => act(() => {
    const event = new MouseEvent(type, { bubbles: true, clientX });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    wave.dispatchEvent(event);
  });
  const sliders = () => [...host.querySelectorAll<HTMLInputElement>('input[type=range]')].slice(0, 2);
  const values = () => sliders().map(input => input.valueAsNumber);
  const apply = () => [...host.querySelectorAll('button')].find(button => button.textContent === soundSourceStrings.en.trimApply)!;
  const listen = () => act(() => {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${soundSourceStrings.en.trimListen}"]`)!.click();
  });
  return { render, wave, bounds, pointer, sliders, values, apply, onApply, players, listen, unmount: () => act(() => root.unmount()) };
}

it('previews and applies the same whole seconds after reverse drag and keyboard input', async () => {
  const trim = await mountTrim([0, 5], 400.2, 5, 30, true);
  try {
    trim.pointer('pointerdown', 461);
    trim.pointer('pointerup', 491);
    expect(trim.values()).toEqual([361, 391]);
    trim.listen();
    expect(trim.players).toHaveLength(0);
    expect(trim.apply().disabled).toBe(true);
    trim.pointer('pointerdown', 490);
    trim.pointer('pointerup', 459);
    expect(trim.values()).toEqual([359, 390]);
    expect(trim.apply().disabled).toBe(true);
    const [start] = trim.sliders();
    expect(start.step).toBe('1');
    expect(start.max).toBe('400');
    expect(start.disabled).toBe(false);
    expect(start.tabIndex).toBe(0);
    act(() => {
      const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
      expect(start.dispatchEvent(arrow)).toBe(true);
      // Simulate the browser's default range action without updating React's value tracker.
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(start, String(start.valueAsNumber + Number(start.step)));
      start.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(trim.values()).toEqual([360, 390]);
    trim.listen();
    expect(trim.players[0].start).toHaveBeenCalledExactlyOnceWith(0, 360, 30);
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(360, 390);
    expect(trim.players[0].stop).toHaveBeenCalledOnce();
  } finally { trim.unmount(); }
});

it('uses only complete seconds on short recordings and never applies a partial fifth second', async () => {
  const trim = await mountTrim([0, 10], 5.9, 5, 30, true);
  try {
    expect(trim.values()).toEqual([0, 5]);
    trim.listen();
    expect(trim.players[0].start).toHaveBeenCalledExactlyOnceWith(0, 0, 5);
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(0, 5);
    const short = mockAudio(4.99);
    await trim.render('/short');
    expect(trim.values()).toEqual([0, 4]);
    expect(trim.apply().disabled).toBe(true);
    trim.listen();
    expect(short.players).toHaveLength(0);
  } finally { trim.unmount(); }
});

it('shows a live selection, captures outside the wave and applies only a valid reverse drag', async () => {
  const trim = await mountTrim([1, 3], 8, 1, 4);
  const { pointer, values, apply } = trim;
  try {
    pointer('pointerdown', 152);
    expect(trim.wave.setPointerCapture).toHaveBeenCalledWith(1);
    pointer('pointermove', 303);
    expect(values()).toEqual([1, 4.1]);
    expect(trim.wave.querySelector('rect')!.getAttribute('x')).toBe('60');
    pointer('pointerup', 600);
    expect(values()).toEqual([1, 8]);
    expect(apply().disabled).toBe(true);
    pointer('pointerdown', 200);
    pointer('pointerup', 210);
    expect(values()).toEqual([2, 2.5]);
    expect(apply().disabled).toBe(true);
    pointer('pointerdown', 275);
    pointer('pointerup', 50);
    expect(values()).toEqual([0, 3.5]);
    expect(trim.players).toHaveLength(0);
    expect(trim.onApply).not.toHaveBeenCalled();
    act(() => apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(0, 3.5);
  } finally { trim.unmount(); }
});

it('keeps committed bounds through cancellation, other pointers, clicks, busy and source changes', async () => {
  const trim = await mountTrim([1, 3]);
  const { pointer, values } = trim;
  try {
    for (const cancel of ['pointercancel', 'lostpointercapture']) {
      pointer('pointerdown', 200);
      pointer('pointermove', 400);
      pointer('pointerdown', 100, 2);
      pointer('pointerup', 500, 2);
      expect(values()).toEqual([2, 6]);
      pointer(cancel, 400);
      pointer('pointerup', 400);
      expect(values()).toEqual([1, 3]);
    }
    pointer('pointerdown', 200);
    pointer('pointerup', 200);
    trim.bounds.mockReturnValueOnce(new DOMRect());
    pointer('pointerdown', 100);
    pointer('pointerup', 400);
    expect(values()).toEqual([1, 3]);
    await trim.render('/a', true);
    pointer('pointerdown', 100);
    pointer('pointerup', 400);
    expect(values()).toEqual([1, 3]);
    await trim.render('/a');
    pointer('pointerdown', 200);
    pointer('pointermove', 400);
    await trim.render('/b');
    expect(values()).toEqual([1, 3]);
    expect(trim.onApply).not.toHaveBeenCalled();
  } finally { trim.unmount(); }
});

it('keeps a fractional recording edge on the slider grid and schedules a bounded half-second preview', async () => {
  const trim = await mountTrim([1, 3], 8.08);
  try {
    trim.pointer('pointerdown', 491);
    trim.pointer('pointerup', 500);
    expect(trim.values()).toEqual([7.5, 8]);
    // Check in integer tenths because the DOM emulator reports a false stepMismatch for this range.
    for (const input of trim.sliders()) {
      expect(input.min).toBe('0');
      expect(input.max).toBe('8');
      expect(input.step).toBe('0.1');
      expect(Number.isInteger(input.valueAsNumber * 10)).toBe(true);
    }
    trim.listen();
    expect(trim.players[0].start).toHaveBeenCalledExactlyOnceWith(0, 7.5, 0.5);
    act(() => trim.players[0].onended!());
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(7.5, 8);
  } finally { trim.unmount(); }
});

it('ignores stale initial bounds on the same source but resets on a different recording', async () => {
  const trim = await mountTrim([1, 3]);
  try {
    trim.pointer('pointerdown', 200);
    trim.pointer('pointerup', 300);
    await trim.render('/a', false, [9, 12]);
    expect(trim.values()).toEqual([2, 4]);
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(2, 4);
    await trim.render('/b', false, [9, 12]);
    expect(trim.values()).toEqual([0, 8]);
  } finally { trim.unmount(); }
});

it('uses only the new duration when the URL and initial bounds change together', async () => {
  const trim = await mountTrim([1, 3], 30, 1, 15);
  try {
    expect(trim.values()).toEqual([1, 3]);
    trim.listen();
    const next = mockAudio(8);
    await trim.render('/short', false, [10, 15]);
    expect(trim.players[0].stop).toHaveBeenCalledOnce();
    expect(trim.values()).toEqual([0, 8]);
    const [start] = trim.sliders();
    expect(start.max).toBe('8');
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(start, '2');
      start.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await trim.render('/short', false, [NaN, Infinity]);
    expect(trim.values()).toEqual([2, 8]);
    trim.listen();
    expect(next.players[0].buffer).toBe(next.buffers[0]);
    expect(next.players[0].start).toHaveBeenCalledExactlyOnceWith(0, 2, 6);
    expect(trim.onApply).not.toHaveBeenCalled();
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(2, 8);
  } finally { trim.unmount(); }
});

it('preserves an applicable selection when same-source initial bounds violate min or limit', async () => {
  const trim = await mountTrim([1, 3], 8, 1, 4);
  try {
    trim.pointer('pointerdown', 200);
    trim.pointer('pointerup', 300);
    for (const bounds of [[0, 8], [0, 0.5]] as [number, number][]) {
      await trim.render('/a', false, bounds);
      expect(trim.values()).toEqual([2, 4]);
      expect(trim.apply().disabled).toBe(false);
    }
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(2, 4);
  } finally { trim.unmount(); }
});

it('accepts a one-pixel drag when it spans nine seconds of an hour-long recording', async () => {
  const trim = await mountTrim([0, 15], 3600, 0.5, 15);
  try {
    trim.pointer('pointerdown', 200);
    trim.pointer('pointermove', 201);
    expect(trim.values()).toEqual([900, 909]);
    trim.pointer('pointerup', 201);
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(900, 909);
  } finally { trim.unmount(); }
});

it('stops old previews on drag and native slider input and listens only to the new bounds', async () => {
  const trim = await mountTrim([1, 3]);
  const { pointer, players, listen } = trim;
  try {
    listen();
    pointer('pointerdown', 200);
    pointer('pointermove', 400);
    expect(players[0].stop).toHaveBeenCalledOnce();
    pointer('pointerup', 400);
    listen();
    expect(players[1].start).toHaveBeenCalledExactlyOnceWith(0, 2, 4);
    const [start, end] = trim.sliders();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const [slider, value] of [[start, '2.1'], [end, '6.1']] as const) {
      expect(slider.labels).toHaveLength(1);
      expect(slider.tabIndex).toBe(0);
      act(() => {
        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        setValue.call(slider, value);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    expect(players[1].stop).toHaveBeenCalledOnce();
    expect(trim.values()).toEqual([2.1, 6.1]);
    listen();
    expect(players[2].start).toHaveBeenCalledExactlyOnceWith(0, 2.1, 6.1 - 2.1);
    expect(players[2].stop).not.toHaveBeenCalled();
    act(() => players[2].onended!());
    expect(players[2].stop).toHaveBeenCalledOnce();
    act(() => trim.apply().click());
    expect(trim.onApply).toHaveBeenCalledExactlyOnceWith(2.1, 6.1);
  } finally { trim.unmount(); }
});

it('never extends a short recording to match a stale initial or the handle gap', async () => {
  const trim = await mountTrim([2, 6], 0.3);
  try {
    trim.pointer('pointerdown', 350);
    trim.pointer('pointerup', 150);
    expect(trim.values()).toEqual([0, 0.3]);
    expect(trim.apply().disabled).toBe(true);
    act(() => trim.apply().click());
    expect(trim.onApply).not.toHaveBeenCalled();
  } finally { trim.unmount(); }
});

it('releases a playing trim when the source changes, preserves mute and ignores the old play result', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const onApply = vi.fn();
  const text = soundSourceStrings.en;
  const request = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4])));
  const { players, gains, buffers, resume } = mockAudio(8);
  let rejectOld = (_error: Error) => {};
  resume.mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectOld = reject; }));
  vi.stubGlobal('fetch', request);
  const key = 'studio.previewVolume';
  const saved = localStorage.getItem(key);
  localStorage.removeItem(key);
  const render = (url: string) => act(async () => root.render(<RefTrim url={url} busy={false} onApply={onApply} />));
  const listen = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${text.trimListen}"]`)!;
  const volume = () => [...host.querySelectorAll<HTMLInputElement>('input')].at(-1)!;

  try {
    await render('/old');
    act(() => listen().click());
    expect(gains[0].value).toBe(0.5);
    expect(players[0].buffer).toBe(buffers[0]);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setValue.call(volume(), '0');
      volume().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(gains[0].value).toBe(0);
    expect(players[0].start).toHaveBeenCalledExactlyOnceWith(0, 0, 8);

    await render('/new');
    expect(players[0].stop).toHaveBeenCalledOnce();
    expect(players[0].onended).toBeNull();
    expect(players[0].disconnect).toHaveBeenCalledOnce();
    await act(async () => { rejectOld(new Error('The old playback was stopped')); });
    act(() => listen().click());
    expect(players[1].buffer).toBe(buffers[1]);
    expect(gains[1].value).toBe(0);
    expect(players[1].start).toHaveBeenCalledExactlyOnceWith(0, 0, 8);
    expect(request.mock.calls).toEqual([['/old'], ['/new']]);
    const apply = [...host.querySelectorAll('button')].find(button => button.textContent === text.trimApply)!;
    act(() => apply.click());
    expect(onApply).toHaveBeenCalledExactlyOnceWith(0, 8);
  } finally {
    act(() => root.unmount());
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
    vi.unstubAllGlobals();
  }
});
