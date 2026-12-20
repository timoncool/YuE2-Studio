import { afterEach, describe, it, expect, vi } from 'vitest';
import { DjMixer, crossfadeGains, rateForSync, songBpm } from './djMixer';
import type { Song } from '../types';

describe('DJ mixing math', () => {
  it('keeps both decks audible at center and uses equal power through the crossfader', () => {
    expect(crossfadeGains(0)).toEqual([1, 0]);
    const [a, b] = crossfadeGains(0.5);
    expect(a).toBeCloseTo(Math.SQRT1_2);
    expect(b).toBeCloseTo(Math.SQRT1_2);
    expect(a * a + b * b).toBeCloseTo(1);
    expect(crossfadeGains(1)[0]).toBeCloseTo(0);
  });

  it('matches deck speed to the other deck BPM and tempo', () => {
    expect(rateForSync(100, 125, 1)).toBe(1.25);
    expect(rateForSync(140, 105, 1)).toBe(0.75);
    expect(rateForSync(60, 180, 1)).toBe(2);
  });

  it('reads BPM metadata and song style as a fallback', () => {
    expect(songBpm(null)).toBeNull();
    expect(songBpm({ bpm: 135, style: 'piano pop' } as Song)).toBe(135);
    expect(songBpm({ style: 'piano pop, 112 BPM' } as Song)).toBe(112);
    expect(songBpm({ style: 'indie pop' } as Song)).toBeNull();
  });
});

class Parameter {
  value = 1;
  setTargetAtTime(value: number) { this.value = value; }
  setValueAtTime(value: number) { this.value = value; }
  linearRampToValueAtTime() {}
}

class GraphNode {
  connections: GraphNode[] = [];
  gain = new Parameter();
  frequency = new Parameter();
  Q = new Parameter();
  delayTime = new Parameter();
  threshold = new Parameter();
  knee = new Parameter();
  ratio = new Parameter();
  attack = new Parameter();
  release = new Parameter();
  playbackRate = new Parameter();
  buffer?: ReturnType<GraphContext['createBuffer']>;
  connect(destination: GraphNode) { this.connections.push(destination); return destination; }
  disconnect() { this.connections = []; }
  gainAtStart?: number;
  start = vi.fn((_when: number, _offset?: number) => {
    this.gainAtStart = this.connections[0].gain.value;
  });
  stop() {}
}

class GraphContext {
  currentTime = 0;
  close() { return Promise.resolve(); }
  destination = new GraphNode();
  recording = new GraphNode();
  grains: GraphNode[] = [];
  media: FakeAudio[] = [];
  createGain() { return new GraphNode(); }
  createDynamicsCompressor() { return new GraphNode(); }
  createMediaStreamDestination() { return this.recording; }
  createBiquadFilter() { return new GraphNode(); }
  createDelay() { return new GraphNode(); }
  createAnalyser() { return new GraphNode(); }
  createMediaElementSource(audio: FakeAudio) { this.media.push(audio); return new GraphNode(); }
  createBufferSource() { const grain = new GraphNode(); this.grains.push(grain); return grain; }
  createBuffer(numberOfChannels: number, length: number, sampleRate: number) {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return { numberOfChannels, length, sampleRate, duration: length / sampleRate, getChannelData: (channel: number) => channels[channel] };
  }
  async decodeAudioData(raw: ArrayBuffer) {
    const decoded = this.createBuffer(1, 4000, 1000);
    decoded.getChannelData(0).fill(new Uint8Array(raw)[0]);
    return decoded;
  }
  async resume() {}
}

class FakeAudio extends EventTarget {
  src = '';
  duration = 10;
  currentTime = 0;
  paused = true;
  load() {}
  pause() { this.paused = true; }
  async play() { this.paused = false; }
  removeAttribute() { this.src = ''; }
}

class FakeRecorder extends EventTarget {
  static isTypeSupported() { return true; }
  mimeType = 'audio/webm';
  ondataavailable?: (event: { data: Blob }) => void;
  start() { this.ondataavailable?.({ data: new Blob(['recorded mix']) }); }
  stop() { this.dispatchEvent(new Event('stop')); }
}

const CHROMIUM = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const WEBKITGTK = 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

function mixer(agent = CHROMIUM) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('AudioContext', GraphContext);
  vi.stubGlobal('fetch', async (url: string) => ({
    ok: true, arrayBuffer: async () => Uint8Array.of(url.endsWith('/vocals') ? 2 : url.endsWith('/drums') ? 3 : 1).buffer,
  }));
  const mix = new DjMixer(() => {});
  const graph = mix.context as unknown as GraphContext;
  const deck = mix.decks[0];
  deck.load({ id: 'song', audioUrl: '/mix' } as Song, []);
  return { mix, deck, graph, media: graph.media[0] };
}

