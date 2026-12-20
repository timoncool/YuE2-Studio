import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BufferMediaElement } from './bufferMedia';

class BufferSource {
  buffer: AudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  playbackRate = { value: 1, setValueAtTime: vi.fn() };
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
  onended: (() => void) | null = null;
}

function setup() {
  const decoded = { duration: 12 } as AudioBuffer;
  const sources: BufferSource[] = [];
  const context = {
    currentTime: 10,
    decodeAudioData: vi.fn(async () => decoded),
    createBufferSource() {
      const source = new BufferSource();
      sources.push(source);
      return source;
    },
  };
  const fetchAudio = vi.fn(async () => ({
    ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(1),
  }));
  vi.stubGlobal('fetch', fetchAudio);
  const destination = {} as AudioNode;
  const media = new BufferMediaElement(context as unknown as BaseAudioContext, destination);
  media.preload = 'none';
  media.src = '/first.wav';
  return { media, context, destination, sources, fetchAudio, decoded };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('loops on the audio clock across tempo changes without waiting for a UI tick', async () => {
  const { media, context, sources } = setup();
  const tick = vi.fn();
  media.addEventListener('timeupdate', tick);
  media.setLoop(1, 1.3);
  await media.play();
  expect(sources[0]).toMatchObject({ loop: true, loopStart: 1, loopEnd: 1.3 });
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(0, 0);
  context.currentTime += 0.5;
  expect(media.currentTime).toBe(0.5);
  context.currentTime += 0.75;
  expect(media.currentTime).toBeCloseTo(1.25);
  context.currentTime += 0.25;
  expect(media.currentTime).toBeCloseTo(1.2);
  media.playbackRate = 2;
  context.currentTime += 0.32;
  expect(media.currentTime).toBeCloseTo(1.24);
  expect(tick).not.toHaveBeenCalled();
  vi.advanceTimersByTime(250);
  expect(tick).toHaveBeenCalledTimes(1);
  expect(sources).toHaveLength(1);
  media.setLoop(1.1, 1.5);
  expect(media.currentTime).toBeCloseTo(1.24);
  expect(sources[0]).toMatchObject({ loop: true, loopStart: 1.1, loopEnd: 1.5 });
  context.currentTime += 0.2;
  expect(media.currentTime).toBeCloseTo(1.24);
  media.pause();
  context.currentTime += 1;
  expect(media.currentTime).toBeCloseTo(1.24);
  await media.play();
  expect(sources[1].start).toHaveBeenCalledWith(0, expect.closeTo(1.24));
  expect(sources[1].loop).toBe(true);
  media.currentTime = 1.4;
  expect(sources[2].start).toHaveBeenCalledWith(0, 1.4);
  context.currentTime += 0.1;
  expect(media.currentTime).toBeCloseTo(1.2);
  media.setLoop(0, 0);
  expect(sources[2].loop).toBe(false);
  context.currentTime += 0.4;
  expect(media.currentTime).toBeCloseTo(2);
  media.setLoop(1, 3);
  media.src = '/another.wav';
  await media.play();
  expect(sources[3].loop).toBe(false);
  expect(media.currentTime).toBe(0);
  media.pause();
  expect(vi.getTimerCount()).toBe(0);
});

it('shares a pending play and leaves an already playing source and clock alone', async () => {
  const { media, context, sources, destination, fetchAudio } = setup();
  const played = vi.fn();
  media.addEventListener('play', played);
  await Promise.all([media.play(), media.play()]);
  expect(fetchAudio).toHaveBeenCalledTimes(1);
  expect(sources[0].connect).toHaveBeenCalledWith(destination);
  context.currentTime += 4;
  await media.play();
  expect(media.currentTime).toBe(4);
  expect(sources).toHaveLength(1);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(played).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(1);
  media.pause();
  expect(vi.getTimerCount()).toBe(0);
});

it('seeks, changes speed continuously, pauses and resumes from the frozen position', async () => {
  const { media, context, sources } = setup();
  const update = vi.fn();
  media.addEventListener('timeupdate', update);
  media.currentTime = 2;
  await media.play();
  expect(sources[0].start).toHaveBeenCalledWith(0, 2);
  context.currentTime += 1;
  media.playbackRate = 1.5;
  expect(sources[0].playbackRate.setValueAtTime).toHaveBeenCalledWith(1.5, 11);
  expect(media.currentTime).toBe(3);
  context.currentTime += 2;
  expect(media.currentTime).toBe(6);
  const oldEnd = sources[0].onended!;
  media.currentTime = 5;
  expect(sources[0].stop).toHaveBeenCalledTimes(1);
  expect(sources[0].disconnect).toHaveBeenCalledTimes(1);
  expect(sources[1].start).toHaveBeenCalledWith(0, 5);
  expect(sources[1].playbackRate.value).toBe(1.5);
  oldEnd();
  context.currentTime += 1;
  vi.advanceTimersByTime(250);
  expect(update).toHaveBeenCalledTimes(1);
  media.pause();
  context.currentTime += 4;
  expect(media.currentTime).toBe(6.5);
  expect(vi.getTimerCount()).toBe(0);
  await media.play();
  expect(sources[2].start).toHaveBeenCalledWith(0, 6.5);
  media.pause();
});

it('ends at duration, stops ticking, replays from zero and releases the source on reset', async () => {
  const { media, context, sources } = setup();
  const events: string[] = [];
  for (const type of ['loadedmetadata', 'canplay', 'timeupdate', 'ended']) {
    media.addEventListener(type, () => events.push(type));
  }
  await media.play();
  context.currentTime += 13;
  expect(media.currentTime).toBe(12);
  sources[0].onended!();
  expect(events).toEqual(['loadedmetadata', 'canplay', 'timeupdate', 'ended']);
  expect(media).toMatchObject({ paused: true, ended: true, currentTime: 12 });
  expect(vi.getTimerCount()).toBe(0);
  await media.play();
  expect(sources[1].start).toHaveBeenCalledWith(0, 0);
  expect(media.ended).toBe(false);
  media.removeAttribute('src');
  expect(sources[1].stop).toHaveBeenCalledTimes(1);
  expect(media).toMatchObject({ paused: true, currentTime: 0, readyState: 0, decoded: null });
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['fetch', 'decode'])('pauses on %s failure and clears the error on successful retry', async stage => {
  const { media, fetchAudio, context, sources } = setup();
  const failure = new Error(stage + ' failed');
  if (stage === 'fetch') fetchAudio.mockRejectedValueOnce(failure);
  else context.decodeAudioData.mockRejectedValueOnce(failure);
  const errors = vi.fn();
  media.addEventListener('error', errors);
  await expect(media.play()).rejects.toThrow(failure.message);
  expect(media.paused).toBe(true);
  expect(media.error?.message).toBe(failure.message);
  expect(errors).toHaveBeenCalledTimes(1);
  expect(sources).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  await media.play();
  expect(media.error).toBeNull();
  expect(media.paused).toBe(false);
  expect(sources).toHaveLength(1);
  media.pause();
});

it('can retry immediately inside the error event without losing the new request', async () => {
  const { media, fetchAudio, sources, context, decoded } = setup();
  fetchAudio.mockRejectedValueOnce(new Error('transient failure'));
  let finish!: (buffer: AudioBuffer) => void;
  const delayed = new Promise<AudioBuffer>(resolve => { finish = resolve; });
  context.decodeAudioData.mockReturnValueOnce(delayed);
  let retry!: Promise<void>;
  media.addEventListener('error', () => { retry = media.play(); }, { once: true });
  await expect(media.play()).rejects.toThrow('transient failure');
  expect(fetchAudio).toHaveBeenCalledTimes(2);
  expect(media.paused).toBe(false);
  const shared = media.play();
  finish(decoded);
  await Promise.all([retry, shared]);
  expect(fetchAudio).toHaveBeenCalledTimes(2);
  expect(sources).toHaveLength(1);
  expect(media.error).toBeNull();
  media.pause();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['pause', 'load', 'close'])('does not start a pending play after %s', async action => {
  const { media, sources } = setup();
  const pending = media.play();
  if (action === 'pause') media.pause();
  if (action === 'load') media.load();
  if (action === 'close') {
    media.pause();
    media.removeAttribute('src');
    media.load();
  }
  await pending;
  expect(media.paused).toBe(true);
  expect(sources).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('ignores an old decode finishing after a replacement track has started', async () => {
  const { media, context, sources, decoded } = setup();
  let finish!: (buffer: AudioBuffer) => void;
  const delayed = new Promise<AudioBuffer>(resolve => { finish = resolve; });
  let started!: () => void;
  const decoding = new Promise<void>(resolve => { started = resolve; });
  context.decodeAudioData.mockImplementationOnce(() => {
    started();
    return delayed;
  });
  const oldPlay = media.play();
  await decoding;
  media.src = '/second.wav';
  await media.play();
  context.currentTime += 3;
  finish({ duration: 30 } as AudioBuffer);
  await oldPlay;
  expect(media.decoded).toBe(decoded);
  expect(media.currentTime).toBe(3);
  expect(sources).toHaveLength(1);
  expect(sources[0].buffer).toBe(decoded);
  media.pause();
  expect(vi.getTimerCount()).toBe(0);
});
