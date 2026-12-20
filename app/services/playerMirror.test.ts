import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIRROR_DRIFT_SECONDS, mirrorPlayer, type MirrorElement } from './playerMirror';

/** The player: an element whose state the test sets, and which tells its listeners. */
class FakePlayer extends EventTarget {
  currentSrc = '';
  src = '';
  paused = true;
  ended = false;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  crossOrigin: string | null = 'anonymous';

  tell(kind: string) {
    this.dispatchEvent(new Event(kind));
  }
}

/** The copy: records what it is asked to do. */
class FakeCopy extends EventTarget implements MirrorElement {
  src = '';
  paused = true;
  ended = false;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  crossOrigin: string | null = null;
  preload: '' | 'none' | 'metadata' | 'auto' = '';
  volume = 0.5;
  seeks: number[] = [];
  refuse = false;
  plays = 0;
  loads = 0;

  constructor() {
    super();
    let time = 0;
    Object.defineProperty(this, 'currentTime', {
      get: () => time,
      set: (value: number) => {
        time = value;
        this.ended = false;
        this.seeks.push(value);
      },
    });
  }

  play() {
    this.plays += 1;
    if (this.refuse) return Promise.reject(new DOMException('not allowed', 'NotAllowedError'));
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  load() {
    this.loads += 1;
  }

  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
}

const timers = () => {
  const ticks: Array<() => void> = [];
  return {
    ticks,
    api: {
      setInterval: ((handler: () => void) => ticks.push(handler)) as unknown as typeof window.setInterval,
      clearInterval: vi.fn() as unknown as typeof window.clearInterval,
    },
  };
};

const start = () => {
  const player = new FakePlayer();
  const copy = new FakeCopy();
  const clock = timers();
  const mirror = mirrorPlayer(player as unknown as HTMLMediaElement, copy, clock.api);
  return { player, copy, mirror, clock };
};

afterEach(() => vi.restoreAllMocks());

it.each(['ok', 'throw', 'reject'])('never starts a second audible player when mirror attachment fails (close: %s)', async mode => {
  vi.useFakeTimers();
  vi.resetModules();
  const failure = new Error('graph unavailable');
  const closeFailure = new Error('close failed');
  const close = vi.fn(() => {
    if (mode === 'throw') throw closeFailure;
    if (mode === 'reject') return Promise.reject(closeFailure);
    return Promise.resolve();
  });
  const play = vi.spyOn(FakeCopy.prototype, 'play');
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('navigator', { userAgent: 'Linux AppleWebKit/605.1.15' });
  vi.stubGlobal('Audio', FakeCopy);
  vi.stubGlobal('AudioContext', class extends EventTarget {
    state = 'running';
    createGain() { throw failure; }
    close = close;
  });
  try {
    const { registerPlayer, ensureAudioGraph, equalizerHeard } = await import('./audioGraph');
    expect(equalizerHeard()).toBe(false);
    const player = new FakePlayer();
    player.currentSrc = '/song.wav';
    player.paused = false;
    registerPlayer(player as unknown as HTMLMediaElement);
    ensureAudioGraph();
    expect(logged).toHaveBeenNthCalledWith(1, expect.any(String), failure);
    await Promise.resolve();
    if (mode !== 'ok') expect(logged).toHaveBeenNthCalledWith(2, expect.any(String), closeFailure);
    player.tell('timeupdate');
    vi.advanceTimersByTime(1000);
    expect(play).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it('rebinds the attached mirror and releases the previous player on replacement', async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const node = () => ({
    gain: { value: 1, setTargetAtTime: vi.fn() }, frequency: { value: 0 }, Q: { value: 0 },
    connect: (next: unknown) => next, getFloatTimeDomainData: vi.fn(),
  });
  const attach = vi.fn(node);
  const copies: FakeCopy[] = [];
  vi.stubGlobal('navigator', { userAgent: 'Linux AppleWebKit/605.1.15' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response()));
  vi.stubGlobal('Audio', class extends FakeCopy {
    constructor() { super(); copies.push(this); }
  });
  vi.stubGlobal('AudioContext', class extends EventTarget {
    state = 'running';
    currentTime = 0;
    sampleRate = 48000;
    destination = node();
    createGain = node;
    createBiquadFilter = node;
    createChannelSplitter = node;
    createChannelMerger = node;
    createAnalyser = node;
    createMediaElementSource = attach;
  });
  try {
    const { registerPlayer, ensureAudioGraph } = await import('./audioGraph');
    const old = new FakePlayer();
    old.currentSrc = '/old.wav';
    old.paused = false;
    registerPlayer(old as unknown as HTMLMediaElement);
    ensureAudioGraph();
    const timersBefore = vi.getTimerCount();
    const copy = copies[0];
    expect(copy.src).toBe(old.currentSrc);
    const current = new FakePlayer();
    current.currentSrc = '/current.wav';
    current.currentTime = 7;
    registerPlayer(current as unknown as HTMLMediaElement);
    expect(copy.paused).toBe(true);
    expect(copy.src).toBe(current.currentSrc);
    expect(copy.currentTime).toBe(7);
    old.tell('play');
    old.tell('timeupdate');
    expect(copy.src).toBe(current.currentSrc);
    current.paused = false;
    current.tell('play');
    current.currentTime = 9;
    vi.advanceTimersByTime(500);
    expect(copy.paused).toBe(false);
    expect(copy.currentTime).toBe(9);
    expect(vi.getTimerCount()).toBe(timersBefore);
    expect(attach).toHaveBeenCalledExactlyOnceWith(copy);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

describe('the silent copy of the player', () => {
  it('is made like the player and at full volume, since only an analyser hears it', () => {
    const { copy } = start();
    expect(copy.crossOrigin).toBe('anonymous');
    expect(copy.preload).toBe('auto');
    expect(copy.volume).toBe(1);
  });

  it('loads what the player loads and empties with it', () => {
    const { player, copy } = start();
    player.currentSrc = 'http://127.0.0.1:8791/v1/library/media/a?v=1';
    player.tell('loadstart');
    expect(copy.src).toBe(player.currentSrc);
    player.currentSrc = '';
    player.tell('emptied');
    expect(copy.src).toBe('');
    expect(copy.loads).toBe(1);
  });

  it('plays and pauses with the player', async () => {
    const { player, copy } = start();
    player.currentSrc = 'song';
    player.paused = false;
    player.tell('play');
    expect(copy.plays).toBe(1);
    expect(copy.paused).toBe(false);
    player.paused = true;
    player.tell('pause');
    expect(copy.paused).toBe(true);
  });

  it('stops at the end of the song with the player', () => {
    const { player, copy } = start();
    player.currentSrc = 'song';
    player.paused = false;
    player.tell('play');
    player.ended = true;
    player.tell('ended');
    expect(copy.paused).toBe(true);
  });

  it('follows a seek, and lets a small drift be while both play', () => {
    const { player, copy } = start();
    player.currentSrc = 'song';
    player.paused = false;
    player.currentTime = 42;
    player.tell('seeked');
    expect(copy.currentTime).toBe(42);
    copy.seeks = [];
    player.currentTime = 42 + MIRROR_DRIFT_SECONDS / 2;
    player.tell('timeupdate');
    expect(copy.seeks).toEqual([]);
    player.currentTime = 42 + MIRROR_DRIFT_SECONDS * 2;
    player.tell('timeupdate');
    expect(copy.seeks).toEqual([42 + MIRROR_DRIFT_SECONDS * 2]);
  });

  it('sits exactly where a paused player does', () => {
    const { player, copy } = start();
    player.currentSrc = 'song';
    player.currentTime = 10.05;
    player.tell('seeked');
    expect(copy.currentTime).toBe(10.05);
  });

  it('takes the speed and the pitch setting', () => {
    const { player, copy } = start();
    player.currentSrc = 'song';
    player.playbackRate = 1.25;
    player.defaultPlaybackRate = 1.25;
    player.preservesPitch = false;
    player.tell('ratechange');
    expect(copy.playbackRate).toBe(1.25);
    expect(copy.defaultPlaybackRate).toBe(1.25);
    expect(copy.preservesPitch).toBe(false);
  });

  it('waits at the end instead of replaying a copy that finished 50 ms early', () => {
    const { player, copy, clock } = start();
    player.currentSrc = 'song';
    player.currentTime = 9.95;
    player.paused = false;
    player.tell('play');
    copy.currentTime = 10;
    copy.paused = true;
    copy.ended = true;
    player.tell('timeupdate');
    clock.ticks.forEach(tick => tick());
    expect(copy.plays).toBe(1);
    expect(copy.currentTime).toBe(10);
    player.currentTime = 0;
    player.tell('play');
    expect(copy.currentTime).toBe(0);
    expect(copy.plays).toBe(2);
    copy.currentTime = 10;
    copy.paused = true;
    copy.ended = true;
    player.currentTime = 4;
    player.tell('seeked');
    expect(copy.currentTime).toBe(4);
    expect(copy.plays).toBe(3);
  });

  it('asks again on the next tick when its play was refused', async () => {
    const { player, copy, clock } = start();
    copy.refuse = true;
    player.currentSrc = 'song';
    player.paused = false;
    player.tell('play');
    await Promise.resolve();
    await Promise.resolve();
    expect(copy.plays).toBe(1);
    copy.refuse = false;
    clock.ticks.forEach((tick) => tick());
    expect(copy.plays).toBe(2);
    expect(copy.paused).toBe(false);
  });

  it('stops following once let go', () => {
    const { player, copy, mirror, clock } = start();
    player.currentSrc = 'song';
    player.tell('loadstart');
    mirror.dispose();
    expect(clock.api.clearInterval).toHaveBeenCalled();
    expect(copy.src).toBe('');
    player.currentSrc = 'other';
    player.tell('loadstart');
    expect(copy.src).toBe('');
  });
});