function delayNextDecode(graph: GraphContext) {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const decode = graph.decodeAudioData.bind(graph);
  vi.spyOn(graph, 'decodeAudioData').mockImplementationOnce(async raw => {
    await delayed;
    return decode(raw);
  });
  return release;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('starts one DJ recording when Record is pressed twice during audio resume', async () => {
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  const start = vi.spyOn(FakeRecorder.prototype, 'start');
  const { mix, graph } = mixer();
  let resumeAudio!: () => void;
  const resume = vi.spyOn(graph, 'resume').mockReturnValue(new Promise<void>(resolve => { resumeAudio = resolve; }));
  const first = mix.startRecording();
  const second = mix.startRecording();
  expect(start).not.toHaveBeenCalled();

  resumeAudio();
  await Promise.all([first, second]);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
  expect(mix.recording).toBe(true);
  expect(await (await mix.stopRecording()).text()).toBe('recorded mix');
});

it('allows retry after the DJ context or recorder fails to start', async () => {
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.spyOn(FakeRecorder.prototype, 'start').mockImplementationOnce(() => { throw new Error('start failed'); });
  const { mix, graph } = mixer();
  vi.spyOn(graph, 'resume').mockRejectedValueOnce(new Error('resume failed'));

  await expect(mix.startRecording()).rejects.toThrow('resume failed');
  await expect(mix.startRecording()).rejects.toThrow('start failed');
  expect(mix.recording).toBe(false);
  await mix.startRecording();
  expect(await (await mix.stopRecording()).text()).toBe('recorded mix');
});

it('restores the saved position if seeking had to wait for metadata', () => {
  const { deck, media } = mixer();
  Object.assign(media, { readyState: 0 });
  deck.seek(7);
  media.currentTime = 0;
  Object.assign(media, { readyState: 1 });
  media.dispatchEvent(new Event('loadedmetadata'));
  expect(media.currentTime).toBe(7);
  expect(deck.state.time).toBe(7);
});

it('keeps deck A when reloading B and ignores B stems returned for an older source', () => {
  const { mix, deck: a } = mixer();
  const b = mix.decks[1];
  const old = { id: 'old-b', audioUrl: '/old-b' } as Song;
  const current = { id: 'current-b', audioUrl: '/current-b' } as Song;
  try {
    a.seek(4);
    b.load(old, [old, current]);
    b.load(current, [current, old]);
    b.seek(3);
    b.attachNativeStems(current.id, ['drums']);
    b.attachNativeStems(old.id, ['vocals']);
    expect(a.state.song?.id).toBe('song');
    expect(a.state.time).toBe(4);
    expect(b.state.song?.id).toBe(current.id);
    expect(b.state.time).toBe(3);
    expect(b.state.stems.map(stem => stem.label)).toEqual(['drums']);
  } finally {
    mix.dispose();
  }
});

it('refuses a too-short tail and loops valid points at the end of the track', async () => {
  const { deck, media } = mixer();
  media.dispatchEvent(new Event('loadedmetadata'));
  deck.seek(9.9);
  deck.setLoopIn();
  deck.setLoopOut();
  deck.toggleLoop();
  expect([deck.state.loopIn, deck.state.loopOut, deck.state.looping]).toEqual([9.9, 10, false]);
  deck.seek(9.5);
  deck.setLoopIn();
  deck.seek(10);
  deck.setLoopOut();
  await deck.play();
  media.dispatchEvent(new Event('ended'));
  expect(deck.state.looping).toBe(true);
  expect(media.currentTime).toBe(9.5);
});

it('routes original and stem scratch grains through the audible and recording mix', async () => {
  const { deck, graph } = mixer();
  const reaches = (node: GraphNode, output: GraphNode, visited = new Set<GraphNode>()): boolean => {
    if (node === output) return true;
    if (visited.has(node) || !node.gain.value) return false;
    visited.add(node);
    return node.connections.some(next => reaches(next, output, visited));
  };
  await deck.prepareScratch();
  deck.startScratch();
  deck.scratch(0.2);
  const [original] = graph.grains;
  expect(original.buffer?.getChannelData(0)[0]).toBe(1);
  expect(reaches(original, graph.destination)).toBe(true);
  expect(reaches(original, graph.recording)).toBe(true);

  deck.attachNativeStems('song', ['vocals', 'drums']);
  deck.stemPreset('vocals');
  expect(reaches(original, graph.recording)).toBe(false);
  await deck.prepareScratch();
  graph.currentTime = 1;
  deck.scratch(-0.1);
  const [, vocals, drums] = graph.grains;
  expect(vocals.buffer?.getChannelData(0)[0]).toBe(2);
  expect(drums.buffer?.getChannelData(0)[0]).toBe(3);
  expect(reaches(vocals, graph.recording)).toBe(true);
  expect(reaches(drums, graph.recording)).toBe(false);
  deck.stemPreset('instrumental');
  expect(reaches(vocals, graph.recording)).toBe(false);
  expect(reaches(drums, graph.recording)).toBe(true);
  deck.stemPreset('all');
  deck.updateStem('song:drums', { solo: true, level: 0.5 });
  expect(reaches(vocals, graph.destination)).toBe(false);
  expect(reaches(vocals, graph.recording)).toBe(false);
  expect(reaches(drums, graph.destination)).toBe(true);
  expect(reaches(drums, graph.recording)).toBe(true);
  deck.updateStem('song:drums', { mute: true });
  expect(reaches(drums, graph.recording)).toBe(false);
});

it('plays decoded buffers on WebKitGTK, where a media element fed into Web Audio falls silent', async () => {
  const { deck, graph } = mixer(WEBKITGTK);
  expect(graph.media).toHaveLength(0);
  await deck.play();
  expect(deck.state.playing).toBe(true);
  expect(graph.grains).toHaveLength(1);
  expect(graph.grains[0].buffer?.getChannelData(0)[0]).toBe(1);
  expect(graph.grains[0].start).toHaveBeenCalledExactlyOnceWith(0, 0);
  deck.seek(2);
  expect(graph.grains).toHaveLength(2);
  expect(graph.grains[1].start).toHaveBeenCalledExactlyOnceWith(0, 2);
  expect(deck.state.time).toBe(2);
  deck.rate(2);
  graph.currentTime += 0.125;
  deck.pause();
  expect(deck.state.playing).toBe(false);
  deck.setCue();
  expect(deck.state.cue).toBe(2.25);
  expect(graph.grains[1].connections).toHaveLength(0);
});

it('starts a paused instrumental preset without leaking the original or vocals to the mix', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.seek(1);
    const release = delayNextDecode(graph);
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset('instrumental');
    const playing = deck.play();
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(0);
    graph.currentTime = 2;
    release();
    await playing;
    expect(deck.state.playing).toBe(true);
    expect(graph.grains.map(source => source.gainAtStart)).toEqual([0, 0, 1]);
    for (const source of graph.grains) expect(source.start).toHaveBeenCalledExactlyOnceWith(0, 1);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('releases a pending play as soon as Original is selected, without waiting for a stalled stem', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    const release = delayNextDecode(graph);
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('all');
    const started = vi.fn();
    const playing = deck.play().then(started);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).not.toHaveBeenCalled();
    deck.stemPreset('original');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveBeenCalledTimes(1);
    expect(deck.state).toMatchObject({ playing: true, stemMode: false });
    expect(graph.grains.map(source => source.gainAtStart)).toEqual([1]);
    release();
    await playing;
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(1);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps the original audible until both buffered stems can start at the current deck position', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.play();
    const main = graph.grains[0].connections[0];
    const release = delayNextDecode(graph);
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset('all');
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.decodeAudioData).toHaveBeenCalledTimes(2);
    expect(main.gain.value).toBe(1);
    expect(graph.grains).toHaveLength(1);
    graph.currentTime = 1.75;
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(3);
    for (const stem of graph.grains.slice(1)) {
      expect(stem.start).toHaveBeenCalledExactlyOnceWith(0, 1.75);
      expect(stem.connections[0].gain.value).toBe(1);
    }
    expect(main.gain.value).toBe(0);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('does not resume the deck or its stems when a pending play finishes during scratching', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    const release = delayNextDecode(graph);
    deck.attachNativeStems('song', ['vocals']);
    deck.stemPreset('all');
    const playing = deck.play();
    await vi.advanceTimersByTimeAsync(0);
    deck.startScratch();
    release();
    await playing;
    await deck.prepareScratch();
    expect(deck.state).toMatchObject({ playing: false, scratching: true, scratchReady: true });
    expect(graph.grains).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    deck.scratch(0.2);
    expect(graph.grains[0].buffer?.getChannelData(0)[0]).toBe(2);
    deck.endScratch();
    await vi.advanceTimersByTimeAsync(0);
    expect(deck.state.playing).toBe(true);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});
