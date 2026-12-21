import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LineTakePanel } from './LineTakePanel';
import { readLineAudio, saveLineCopy } from '../services/lineLibrary';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/apiBase', () => ({ apiUrl: (path: string) => path }));
vi.mock('../services/lineLibrary', () => ({ readLineAudio: vi.fn(), saveLineCopy: vi.fn() }));
const library = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('./LibrarySongPicker', () => ({ useFinishedSongs: () => ({
  songs: ['First ?', 'Third', 'Second'].map(id => ({
    id, title: id === 'Third' ? 'Second' : id, style: 'folk', audioUrl: 'https://external.invalid',
    duration: id === 'Third' ? '0:15' : '0:10', createdAt: new Date('2026-10-20T10:00:00Z'),
    ditModel: 'imported-audio', fromPerson: true })),
  error: library.error,
}) }));

it('edits without continuation, discards stale reads, previews both joins and saves only the reviewed mix', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const fetchMedia = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal('fetch', fetchMedia);
  const start = vi.fn();
  const stop = vi.fn();
  const close = vi.fn();
  let output = new Float32Array(0);
  vi.stubGlobal('AudioContext', class {
    constructor(options?: AudioContextOptions) {
      if (options) expect(options.sampleRate).toBe(48000);
    }
    async decodeAudioData() { return { duration: 10, getChannelData: () => new Float32Array(160) }; }
    createBuffer(_: number, length: number) {
      output = new Float32Array(length);
      return { getChannelData: () => output };
    }
    createGain() { return { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }; }
    createBufferSource() { return { start, stop, connect: vi.fn(), disconnect: vi.fn() }; }
    async resume() {}
    close = close;
  });
  const audio = (seconds: number, value: number) => ({
    sampleRate: 48000, channels: [new Float32Array(seconds * 48000).fill(value)],
  });
  const read = vi.mocked(readLineAudio).mockImplementation(async id => audio(10, id === 'Second' ? 1 : 0));
  const save = vi.mocked(saveLineCopy).mockRejectedValueOnce(new Error('failed')).mockResolvedValue('copy');
  const button = (name: string) => [...host.querySelectorAll('button')].find(node => node.textContent === name)!;
  const click = async (name: string) => act(async () => { button(name).click(); });
  const pick = (label: string, title: string, id: string) => {
    act(() => host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role=option]')];
    const time = new Date('2026-10-20T10:00:00Z').toLocaleString('en');
    expect(options.slice(-2).map(option => option.textContent)).toEqual([
      expect.stringContaining('Second0:15'), expect.stringContaining('Second0:10'),
    ]);
    expect(options.map(option => option.title)).toEqual([
      ...(label === 'Original song' ? [`First ?\n0:10 · ${time} · First ?`] : []),
      `Second\n0:15 · ${time} · Third`, `Second\n0:10 · ${time} · Second`,
    ]);
    act(() => options.find(option => option.title === `${title}\n0:10 · ${time} · ${id}`)!.click());
  };
  const input = (selector: string, index: number, value: string) => act(() => {
    const element = host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(selector)[index];
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const toggle = () => act(async () => {
    host.querySelector('summary')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  try {
    const render = (ready: boolean) => act(() => root.render(<LineTakePanel controlClassName="" onPrepare={vi.fn()}
      form={{ lyrics: '', duration: '', artistReference: null }}
      setup={{ active: null, audio_tokenizer: { ready, missing_bytes: ready ? 0 : 100 } }} />));
    render(false);
    await toggle();
    pick('Original song', 'First ?', 'First ?');
    await click('Select phrase');
    expect(fetchMedia).toHaveBeenCalledExactlyOnceWith('/v1/library/media/First%20%3F');
    input('input[type=range]', 0, '5.5');
    input('input[type=range]', 1, '7.5');
    await click('Keep this piece');
    expect(host.textContent).toContain('5.5 – 7.5');
    expect(host.querySelector('textarea')).toBeNull();
    const offset = () => host.querySelector<HTMLInputElement>('input[type=number]')!.valueAsNumber;
    expect(offset()).toBe(0);
    render(true);
    expect(host.querySelector('textarea')).not.toBeNull();
    expect(offset()).toBe(5.5);
    input('input[type=number]', 0, '0.3');
    render(false);
    expect(offset()).toBe(0.3);
    render(true);
    expect(offset()).toBe(0.3);
    pick('New take', 'Second', 'Second');
    input('textarea', 0, 'Unsent line');
    input('input[type=number]', 1, '75');
    library.error = new Error('offline');
    render(true);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not read');
    expect(host.querySelector('button')).toBeNull();
    library.error = null;
    render(true);
    expect(host.textContent).toContain('5.5 – 7.5');
    expect(host.querySelector('textarea')?.value).toBe('Unsent line');
    expect(offset()).toBe(0.3);
    expect(host.querySelectorAll<HTMLInputElement>('input[type=number]')[1].valueAsNumber).toBe(75);
    expect(button('Preview transitions')).toBeDefined();
    input('input[type=number]', 1, '50');
    render(false);
    const listen = 'Preview transitions';
    const copy = 'Save a copy';
    expect(button(copy).disabled).toBe(true);
    read.mockRejectedValueOnce(new Error('failed'));
    await click(listen);
    expect(host.textContent).toContain('Could not read');
    input('input[type=number]', 0, '9');
    await click(listen);
    expect(host.textContent).toContain('enough audio');
    input('input[type=number]', 0, '1');
    let resolveRead!: (audioData: ReturnType<typeof audio>) => void;
    read.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
    await click(listen);
    const pending = read.mock.calls.at(-1)![2];
    input('input[type=number]', 1, '100');
    input('input[type=number]', 1, '50');
    expect(pending.aborted).toBe(true);
    await act(async () => { resolveRead(audio(10, 0)); });
    expect(start).not.toHaveBeenCalled();
    await click(listen);
    const calls = read.mock.calls.slice(-2);
    expect(calls.map(call => call[0])).toEqual(['First ?', 'Second']);
    expect(calls[0][1]).toBe(calls[1][1]);
    expect(output.length).toBe(4 * 48000);
    expect(output[48000]).toBe(0);
    expect(output[48000 + 1200]).toBeCloseTo(0.5);
    expect(output[96000]).toBe(1);
    expect(output[144000 - 1200]).toBeCloseTo(0.5);
    expect(output[144000]).toBe(0);
    await click('Stop');
    expect(stop).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    await click(copy);
    expect(host.textContent).toContain('Could not save');
    await act(async () => { button(copy).click(); button(copy).click(); });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(expect.any(ArrayBuffer), 'First ? · New take', undefined, 'folk');
    expect(host.textContent).toContain('Copy saved');
    await click(listen);
    await toggle();
    expect(stop).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(6);
    await toggle();
    await click(listen);
    let finishSave!: (id: string) => void;
    save.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    await click(copy);
    input('input[type=number]', 1, '75');
    await click(listen);
    expect(button(copy).disabled).toBe(true);
    expect(button(copy).getAttribute('aria-busy')).toBe('true');
    await act(async () => { finishSave('previous-copy'); });
    expect(host.textContent).not.toContain('Copy saved');
    expect(button(copy).disabled).toBe(false);
    await click(copy);
    expect(save).toHaveBeenCalledTimes(4);
    expect(host.textContent).toContain('Copy saved');
  } finally {
    library.error = null;
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
