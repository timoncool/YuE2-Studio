import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StemMixer } from './StemMixer';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language: 'en', t: (key: string) => key }),
}));
vi.mock('../services/audioGraph', () => ({ keepContextRunning: () => () => {} }));
vi.mock('./AudioWaveform', () => ({
  AudioWaveform: ({ onSeek }: { onSeek: (fraction: number) => void }) =>
    <button type="button" aria-label="Seek halfway" onClick={() => onSeek(0.5)}>Seek halfway</button>,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stems = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];

class MockSource {
  buffer: { duration: number } | null = null;
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

const makeParam = () => ({ value: 0, setTargetAtTime: vi.fn() });

class MockContext {
  currentTime = 10;
  destination = {};
  gains: ReturnType<typeof makeParam>[] = [];
  sources: MockSource[] = [];
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  decodeAudioData = vi.fn(async (data: ArrayBuffer) => ({
    duration: 7 + new Uint8Array(data)[0],
  }));

  createGain() {
    const gain = makeParam();
    this.gains.push(gain);
    return { gain, connect: (node: unknown) => node };
  }

  createStereoPanner() {
    return { pan: makeParam(), connect: vi.fn() };
  }

  createBufferSource() {
    const source = new MockSource();
    this.sources.push(source);
    return source;
  }
}

let host: HTMLDivElement;
let root: Root;
let context: MockContext;

beforeEach(async () => {
  context = new MockContext();
  vi.stubGlobal('AudioContext', vi.fn(function () { return context; }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    arrayBuffer: async () => Uint8Array.of(stems.findIndex(stem => url === `/${stem}.wav`)).buffer,
  })));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<StemMixer stems={stems} urlFor={stem => `/${stem}.wav`} mixUrl="/mix.wav" label={stem => stem} onDownload={vi.fn()} />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const click = async (selector: string) => {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button).not.toBeNull();
  await act(async () => { button!.click(); });
};

const play = () => click('[aria-label="stemMixPlay"]');

it('decodes and starts all six stems at the same audio clock time and offset', async () => {
  expect(fetch).not.toHaveBeenCalled();
  await play();
  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length);
  expect(context.sources).toHaveLength(stems.length);
  for (const source of context.sources) {
    expect(source.start.mock.calls).toEqual([[10.05, 0]]);
  }
});

it('mutes a stem through its gain without restarting any source', async () => {
  await play();
  await click('[aria-label="stemMixMute: bass"]');
  expect(context.gains[2].setTargetAtTime).toHaveBeenLastCalledWith(0, 10, 0.01);
  expect(context.gains[1].setTargetAtTime).toHaveBeenLastCalledWith(1, 10, 0.01);
  expect(context.sources).toHaveLength(stems.length);
  for (const source of context.sources) {
    expect(source.start).toHaveBeenCalledOnce();
    expect(source.stop).not.toHaveBeenCalled();
  }
});

it('seeking stops the old sources and starts all stems at the new shared offset', async () => {
  await play();
  context.currentTime = 11;
  await click('[aria-label="Seek halfway"]');
  const oldSources = context.sources.slice(0, stems.length);
  const newSources = context.sources.slice(stems.length);
  expect(newSources).toHaveLength(stems.length);
  for (const source of oldSources) expect(source.stop).toHaveBeenCalledOnce();
  for (const source of newSources) expect(source.start.mock.calls).toEqual([[11.05, 6]]);
  expect(host.querySelector('[data-testid="stem-position"]')?.textContent).toBe('0:06.0');
});

it('names the stem that failed decoding and still starts the other stems', async () => {
  context.decodeAudioData.mockRejectedValueOnce(new Error('invalid WAV'));
  await play();
  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('vocals');
  await click('[role="alert"] [aria-expanded="false"]');
  expect(alert?.textContent).toContain('vocals: invalid WAV');
  expect(context.sources).toHaveLength(stems.length - 1);
  for (const source of context.sources) expect(source.start.mock.calls).toEqual([[10.05, 0]]);
});
