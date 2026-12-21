import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiUrl } from './apiBase';
import { createFlashPreview } from './flashPreview';

let busy: boolean;
let volume: number;
let preview: ReturnType<typeof createFlashPreview>;
let players: FakeAudio[];
const changed = vi.fn();

class FakeAudio extends EventTarget {
  src = '';
  volume = 1;
  play = vi.fn(async () => {});
  pause = vi.fn();
  load = vi.fn();

  constructor() {
    super();
    players.push(this);
  }

  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  busy = false;
  volume = 0;
  players = [];
  changed.mockClear();
  vi.stubGlobal('Audio', FakeAudio);
  preview = createFlashPreview({ isBusy: () => busy, volume: () => volume, onChange: changed });
});

afterEach(() => {
  preview.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start() {
  const token = preview.arm()!;
  preview.start(token, 'night /7');
  return { token, audio: players[players.length - 1] };
}

it('cannot start with a rejected reservation after the player becomes idle', () => {
  busy = true;
  const rejected = preview.arm();
  expect(rejected).toBeNull();
  busy = false;
  preview.start(rejected!, 'late');
  expect(players).toHaveLength(0);
  expect(preview.arm()).not.toBeNull();
});

it.each([true, false])('releases the matching submission without ever observing running (failed: %s)', failed => {
  const first = preview.arm()!;
  preview.finish('first', failed, first);
  const next = preview.arm()!;
  expect(next).not.toBeNull();
  expect(next).not.toBe(first);
  preview.finish('first', failed, first);
  preview.start(first, 'first');
  expect(players).toHaveLength(0);
  preview.start(next, 'next');
  expect(players).toHaveLength(1);
  expect(players[0].src).toBe(apiUrl('/v1/music/jobs/next/preview'));
});

it.each([true, false])('rejects delayed running after finish (failed: %s)', failed => {
  const token = preview.arm()!;
  preview.finish('late', failed);
  preview.finish('other', !failed);
  preview.start(token, 'late');
  preview.start(token, 'late');
  expect(players).toHaveLength(0);
  expect(preview.arm()).not.toBeNull();
});

it('keeps the reservation when an unrelated job finishes before start', () => {
  const token = preview.arm()!;
  preview.finish('other', true);
  preview.start(token, 'mine');
  expect(players).toHaveLength(1);
  expect(players[0].src).toBe(apiUrl('/v1/music/jobs/mine/preview'));
});

it('reserves only an idle player and never queues or transfers a reservation', () => {
  busy = true;
  expect(preview.arm()).toBeNull();
  busy = false;
  preview.start(1, 'restored');
  const old = preview.arm()!;
  expect(preview.arm()).toBeNull();
  preview.stop();
  const token = preview.arm()!;
  expect(token).not.toBe(old);
  preview.start(old, 'late');
  preview.stop(old);
  expect(players).toHaveLength(0);
  preview.start(token, 'night /7');
  preview.start(token, 'night /7');
  preview.start(token, 'newer');
  expect(players).toHaveLength(1);
  expect(players[0].src).toBe(apiUrl('/v1/music/jobs/night%20%2F7/preview'));
  expect(players[0].play).not.toHaveBeenCalled();
});

it.each(['start', 'canplay', 'retry'])('yields permanently if busy at %s', phase => {
  const token = preview.arm()!;
  busy = phase === 'start';
  preview.start(token, 'job');
  const audio = players[0];
  if (phase === 'retry') audio.dispatchEvent(new Event('error'));
  busy = true;
  if (phase === 'canplay') audio.dispatchEvent(new Event('canplay'));
  vi.runAllTimers();
  busy = false;
  preview.start(token, 'job');
  if (phase === 'start') expect(players).toHaveLength(0);
  else {
    audio.dispatchEvent(new Event('canplay'));
    expect(audio.play).not.toHaveBeenCalled();
    expect(audio.src).toBe('');
  }
  expect(preview.arm()).not.toBeNull();
});

it('plays once at canplay, preserves mute, pause and the successful buffered tail', async () => {
  const { audio } = start();
  expect(audio.volume).toBe(0);
  for (const [input, expected] of [[2, 1], [-1, 0], [0.4, 0.4]]) {
    volume = input;
    preview.updateVolume();
    expect(audio.volume).toBe(expected);
  }
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.play).toHaveBeenCalledOnce();
  audio.dispatchEvent(new Event('playing'));
  await Promise.resolve();
  expect(changed.mock.calls).toEqual([['night /7', audio]]);
  expect(preview.arm()).toBeNull();
  preview.finish('other', true);
  preview.finish('night /7', false);
  expect(audio.pause).not.toHaveBeenCalled();
  audio.dispatchEvent(new Event('pause'));
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.play).toHaveBeenCalledOnce();
  audio.dispatchEvent(new Event('ended'));
  preview.stop();
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(audio.load).toHaveBeenCalledOnce();
  expect(audio.src).toBe('');
  expect(changed.mock.calls[1]).toEqual([null, null]);
  expect(preview.arm()).not.toBeNull();
});

