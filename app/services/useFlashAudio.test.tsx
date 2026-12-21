import { act, createElement, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { djModeOn, setDjModeOn } from './djMode';
import { useFlashAudio } from './useFlashAudio';
import { setWinampOn, winampOn } from './winamp';

let players: FakeAudio[];
class FakeAudio extends EventTarget {
  src = '';
  paused = true;
  volume = 1;
  load = vi.fn();
  play = vi.fn(async () => {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
  });
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  constructor() {
    super();
    players.push(this);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
}

let root: ReturnType<typeof createRoot> | null;
let flash: ReturnType<typeof useFlashAudio>;
let options: Parameters<typeof useFlashAudio>[0];
const player = { current: null as HTMLAudioElement | null };
let blocked: boolean;

function Studio() {
  flash = useFlashAudio(options);
  useEffect(() => {
    player.current = new Audio();
    return () => { player.current = null; };
  }, []);
  return null;
}

function render(changes: Partial<typeof options> = {}) {
  options = { ...options, ...changes };
  act(() => root!.render(createElement(StrictMode, null, createElement(Studio))));
}

function unmount() {
  act(() => root?.unmount());
  root = null;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Audio', FakeAudio);
  players = [];
  blocked = false;
  options = { player, playing: false, blocked: () => blocked, volume: 0 };
  root = createRoot(document.createElement('div'));
  render();
  await Promise.resolve();
});

afterEach(() => {
  unmount();
  setDjModeOn(false);
  setWinampOn(false);
  vi.unstubAllGlobals();
});

function start(jobId = 'first') {
  const token = flash.preview.arm();
  expect(token).not.toBeNull();
  flash.preview.start(token!, jobId);
  return players[players.length - 1];
}

async function audible(jobId = 'first') {
  const audio = start(jobId);
  await act(async () => { audio.dispatchEvent(new Event('canplay')); });
  expect(flash.active).toEqual({ jobId, audio, paused: false });
  return audio;
}

it.each(['reserved', 'loading', 'audible'])('yields permanently to a brief detached play while %s', async phase => {
  const main = player.current!;
  const token = phase === 'reserved' ? flash.preview.arm() : null;
  const audio = phase === 'audible' ? await audible() : phase === 'loading' ? start() : null;
  const count = players.length;
  act(() => {
    void main.play();
    expect(main.pause).not.toHaveBeenCalled();
    main.pause();
  });
  if (token !== null) flash.preview.start(token, 'late');
  audio?.dispatchEvent(new Event('canplay'));
  expect(players).toHaveLength(count);
  if (audio) {
    expect(audio.src).toBe('');
    expect(audio.play).toHaveBeenCalledTimes(phase === 'loading' ? 0 : 1);
  }
  expect(flash.active).toBeNull();
  expect(flash.preview.arm()).not.toBeNull();
});

it.each(['audio', 'video'] as const)('respects existing and transient document %s playback', async tag => {
  const media = document.createElement(tag);
  const paused = vi.spyOn(media, 'paused', 'get').mockReturnValue(false);
  const pause = vi.spyOn(media, 'pause');
  document.body.append(media);
  try {
    expect(flash.preview.arm()).toBeNull();
    paused.mockReturnValue(true);
    const audio = await audible();
    act(() => { media.dispatchEvent(new Event('play')); });
    expect(audio.pause).toHaveBeenCalledOnce();
    expect(pause).not.toHaveBeenCalled();
    expect(flash.active).toBeNull();
  } finally {
    media.remove();
  }
});

it.each(['later mount effect', 'replacement without render'])('listens synchronously at arm after %s', phase => {
  if (phase === 'later mount effect') {
    unmount();
    root = createRoot(document.createElement('div'));
    render();
  } else {
    player.current = new Audio();
  }
  const token = flash.preview.arm()!;
  expect(token).not.toBeNull();
  const count = players.length;
  void player.current!.play();
  player.current!.pause();
  flash.preview.start(token, 'late');
  expect(players).toHaveLength(count);
  expect(flash.preview.arm()).not.toBeNull();
});

it('tracks a replaced ref and ignores the previous player', async () => {
  const previous = player.current!;
  player.current = new Audio();
  render();
  const audio = await audible();
  await previous.play();
  expect(audio.pause).not.toHaveBeenCalled();
  act(() => { void player.current!.play(); });
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(flash.preview.arm()).toBeNull();
});

it('checks intent and live blocking across renders without replacing the controller', async () => {
  const { preview } = flash;
  const token = preview.arm()!;
  render({ playing: true });
  expect(preview.arm()).toBeNull();
  render({ playing: false });
  const count = players.length;
  preview.start(token, 'late');
  expect(players).toHaveLength(count);
  blocked = true;
  expect(preview.arm()).toBeNull();
  blocked = false;
  const audio = await audible();
  render({ blocked: () => true });
  expect(flash.preview).toBe(preview);
  expect(audio.src).toBe('');
  expect(flash.active).toBeNull();
});

it.each([
  { mode: 'DJ', activate: setDjModeOn },
  { mode: 'Winamp', activate: setWinampOn },
])('yields pending and audible previews to $mode without an owner render', async ({ activate }) => {
  render({ blocked: () => djModeOn() || winampOn() });
  const token = flash.preview.arm()!;
  expect(token).not.toBeNull();
  const count = players.length;
  activate(true);
  activate(false);
  flash.preview.start(token, 'late');
  expect(players).toHaveLength(count);

  const audio = await audible();
  act(() => {
    activate(true);
    activate(false);
  });
  expect(audio.pause).toHaveBeenCalledOnce();
  expect(flash.active).toBeNull();
});

it('keeps manual pause through volume changes and buffering, then resumes the same stream', async () => {
  flash.toggle();
  const audio = await audible();
  expect(audio.volume).toBe(0);
  act(() => flash.toggle());
  expect(flash.active?.paused).toBe(true);
  render({ volume: 0.7 });
  audio.dispatchEvent(new Event('canplay'));
  expect(audio.volume).toBe(0.7);
  expect(audio.play).toHaveBeenCalledOnce();
  await act(async () => flash.toggle());
  expect(flash.active?.paused).toBe(false);
  expect(audio.play).toHaveBeenCalledTimes(2);
  act(() => flash.preview.finish('first', false));
  expect(flash.active?.audio).toBe(audio);
  act(() => { audio.dispatchEvent(new Event('ended')); });
  expect(flash.active).toBeNull();
});

it.each([false, true])('ignores an interrupted resume after pausing (resumed again: %s)', async resumeAgain => {
  const audio = await audible();
  act(() => flash.toggle());
  let interrupt!: () => void;
  audio.play.mockImplementationOnce(() => {
    audio.paused = false;
    audio.dispatchEvent(new Event('play'));
    return new Promise<void>((_, reject) => {
      interrupt = () => reject(new DOMException('interrupted', 'AbortError'));
    });
  });
  act(() => flash.toggle());
  act(() => flash.toggle());
  if (resumeAgain) act(() => flash.toggle());
  await act(async () => interrupt());
  expect(flash.active).toEqual({ jobId: 'first', audio, paused: !resumeAgain });
  expect(audio.src).not.toBe('');
});

it('isolates late resume failures and events from the next job', async () => {
  const first = await audible();
  act(() => flash.toggle());
  let reject!: (error: Error) => void;
  first.play.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
  act(() => flash.toggle());
  act(() => flash.preview.finish('first', true));
  const next = await audible('second');
  await act(async () => {
    first.dispatchEvent(new Event('pause'));
    reject(new Error('interrupted'));
  });
  expect(flash.active).toEqual({ jobId: 'second', audio: next, paused: false });
  act(() => flash.toggle());
  next.play.mockRejectedValueOnce(new Error('denied'));
  await act(async () => flash.toggle());
  expect(flash.active).toBeNull();
  expect(next.src).toBe('');
});

it('releases audio immediately and never re-arms after unmount', async () => {
  const audio = await audible();
  unmount();
  expect(audio.src).toBe('');
  expect(flash.preview.arm()).toBeNull();
  await Promise.resolve();
  flash.toggle();
  expect(audio.play).toHaveBeenCalledOnce();
  expect(flash.preview.arm()).toBeNull();
});
