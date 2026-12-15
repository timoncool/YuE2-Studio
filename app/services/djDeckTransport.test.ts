import { afterEach, expect, it, vi } from 'vitest';
import type { Song } from '../types';
import { DjMixer } from './djMixer';

const param = () => ({ value: 1, setTargetAtTime(value: number) { this.value = value; } });
class AudioNodeFixture {
  gain = param(); frequency = param(); Q = param(); delayTime = param();
  threshold = param(); knee = param(); ratio = param(); attack = param(); release = param();
  connect<T>(next: T) { return next; }
  disconnect = vi.fn();
}
class DeckAudio extends EventTarget {
  static made: DeckAudio[] = [];
  src = '';
  currentTime = 0;
  duration = 3;
  readyState = 1;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  load = vi.fn();
  play = vi.fn(async () => undefined);
  pause = vi.fn();
  removeAttribute(name: string) { if (name === 'src') this.src = ''; }
  constructor() { super(); DeckAudio.made.push(this); }
}
class AudioContextFixture {
  currentTime = 0;
  destination = new AudioNodeFixture();
  resume = vi.fn(async () => undefined);
  close = vi.fn(async () => undefined);
  createMediaElementSource() { return new AudioNodeFixture(); }
  createGain() { return new AudioNodeFixture(); }
  createBiquadFilter() { return new AudioNodeFixture(); }
  createDelay() { return new AudioNodeFixture(); }
  createAnalyser() { return new AudioNodeFixture(); }
  createDynamicsCompressor() { return new AudioNodeFixture(); }
  createMediaStreamDestination() { return new AudioNodeFixture(); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  DeckAudio.made = [];
});

it('applies only the latest deferred seek for the file whose metadata actually arrived', () => {
  vi.stubGlobal('AudioContext', AudioContextFixture);
  vi.stubGlobal('Audio', DeckAudio);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  const mixer = new DjMixer(() => undefined);
  const deck = mixer.decks[0];
  const audio = DeckAudio.made[0];
  const first = { id: 'a', audioUrl: '/a.wav' } as Song;
  const second = { id: 'b', audioUrl: '/b.wav' } as Song;
  let clock = 0;
  const writeClock = vi.fn((seconds: number) => {
    if (audio.readyState === 0) throw new Error('No metadata yet');
    clock = seconds;
  });
  Object.defineProperty(audio, 'currentTime', { get: () => clock, set: writeClock });
  audio.load.mockImplementation(() => {
    audio.readyState = 0;
    clock = 0;
    // The previous resource's duration is not usable before the new metadata.
  });
  const metadata = (seconds: number) => {
    audio.readyState = 1;
    audio.duration = seconds;
    audio.dispatchEvent(new Event('loadedmetadata'));
  };
  try {
    deck.load(first, []);
    deck.seek(5);
    deck.setCue();
    deck.seek(53);
    deck.seek(60);
    audio.dispatchEvent(new Event('timeupdate'));
    expect(writeClock).not.toHaveBeenCalled();
    expect(deck.state.time).toBe(60);
    metadata(55);
    expect(writeClock).toHaveBeenCalledExactlyOnceWith(55);
    expect(deck.state).toMatchObject({ time: 55, duration: 55, cue: 5 });

    writeClock.mockClear();
    deck.load(first, []);
    deck.seek(53);
    deck.load(second, []);
    audio.dispatchEvent(new Event('loadedmetadata'));
    expect(deck.state).toMatchObject({ song: second, time: 0, duration: 0, cue: 0 });
    metadata(20);
    expect(writeClock).not.toHaveBeenCalled();
    expect(deck.state).toMatchObject({ song: second, time: 0, duration: 20, cue: 0 });
    deck.seek(8);
    expect(writeClock).toHaveBeenCalledExactlyOnceWith(8);
  } finally {
    mixer.dispose();
  }
});

it('plays both decks, keeps their faders independent and falls back if a stem fails', async () => {
  vi.stubGlobal('AudioContext', AudioContextFixture);
  vi.stubGlobal('Audio', DeckAudio);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  const track = (id: string, bpm: number) =>
    ({ id, title: id, audioUrl: `/library/${id}.wav`, createdAt: new Date(0), bpm } as Song);
  const first = track('a', 100);
  const second = track('b', 125);
  const stem = (id: string, role: string, model: string, at: number) => ({
    ...track(id, 100), createdAt: new Date(at),
    derived: { from: 'a', fromTitle: 'a', tool: 'stems', settings: { stem: role, model } },
  });
  const mixer = new DjMixer(() => undefined);
  const [a, b] = mixer.decks;
  try {
    a.load(first, [
      stem('old-bass', 'bass', 'HT-Demucs', 1),
      stem('voice', 'vocals', 'RoFormer', 2), stem('backing', 'instrumental', 'RoFormer', 2),
    ]);
    b.load(second, []);
    expect(a.state.stems.map(channel => channel.id)).toEqual(['voice', 'backing']);
    expect(mixer.sync(0)).toBe(true);
    expect(a.state.rate).toBe(1.25);
    expect(b.state.rate).toBe(1);
    expect(DeckAudio.made[0].preservesPitch).toBe(false);
    await Promise.all([a.play(), b.play()]);
    expect(a.state.playing && b.state.playing).toBe(true);
    mixer.setCrossfade(0);
    expect(a.output.gain.value).toBeCloseTo(1);
    expect(b.output.gain.value).toBeCloseTo(0);
    mixer.gain(1, 0.4);
    mixer.setCrossfade(1);
    expect(a.output.gain.value).toBeCloseTo(0);
    expect(b.output.gain.value).toBeCloseTo(0.4);

    expect(a.stemPreset('vocals')).toBe(true);
    expect(a.state.stems.find(channel => channel.id === 'backing')?.mute).toBe(true);
    await Promise.resolve();
    DeckAudio.made.find(audio => audio.src.endsWith('/backing.wav'))!.play.mockRejectedValueOnce(new Error('bad stem'));
    a.setStemMode(true);
    await vi.waitFor(() => expect(a.state.stemMode).toBe(false));
    expect(a.state.error).toBe('bad stem');
    expect(a.state.playing && b.state.playing).toBe(true);

    a.load(second, []);
    expect(a.state.rate).toBe(1);
    expect(a.state.stems).toEqual([]);
    expect(b.state.playing).toBe(true);
  } finally {
    mixer.dispose();
  }
  expect(mixer.context.close).toHaveBeenCalledOnce();
});
