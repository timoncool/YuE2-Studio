import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StemMixer } from './StemMixer';

let language: 'en' | 'sl' = 'en';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ language, t: (key: string) => key }),
}));
vi.mock('../services/audioGraph', () => ({ keepContextRunning: () => () => {} }));
vi.mock('./AudioWaveform', () => ({
  AudioWaveform: ({ onSeek }: { onSeek: (fraction: number) => void }) =>
    <button type="button" data-testid="stem-waveform" aria-label="Seek halfway" onClick={() => onSeek(0.5)}>Seek halfway</button>,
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

class MockAudio extends EventTarget {
  static elements: MockAudio[] = [];
  static beforePlay: ((audio: MockAudio) => Promise<void> | undefined) | undefined;
  src = '';
  time = 0;
  paused = true;
  ended = false;
  seeking = false;
  deferSeek = false;
  readonly HAVE_CURRENT_DATA = 2;
  readonly HAVE_FUTURE_DATA = 3;
  readyState: number = this.HAVE_FUTURE_DATA;
  error: { message: string } | null = null;
  onerror: (() => void) | null = null;
  seek = vi.fn((time: number) => {
    if (this.deferSeek && time !== this.time) this.seeking = true;
    this.time = time;
  });
  play = vi.fn(async () => {
    await MockAudio.beforePlay?.(this);
    this.paused = false;
  });
  pause = vi.fn(() => { this.paused = true; });
  removeAttribute = vi.fn();
  load = vi.fn();

  constructor() {
    super();
    MockAudio.elements.push(this);
  }

  get currentTime() { return this.time; }
  set currentTime(time: number) { this.seek(time); }

  finishSeek() {
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }

  fail() {
    this.error = { message: 'stream connection lost' };
    this.dispatchEvent(new Event('error'));
    this.onerror?.();
  }
}

const makeParam = () => ({ value: 0, setTargetAtTime: vi.fn() });

class MockContext {
  currentTime = 10;
  sampleRate = 48_000;
  destination = {};
  gains: ReturnType<typeof makeParam>[] = [];
  sources: MockSource[] = [];
  mediaSources: { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
  decodeAudioData = vi.fn(async (data: ArrayBuffer) => ({
    duration: new DataView(data).getUint32(40, true) / 176_400,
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

  createMediaElementSource() {
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    this.mediaSources.push(source);
    return source;
  }
}

let host: HTMLDivElement;
let root: Root;
let context: MockContext;
let extraSeconds: number;
let revision: number;
let revisionError: string | null;
let statusSong: string;
let replacedStem: string | null;
let replacementValidator: 'strong' | 'weak' | 'missing';
let writtenStems: string[];
let frame: FrameRequestCallback;

const wavHeader = (duration: number) => {
  const bytes = new Uint8Array(45);
  const view = new DataView(bytes.buffer);
  for (const [offset, tag] of [[0, 'RIFF'], [8, 'WAVEfmt '], [36, 'data']] as const) {
    bytes.set(new TextEncoder().encode(tag), offset);
  }
  const dataBytes = duration * 44_100 * 4;
  view.setUint32(4, 36 + dataBytes, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, 44_100, true);
  view.setUint32(28, 176_400, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, dataBytes, true);
  return bytes;
};

const mixer = (names = stems, mixUrl = '/mix.wav') => (
  <StemMixer stems={names} urlFor={stem => `/${stem}.wav`} mixUrl={mixUrl} label={stem => stem} onDownload={vi.fn()} />
);

beforeEach(async () => {
  extraSeconds = 0;
  revision = 0;
  revisionError = null;
  statusSong = 'song';
  replacedStem = null;
  replacementValidator = 'strong';
  writtenStems = stems;
  MockAudio.elements = [];
  MockAudio.beforePlay = undefined;
  context = new MockContext();
  vi.stubGlobal('AudioContext', vi.fn(function () { return context; }));
  vi.stubGlobal('Audio', MockAudio);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/v1/separation/status') {
      return Response.json({ run: { song_id: statusSong, started_ms: revision, done: true, error: revisionError, stems: writtenStems } });
    }
    const index = stems.findIndex(stem => url === `/${stem}.wav`);
    const header = wavHeader(7 + index + extraSeconds + revision);
    const replaced = replacedStem !== null && stems[index] === replacedStem;
    header[44] = Number(replaced);
    const tag = `"${index}-${revision}-${Number(replaced)}"`;
    const headers = new Headers({ 'Last-Modified': new Date(Date.UTC(2026, 0, 1, 0, 0, revision)).toUTCString() });
    if (index !== 0 || replacementValidator === 'strong') headers.set('ETag', tag);
    else if (replacementValidator === 'weak') headers.set('ETag', 'W/"vocals"');
    const status = new Headers(options?.headers).has('range') ? 206 : 200;
    return new Response(header, { headers, status });
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(mixer());
  });
});

afterEach(() => {
  act(() => root.unmount());
  language = 'en';
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const click = async (selector: string) => {
  const button = host.querySelector<HTMLButtonElement>(selector);
  expect(button).not.toBeNull();
  await act(async () => { button!.click(); });
};

const play = () => click('[aria-label="stemMixPlay"]');
const setSlider = async (label: string, value: number) => {
  const bar = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(bar).not.toBeNull();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(bar, String(value));
    bar!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const seekTo = (fraction: number) => setSlider('position', fraction);
const seekHalfway = () => seekTo(0.5);

const renderSave = async (onSaveMix: NonNullable<React.ComponentProps<typeof StemMixer>['onSaveMix']>,
  names = stems, mixUrl = '/mix.wav', mixDisabled = false) => {
  await act(async () => {
    root.render(React.cloneElement(mixer(names, mixUrl), { onSaveMix, mixDisabled }));
  });
};
const saveButton = () => Array.from(host.querySelectorAll('button')).find(button =>
  button.textContent === 'Save mix as a new track' || button.textContent === 'Saving mix…');

it('keeps visible and accessible slider values in sync through edits and double-click resets', async () => {
  const row = host.querySelector('[data-testid="stem-row-vocals"]')!;
  const volume = row.querySelector<HTMLInputElement>('[aria-label="stemMixVolume: vocals"]')!;
  const pan = row.querySelector<HTMLInputElement>('[aria-label="stemMixPan: vocals"]')!;
  const expectReadout = (slider: HTMLInputElement, text: string) => {
    expect(slider.getAttribute('aria-valuetext')).toBe(text);
    expect(slider.parentElement!.textContent).toBe(text);
  };
  expectReadout(volume, '+0.0 dB');
  expectReadout(pan, 'C');
  await setSlider('stemMixVolume: vocals', 0.01);
  expectReadout(volume, '-40.0 dB');
  await setSlider('stemMixVolume: vocals', 0);
  await setSlider('stemMixPan: vocals', -0.42);
  expectReadout(volume, '-∞ dB');
  expectReadout(pan, 'L42');
  await setSlider('stemMixPan: vocals', 1);
  expectReadout(pan, 'R100');
  act(() => { volume.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(volume.value).toBe('1');
  expectReadout(volume, '+0.0 dB');
  expectReadout(pan, 'R100');
  act(() => { pan.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  expect(pan.value).toBe('0');
  expectReadout(pan, 'C');
});

it('labels each control with the full stem name and sends its ID to edit and download', async () => {
  const name = 'Основной вокал — длинное название дорожки';
  const onEdit = vi.fn();
  const onDownload = vi.fn();
  await act(async () => {
    root.render(React.cloneElement(mixer(), {
      label: (stem: string) => stem === 'vocals' ? name : stem, onEdit, onDownload,
    }));
  });
  const row = host.querySelector('[data-testid="stem-row-vocals"]')!;
  expect(row.textContent).toContain(name);
  for (const key of ['stemMixMute', 'stemMixSolo', 'stemMixVolume', 'stemMixPan', 'audioEditor', 'stemMixSave']) {
    expect(row.querySelectorAll(`[aria-label="${key}: ${name}"]`)).toHaveLength(1);
  }
  await click(`[aria-label="audioEditor: ${name}"]`);
  expect(onEdit.mock.calls).toEqual([['vocals']]);
  expect(onDownload).not.toHaveBeenCalled();
  await click(`[aria-label="stemMixSave: ${name}"]`);
  expect(onDownload.mock.calls).toEqual([['vocals']]);
  expect(onEdit).toHaveBeenCalledOnce();
});

it('omits saving without a callback and disables empty, silent and externally blocked mixes', async () => {
  expect(saveButton()).toBeUndefined();
  expect(host.textContent).toContain('stemMixNote');
  const save = vi.fn(async () => {});
  await renderSave(save, []);
  expect(host.textContent).not.toContain('stemMixNote');
  expect(host.textContent).toContain('The original and individual stem files stay unchanged.');
  expect(saveButton()?.disabled).toBe(true);
  expect(host.textContent).toContain('Separate the song');
  await renderSave(save, stems, '/mix.wav', true);
  expect(saveButton()?.disabled).toBe(true);
  await renderSave(save);
  await click('[aria-label="stemMixSolo: vocals"]');
  await click('[aria-label="stemMixMute: vocals"]');
  expect(saveButton()?.disabled).toBe(true);
  expect(host.textContent).toContain('Make at least one stem audible');
  await renderSave(save, ['drums']);
  expect(saveButton()?.disabled).toBe(false);
  await setSlider('stemMixVolume: drums', 0);
  expect(saveButton()?.disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

it('saves all current gains and pans without loop bounds or playback', async () => {
  const save = vi.fn(async () => {});
  await renderSave(save);
  await click('button[aria-pressed="false"]');
  for (const stem of ['vocals', 'drums', 'bass', 'piano']) await click(`[aria-label="stemMixSolo: ${stem}"]`);
  await click('[aria-label="stemMixMute: bass"]');
  await setSlider('stemMixVolume: vocals', 2);
  await setSlider('stemMixVolume: drums', 0.37);
  await setSlider('stemMixVolume: piano', 0);
  await setSlider('stemMixPan: vocals', -1);
  await setSlider('stemMixPan: drums', 1);
  await setSlider('stemMixPan: bass', -0.42);
  await act(async () => { saveButton()!.click(); });
  expect(save.mock.calls).toEqual([[{
    levels: { vocals: 2, drums: 0.37, bass: 0, guitar: 0, piano: 0, other: 0 },
    pans: { vocals: -1, drums: 1, bass: -0.42, guitar: 0, piano: 0, other: 0 },
  }]]);
  expect(AudioContext).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps the save locked during edits and confirms only the submitted balance', async () => {
  let finish!: () => void;
  const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  await renderSave(save);
  await act(async () => { saveButton()!.click(); });
  await setSlider('stemMixVolume: vocals', 0.4);
  expect(saveButton()!.disabled).toBe(true);
  await act(async () => { saveButton()!.click(); });
  expect(save).toHaveBeenCalledOnce();
  await act(async () => { finish(); });
  expect(saveButton()!.disabled).toBe(false);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it('keeps confirmation across polls and seeks but hides it for a different mix', async () => {
  const save = vi.fn(async () => {});
  await renderSave(save);
  await act(async () => { saveButton()!.click(); });
  await renderSave(save, [...stems]);
  await seekHalfway();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Mix saved as a new track.');
  await setSlider('stemMixVolume: vocals', 0.6);
  expect(host.querySelector('[role="status"]')).toBeNull();
  await act(async () => { saveButton()!.click(); });
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  await setSlider('stemMixPan: drums', -0.5);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it('locks synchronous double clicks, reports errors and allows a successful retry', async () => {
  let fail!: (error: Error) => void;
  const save = vi.fn(async () => {}).mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
  await renderSave(save);
  const button = saveButton()!;
  await act(async () => { button.click(); button.click(); });
  expect(save).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(true);
  await act(async () => { fail(new Error('disk full')); });
  await click('[aria-label="stemMixMute: drums"]');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not save the mix');
  await click('[role="alert"] [aria-expanded="false"]');
  expect(host.textContent).toContain('disk full');
  await act(async () => { button.click(); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Mix saved as a new track.');
  await renderSave(save, ['bass']);
  expect(host.querySelector('[role="status"]')).toBeNull();
});

it('ignores a pending save result after switching songs', async () => {
  let finish!: () => void;
  const save = () => new Promise<void>(resolve => { finish = resolve; });
  await renderSave(save);
  await act(async () => { saveButton()!.click(); });
  await renderSave(save, stems, '/next.wav');
  expect(saveButton()?.disabled).toBe(false);
  await act(async () => { finish(); });
  expect(host.querySelector('[role="status"]')).toBeNull();
});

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
  await click('[aria-label="stemMixPause"]');
  await play();
  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length + 1);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('keeps a waveform seek made before playback', async () => {
  await seekHalfway();
  await play();
  expect(context.sources.at(-1)?.start.mock.calls).toEqual([[10.05, 6]]);
});

it('uses the eight-second default when the loop is enabled before playback', async () => {
  await click('button[aria-pressed="false"]');
  await play();
  expect(host.querySelector<HTMLInputElement>('[aria-label="stemMixLoopEnd"]')?.value).toBe('8');
});

it('schedules both sides of the loop boundary at the same audio-clock time', async () => {
  await click('button[aria-pressed="false"]');
  await play();
  const outgoing = context.sources.at(-1)!;
  const boundary = 10.05 + 8;
  await act(async () => {
    context.currentTime = boundary - 0.3;
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  expect(outgoing.stop).toHaveBeenCalledWith(boundary);
  const incoming = context.sources.slice(stems.length);
  expect(incoming).toHaveLength(stems.length);
  for (const source of incoming) expect(source.start).toHaveBeenCalledWith(boundary, 0);
});

it('validates unchanged decoded stems without downloading or decoding them again', async () => {
  await play();
  context.currentTime = 12.05;
  await click('[aria-label="stemMixPause"]');
  const reads = vi.mocked(fetch).mock.calls.length;
  await play();
  const resumedReads = vi.mocked(fetch).mock.calls.slice(reads);
  expect(resumedReads).toHaveLength(stems.length);
  for (const [, options] of resumedReads) expect(new Headers(options?.headers).has('range')).toBe(true);
  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length);
  expect(context.sources.at(-1)?.start).toHaveBeenCalledWith(context.currentTime + 0.05, 2);
});

it('fetches and decodes replacements on the next play even at the same URLs', async () => {
  const mixUrl = '/v1/library/media/song';
  await act(async () => { root.render(mixer(stems, mixUrl)); });
  await play();
  await click('[aria-label="stemMixPause"]');
  revision = 1;
  await play();
  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length * 2);
  expect(context.sources.at(-1)?.buffer?.duration).toBe(13);
});

it.each(['strong', 'weak', 'missing'] as const)('redecodes a same-length replacement with the same timestamp and a %s validator', async validator => {
  replacementValidator = validator;
  await act(async () => { root.render(mixer(stems, '/v1/library/media/song')); });
  await play();
  await click('[aria-label="stemMixPause"]');
  statusSong = 'another-song';
  replacedStem = 'vocals';

  await play();

  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length + 1);
  const replacement = context.decodeAudioData.mock.lastCall![0];
  expect(new Uint8Array(replacement)[44]).toBe(1);
  expect(context.sources[stems.length].buffer?.duration).toBe(7);
});

it('releases the old graph and loads only the new set when stems change during playback', async () => {
  await play();
  await act(async () => { root.render(mixer(['vocals'])); });
  expect(context.close).toHaveBeenCalledOnce();
  for (const source of context.sources) expect(source.stop).toHaveBeenCalledOnce();
  await play();
  expect(context.decodeAudioData).toHaveBeenCalledTimes(stems.length + 1);
  expect(context.sources).toHaveLength(stems.length + 1);
});

it('drops same-URL stems written by a completed run even if the library copy failed', async () => {
  const mixUrl = '/v1/library/media/song';
  await act(async () => { root.render(mixer(stems, mixUrl)); });
  await play();
  await act(async () => { root.render(mixer([...stems], mixUrl)); });
  for (const source of context.sources) expect(source.stop).not.toHaveBeenCalled();
  revision = 1;
  revisionError = 'the stems are separated but did not reach the library';
  writtenStems = [];
  await act(async () => { root.render(mixer([...stems], mixUrl)); });
  for (const source of context.sources) expect(source.stop).not.toHaveBeenCalled();
  writtenStems = stems;
  await act(async () => { root.render(mixer([...stems], mixUrl)); });
  for (const source of context.sources) expect(source.stop).toHaveBeenCalledOnce();
  await play();
  expect(context.sources.at(-1)?.buffer?.duration).toBe(13);
});

it.each([
  ['en', 'The track is too long for exact mixing - stems play separately.'],
  ['sl', 'Posnetek je predolg za natančno mešanje – steze se predvajajo ločeno.'],
] as const)('streams long stems with a %s notice and a seek bar without mounting the mix waveform', async (locale, notice) => {
  language = locale;
  extraSeconds = 690;
  expect(host.querySelector('[data-testid="stem-waveform"]')).toBeNull();
  await seekHalfway();
  await play();
  expect(vi.mocked(fetch).mock.calls).toHaveLength(stems.length);
  expect(context.decodeAudioData).not.toHaveBeenCalled();
  expect(MockAudio.elements).toHaveLength(stems.length);
  for (const audio of MockAudio.elements) {
    expect(audio.play).toHaveBeenCalled();
    expect(audio.currentTime).toBe(351);
  }
  expect(host.querySelector('[data-testid="stem-waveform"]')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('input[aria-label="position"]')?.value).toBe('0.5');
  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(notice);
});

it('starts past a stalled short stem and plays it on a later seek', async () => {
  extraSeconds = 690;
  const stalled = new Promise<void>(() => {});
  MockAudio.beforePlay = audio => audio.src.includes('/vocals.wav') ? stalled : undefined;
  await seekTo(0.994);
  await play();

  const [short, ...rest] = MockAudio.elements;
  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  expect(short.play).not.toHaveBeenCalled();
  for (const audio of rest) expect(audio.paused).toBe(false);

  MockAudio.beforePlay = undefined;
  await seekHalfway();
  expect(short.play).toHaveBeenCalledOnce();
  expect(short.currentTime).toBe(351);
  expect(short.paused).toBe(false);
});

it('retains a short stem when a seek interrupts its pending play', async () => {
  extraSeconds = 690;
  await seekTo(0.994);
  await play();
  const [short] = MockAudio.elements;
  let interrupted!: (error: DOMException) => void;
  const pending = new Promise<void>((_, reject) => { interrupted = reject; });
  MockAudio.beforePlay = audio => audio === short ? pending : undefined;
  await seekHalfway();
  expect(short.currentTime).toBe(351);

  await seekTo(0.994);
  await act(async () => { interrupted(new DOMException('Interrupted by pause', 'AbortError')); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(context.mediaSources[0].disconnect).not.toHaveBeenCalled();

  MockAudio.beforePlay = undefined;
  await seekTo(0.25);
  expect(short.currentTime).toBe(175.5);
  expect(short.paused).toBe(false);
});

it('shows each queued seek on the bar during streamed resume', async () => {
  extraSeconds = 690;
  await play();
  await click('[aria-label="stemMixPause"]');
  let ready!: () => void;
  const delayed = new Promise<void>(resolve => { ready = resolve; });
  MockAudio.beforePlay = audio => audio.src.includes('/other.wav') ? delayed : undefined;
  await play();
  const bar = host.querySelector<HTMLInputElement>('input[aria-label="position"]');
  expect(host.querySelector('[aria-label="cancel"]')).not.toBeNull();

  await seekHalfway();
  expect(bar?.value).toBe('0.5');
  await seekTo(0.25);
  expect(bar?.value).toBe('0.25');
  await act(async () => { ready(); });

  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  expect(bar?.value).toBe('0.25');
  expect(MockAudio.elements.at(-1)?.currentTime).toBe(175.5);
});

it('starts streamed playback when a queued seek skips a stem whose priming is stalled', async () => {
  extraSeconds = 690;
  let ready!: () => void;
  let interrupted!: (error: DOMException) => void;
  const delayed = new Promise<void>(resolve => { ready = resolve; });
  const stalled = new Promise<void>((_, reject) => { interrupted = reject; });
  MockAudio.beforePlay = audio => {
    if (audio.src.includes('/other.wav')) return delayed;
    if (audio.src.includes('/vocals.wav')) return stalled;
  };
  await seekTo(0.994);
  await play();

  const [short, ...rest] = MockAudio.elements;
  expect(short.play).not.toHaveBeenCalled();
  await seekHalfway();
  await act(async () => { ready(); });
  expect(short.play).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="cancel"]')).not.toBeNull();

  await seekTo(0.994);
  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  expect(short.paused).toBe(true);
  expect(short.pause).toHaveBeenCalledOnce();
  for (const audio of rest) {
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBeCloseTo(697.788);
  }

  await act(async () => { interrupted(new DOMException('Interrupted by pause', 'AbortError')); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  MockAudio.beforePlay = undefined;
  await seekHalfway();
  expect(short.currentTime).toBe(351);
  expect(short.paused).toBe(false);
});

it('keeps streams inaudible until the last stream is ready and the starts are aligned', async () => {
  extraSeconds = 690;
  let ready!: () => void;
  const delayed = new Promise<void>(resolve => { ready = resolve; });
  MockAudio.beforePlay = audio => audio.src.includes('/other.wav') ? delayed : undefined;
  await seekHalfway();
  await play();
  const [first] = MockAudio.elements;
  first.time = 353;
  first.deferSeek = true;
  first.readyState = first.HAVE_CURRENT_DATA;
  expect(host.querySelector('[aria-label="cancel"]')).not.toBeNull();
  expect(first.paused).toBe(true);
  for (const source of context.mediaSources) expect(source.connect).not.toHaveBeenCalled();

  await act(async () => { ready(); });
  expect(first.seeking).toBe(true);
  for (const source of context.mediaSources) expect(source.connect).not.toHaveBeenCalled();

  await act(async () => { first.finishSeek(); });
  for (const source of context.mediaSources) expect(source.connect).not.toHaveBeenCalled();

  await act(async () => {
    first.readyState = first.HAVE_FUTURE_DATA;
    first.dispatchEvent(new Event('canplay'));
  });
  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  for (const source of context.mediaSources) expect(source.connect).toHaveBeenCalledOnce();
  for (const audio of MockAudio.elements) expect(audio.currentTime).toBe(351);
});

it('waits for a follower seek to complete and throttles further drift corrections', async () => {
  extraSeconds = 690;
  await play();
  const [follower] = MockAudio.elements;
  const leader = MockAudio.elements.at(-1)!;
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
  follower.seek.mockClear();
  follower.deferSeek = true;
  leader.time = 1;
  act(() => frame(1_000));
  expect(follower.seek.mock.calls).toEqual([[1]]);

  leader.time = 1.4;
  now.mockReturnValue(1_400);
  act(() => frame(1_400));
  expect(follower.seek).toHaveBeenCalledOnce();
  follower.finishSeek();
  act(() => frame(1_400));
  expect(follower.seek.mock.calls).toEqual([[1], [1.4]]);

  follower.finishSeek();
  leader.time = 1.45;
  now.mockReturnValue(1_450);
  act(() => frame(1_450));
  expect(follower.seek).toHaveBeenCalledTimes(2);
});

it('reports a failed lead stream, follows the next longest stem, and pauses when none remain', async () => {
  extraSeconds = 690;
  await play();
  const leader = MockAudio.elements.at(-1)!;
  const next = MockAudio.elements.at(-2)!;
  leader.time = 1;
  next.time = 8;
  await act(async () => { leader.fail(); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('other');
  expect(context.mediaSources.at(-1)?.disconnect).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="stemMixPause"]')).not.toBeNull();
  act(() => frame(1_000));
  expect(host.querySelector('[data-testid="stem-position"]')?.textContent).toBe('0:08.0');

  await act(async () => {
    for (const audio of MockAudio.elements.slice(0, -1)) audio.fail();
  });
  expect(host.querySelector('[aria-label="stemMixPlay"]')).not.toBeNull();
});