it('reconnects before playback only, without allocating a second player', async () => {
  const { audio, token } = start();
  const url = audio.src;
  audio.dispatchEvent(new Event('error'));
  preview.start(token, 'night /7');
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.play).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(audio.src).toBe(url);
  expect(players).toHaveLength(1);
  audio.dispatchEvent(new Event('canplay'));
  await Promise.resolve();
  audio.dispatchEvent(new Event('error'));
  expect(vi.getTimerCount()).toBe(0);
  expect(audio.src).toBe('');
  expect(changed).toHaveBeenLastCalledWith(null, null);
});

it('gives up after bounded connection errors', () => {
  const { audio } = start();
  for (let attempt = 0; attempt < 5; attempt++) {
    audio.dispatchEvent(new Event('error'));
    vi.runAllTimers();
  }
  expect(audio.src).toBe('');
  expect(preview.arm()).not.toBeNull();
});

it.each(['stop', 'finish', 'dispose'])('cancels pending retries on %s', action => {
  const { audio, token } = start();
  audio.dispatchEvent(new Event('error'));
  if (action === 'stop') preview.stop(token);
  if (action === 'finish') preview.finish('night /7', false);
  if (action === 'dispose') preview.dispose();
  expect(vi.getTimerCount()).toBe(0);
  preview.start(token, 'night /7');
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.play).not.toHaveBeenCalled();
  expect(audio.src).toBe('');
  expect(players).toHaveLength(1);
  expect(preview.arm() === null).toBe(action === 'dispose');
});

it.each(['NotAllowedError', 'NotSupportedError'])('releases on %s without retry', async name => {
  const { audio } = start();
  audio.play.mockRejectedValue(new DOMException('play failed', name));
  audio.dispatchEvent(new Event('canplay'));
  await Promise.resolve();
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.play).toHaveBeenCalledOnce();
  expect(audio.src).toBe('');
  expect(vi.getTimerCount()).toBe(0);
  expect(preview.arm()).not.toBeNull();
});

it.each([true, false])('ignores stale events and play settlement (reject: %s)', async reject => {
  const old = start();
  let settle!: () => void;
  old.audio.play.mockReturnValue(new Promise<void>((resolve, fail) => {
    settle = reject ? () => fail(new Error('interrupted')) : resolve;
  }));
  old.audio.dispatchEvent(new Event('canplay'));
  preview.finish('night /7', false);
  const { audio } = start();
  audio.dispatchEvent(new Event('canplay'));
  settle();
  await Promise.resolve();
  old.audio.dispatchEvent(new Event('playing'));
  old.audio.dispatchEvent(new Event('ended'));
  preview.stop(old.token);
  expect(changed.mock.calls).toEqual([['night /7', audio]]);
  expect(audio.pause).not.toHaveBeenCalled();
  preview.finish('night /7', true);
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenLastCalledWith(null, null);
});
