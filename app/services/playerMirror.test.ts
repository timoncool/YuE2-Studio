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
class FakeCopy implements MirrorElement {
  src = '';
  paused = true;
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
    let time = 0;
    Object.defineProperty(this, 'currentTime', {
      get: () => time,
      set: (value: number) => {
        time = value;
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
