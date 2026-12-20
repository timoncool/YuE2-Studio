import { afterEach, describe, it, expect, vi } from 'vitest';
import { DjMixer, crossfadeGains, rateForSync, songBpm } from './djMixer';
import type { Song } from '../types';
import { DEFORMER_STEMS } from './separationStems';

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
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  buffer?: ReturnType<GraphContext['createBuffer']>;
  onended: (() => void) | null = null;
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
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true, arrayBuffer: async () => Uint8Array.of(url.endsWith('/vocals') ? 2 : url.endsWith('/drums') ? 3 : 1).buffer,
  })));
  const mix = new DjMixer(() => {});
  const graph = mix.context as unknown as GraphContext;
  const deck = mix.decks[0];
  deck.load({ id: 'song', audioUrl: '/mix' } as Song, []);
  return { mix, deck, graph, media: graph.media[0] };
}

function delayNextDecode(graph: GraphContext, failure?: Error) {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const decode = graph.decodeAudioData.bind(graph);
  vi.spyOn(graph, 'decodeAudioData').mockImplementationOnce(async raw => {
    await delayed;
    if (failure) throw failure;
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

it('routes all twelve DeFormer channels through presets, solo and mute on a buffered deck', async () => {
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    deck.attachNativeStems('song', ['../other', ...DEFORMER_STEMS, 'wind', 'unknown']);
    expect(deck.state.stems.map(stem => stem.label)).toEqual([
      'drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar',
      'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings',
    ]);
    deck.stemPreset('all');
    await deck.play();
    const gains = () => graph.grains.map(source => source.connections[0].gain.value);
    expect(gains()).toEqual([0, ...DEFORMER_STEMS.map(() => 1)]);
    deck.stemPreset('instrumental');
    expect(gains()).toEqual([0, ...DEFORMER_STEMS.map(name => name === 'vocals' ? 0 : 1)]);
    deck.updateStem('song:strings', { solo: true, level: 0.6 });
    expect(gains()).toEqual([0, ...DEFORMER_STEMS.map(name => name === 'strings' ? 0.6 : 0)]);
    deck.updateStem('song:strings', { mute: true });
    expect(gains().every(value => value === 0)).toBe(true);
  } finally {
    mix.dispose();
  }
});

it('leaves active voices untouched for ambiguous or reordered sets and refreshes valid forced sets', async () => {
  const { mix, deck, graph } = mixer();
  try {
    deck.attachNativeStems('song', ['strings', 'keys']);
    deck.stemPreset('all');
    deck.updateStem('song:keys', { solo: true });
    const voices = deck.state.stems;
    deck.attachNativeStems('song', ['keys', 'strings']);
    await deck.attachNativeStems('song', ['strings', 'guitar'], true);
    await deck.attachNativeStems('song', ['other', 'wind'], true);
    await deck.attachNativeStems('song', ['instrumental', 'drums'], true);
    await deck.attachNativeStems('song', ['../vocals'], true);
    expect(deck.state.stems).toBe(voices);
    expect(graph.media).toHaveLength(4);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({
      stems: ['other', 'strings', 'keys'],
      run: { song_id: 'song', done: true, stems: ['strings', 'keys'] },
    }));
    await deck.attachNativeStems('song', ['keys', 'strings'], true);
    expect(graph.media[2].src).toBe('');
    expect(graph.media[4].src).toMatch(/\/stems\/keys$/);
    expect(deck.state.stemMode).toBe(true);
  } finally {
    mix.dispose();
  }
});

it('rejects malformed and missing forced channels without enabling the previous voices', async () => {
  const { mix, deck, graph } = mixer();
  try {
    deck.attachNativeStems('song', ['drums']);
    const voices = deck.state.stems;
    vi.mocked(fetch).mockImplementation(async () => Response.json({ stems: ['strings'] }));
    for (const names of [['strings', '../vocals'], ['strings', 'keys']]) {
      const refresh = deck.attachNativeStems('song', names, true);
      deck.stemPreset('all', 'automatic');
      await refresh;
      expect(deck.state.stems).toBe(voices);
      expect(deck.state.stemMode).toBe(false);
      expect(graph.media[2].src).toMatch(/\/stems\/drums$/);
    }
  } finally {
    mix.dispose();
  }
});

it.each(['vocals', 'original', 'automatic', 'all'] as const)('applies only the active selection to stale-run disk stems (%s)', async selection => {
  const { mix, deck } = mixer();
  try {
    const song = deck.state.song!;
    deck.load(song, ['vocals', 'drums'].map(stem => ({
      ...song, id: stem, audioUrl: '/' + stem, createdAt: new Date(0),
      derived: { from: song.id, fromTitle: 'Song', tool: 'stems', settings: { stem } },
    })));
    const disk = ['vocals', 'strings'];
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: disk }));
    const pending = deck.attachNativeStems(song.id, ['vocals', 'keys'], true, 42);
    deck.stemPreset('all', 'automatic');
    if (selection !== 'automatic') deck.stemPreset('vocals');
    if (selection === 'all') {
      deck.stemPreset('all');
      expect(deck.state.stems.every(stem => !stem.mute)).toBe(true);
    }
    if (selection === 'original') deck.stemPreset('original');
    await expect(pending).resolves.toBe('stale');
    await deck.attachNativeStems(song.id, disk);
    expect(deck.state.stems.map(stem => stem.label)).toEqual(disk);
    expect(deck.state.stemMode).toBe(selection === 'vocals' || selection === 'all');
    if (selection === 'all') expect(deck.state.stems.every(stem => !stem.mute)).toBe(true);
    if (selection === 'vocals') {
      expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label)).toEqual(['vocals']);
    }
  } finally {
    mix.dispose();
  }
});

it.each([false, true])('keeps available channels when Bass disappears unless Original was selected (%s)', async original => {
  const { mix, deck } = mixer();
  try {
    deck.attachNativeStems('song', ['bass', 'drums']);
    deck.stemPreset('bass');
    const disk = ['vocals', 'instrumental'];
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: disk }));
    const pending = deck.attachNativeStems('song', disk, true, 42);
    if (original) deck.stemPreset('original');
    await expect(pending).resolves.toBe('attached');
    expect(deck.state.stemMode).toBe(!original);
    expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label)).toEqual(disk);
  } finally {
    mix.dispose();
  }
});

it.each([42, 43])('only restores automatic All for a retry of the failed run (next run: %i)', async runId => {
  const { mix, deck } = mixer();
  try {
    const names = ['vocals', 'drums'];
    deck.attachNativeStems('song', names);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Interrupted'));
    const pending = deck.attachNativeStems('song', names, true, 42);
    deck.stemPreset('all', 'automatic');
    await expect(pending).rejects.toThrow('Interrupted');
    expect(deck.state.stemMode).toBe(false);
    await deck.attachNativeStems('song', ['vocals', 'strings']);
    expect(deck.state.stemMode).toBe(false);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: names }));
    await expect(deck.attachNativeStems('song', names, true, runId)).resolves.toBe('attached');
    expect(deck.state.stemMode).toBe(runId === 42);
  } finally {
    mix.dispose();
  }
});

it('reports a failed verification without a playback error and replaces same-name voices on retry', async () => {
  const { mix, deck, graph } = mixer();
  try {
    deck.attachNativeStems('song', ['keys']);
    const old = graph.media[2];
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Interrupted'));
    const pending = deck.attachNativeStems('song', ['keys'], true);
    deck.stemPreset('all', 'automatic');
    await expect(pending).rejects.toThrow('Interrupted');
    expect(deck.state).toMatchObject({ stemMode: false, error: null });
    expect(old.src).toMatch(/\/stems\/keys$/);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: ['keys'] }));
    await expect(deck.attachNativeStems('song', ['keys'], true)).resolves.toBe('attached');
    expect(old.src).toBe('');
    expect(graph.media[3].src).toMatch(/\/stems\/keys$/);
  } finally {
    mix.dispose();
  }
});

it.each(['vocals', 'original', 'all'] as const)('keeps the latest preset (%s) through a verification failure and retry', async preset => {
  const { mix, deck } = mixer();
  try {
    const names = ['vocals', 'drums'];
    deck.attachNativeStems('song', names);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Interrupted'));
    const pending = deck.attachNativeStems('song', names, true, 42);
    deck.stemPreset('all', 'automatic');
    deck.stemPreset('vocals');
    await expect(pending).rejects.toThrow('Interrupted');
    if (preset !== 'vocals') deck.stemPreset(preset);
    expect(deck.state.stemMode).toBe(preset !== 'original');
    if (preset === 'all') expect(deck.state.stems.every(stem => !stem.mute)).toBe(true);
    await deck.attachNativeStems('song', ['vocals', 'strings']);
    expect(deck.state.stemMode).toBe(preset !== 'original');
    if (preset === 'vocals') {
      expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label)).toEqual(['vocals']);
    }
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: DEFORMER_STEMS }));
    await expect(deck.attachNativeStems('song', [...DEFORMER_STEMS], true, 42)).resolves.toBe('attached');
    expect(deck.state.stemMode).toBe(preset !== 'original');
    if (preset !== 'original') {
      expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label))
        .toEqual(preset === 'vocals' ? ['vocals'] : DEFORMER_STEMS);
    }
  } finally {
    mix.dispose();
  }
});

it('keeps the latest preset when verified channels replace the playing set', async () => {
  const { mix, deck } = mixer();
  try {
    deck.attachNativeStems('song', ['vocals', 'drums']);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: DEFORMER_STEMS }));
    const refresh = deck.attachNativeStems('song', [...DEFORMER_STEMS], true);
    deck.stemPreset('all', 'automatic');
    deck.stemPreset('drums');
    deck.stemPreset('vocals');
    expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label)).toEqual(['vocals']);
    await refresh;
    expect(deck.state.stemMode).toBe(true);
    expect(deck.state.stems).toHaveLength(12);
    expect(deck.state.stems.filter(stem => !stem.mute).map(stem => stem.label)).toEqual(['vocals']);
  } finally {
    mix.dispose();
  }
});

it.each([false, true])('cancels pending All when stem mode is switched off (existing voices: %s)', async existing => {
  const { mix, deck } = mixer();
  try {
    if (existing) {
      deck.attachNativeStems('song', ['vocals', 'instrumental']);
      deck.stemPreset('vocals');
    }
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: DEFORMER_STEMS }));
    const refresh = deck.attachNativeStems('song', [...DEFORMER_STEMS], true);
    deck.stemPreset('all', 'automatic');
    deck.setStemMode(false);
    await refresh;
    expect(deck.state.stems).toHaveLength(12);
    expect(deck.state.stemMode).toBe(false);
  } finally {
    mix.dispose();
  }
});

it('applies All after disk verification and ignores a refresh from before a same-song reload', async () => {
  const { mix, deck } = mixer();
  try {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: DEFORMER_STEMS }));
    const refresh = deck.attachNativeStems('song', [...DEFORMER_STEMS], true);
    deck.stemPreset('all', 'automatic');
    expect(deck.state.stems).toHaveLength(0);
    await refresh;
    expect(deck.state.stems).toHaveLength(12);
    expect(deck.state.stemMode).toBe(true);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ stems: ['keys'] }));
    const stale = deck.attachNativeStems('song', ['keys'], true);
    deck.load({ id: 'song', audioUrl: '/new' } as Song, []);
    await stale;
    expect(deck.state.stems).toHaveLength(0);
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

it.each([false, true])('recovers from a failed cold stem decode unless cancelled (paused: %s)', async paused => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.seek(1.25);
    const release = delayNextDecode(graph, new Error('bad stem'));
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('instrumental');
    const playing = deck.play();
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(0);
    if (paused) deck.pause();
    release();
    await playing;
    await vi.advanceTimersByTimeAsync(0);
    if (paused) {
      expect(deck.state).toMatchObject({ playing: false, stemMode: true, error: null });
      expect(graph.grains).toHaveLength(0);
    } else {
      expect(deck.state).toMatchObject({ playing: true, stemMode: false, error: 'bad stem' });
      expect(graph.grains.map(source => source.gainAtStart)).toEqual([1]);
      expect(graph.grains[0].buffer?.getChannelData(0)[0]).toBe(1);
      expect(graph.grains[0].start).toHaveBeenCalledExactlyOnceWith(0, 1.25);
    }
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps synchronized sources on repeated play and preset selection but honors a small explicit seek', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset('all');
    await deck.play();
    expect(graph.grains).toHaveLength(3);
    graph.currentTime = 1;
    await deck.play();
    deck.stemPreset('all');
    deck.stemPreset('instrumental');
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(3);
    expect(graph.grains.map(source => source.connections[0].gain.value)).toEqual([0, 0, 1]);
    deck.seek(1.01);
    expect(graph.grains).toHaveLength(6);
    for (const source of graph.grains.slice(3)) expect(source.start).toHaveBeenCalledExactlyOnceWith(0, 1.01);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('resynchronizes a buffered stem that started behind the main clock', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.play();
    const createSource = graph.createBufferSource.bind(graph);
    vi.spyOn(graph, 'createBufferSource').mockImplementationOnce(() => {
      graph.currentTime += 0.125;
      return createSource();
    });
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('all');
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains[1].start).toHaveBeenCalledExactlyOnceWith(0, 0);
    await deck.play();
    expect(graph.grains).toHaveLength(3);
    expect(graph.grains[2].start).toHaveBeenCalledExactlyOnceWith(0, 0.125);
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

it('keeps a short stem out of the mix past its end and resumes it only at an in-range position', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    const short = graph.createBuffer(1, 1000, 1000);
    vi.spyOn(graph, 'decodeAudioData').mockResolvedValueOnce(short);
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset('all');
    deck.seek(1);
    await deck.play();
    const vocals = () => graph.grains.filter(source => source.buffer === short);
    expect(graph.grains).toHaveLength(2);
    expect(graph.grains[1].buffer?.getChannelData(0)[0]).toBe(3);
    expect(graph.grains[1].start).toHaveBeenCalledExactlyOnceWith(0, 1);
    expect(vocals()).toHaveLength(0);

    deck.seek(0.5);
    expect(vocals()[0].start).toHaveBeenCalledExactlyOnceWith(0, 0.5);
    deck.seek(1.5);
    expect(vocals()[0].connections).toHaveLength(0);
    deck.stemPreset('all');
    await deck.play();
    vi.advanceTimersByTime(250);
    expect(vocals()).toHaveLength(1);

    deck.pause();
    deck.startScratch();
    await deck.prepareScratch();
    const beforeScratch = graph.grains.length;
    deck.scratch(0.1);
    expect(graph.grains.slice(beforeScratch).map(grain => grain.buffer?.getChannelData(0)[0])).toEqual([3]);
    deck.endScratch();
    deck.seek(0.75);
    expect(vocals()).toHaveLength(1);
    await deck.play();
    expect(vocals()[1].start).toHaveBeenCalledExactlyOnceWith(0, 0.75);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('does not rewind an ended buffered stem until the main clock loops back into its range', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    const short = graph.createBuffer(1, 1000, 1000);
    short.getChannelData(0).fill(3, 250);
    vi.spyOn(graph, 'decodeAudioData').mockResolvedValueOnce(short);
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('all');
    deck.seek(0.25);
    deck.setLoopIn();
    deck.seek(2);
    deck.setLoopOut();
    deck.toggleLoop();
    deck.seek(0.5);
    await deck.play();
    const first = graph.grains[1];
    expect(first.buffer).toBe(short);
    graph.currentTime = 0.5;
    first.onended!();
    graph.currentTime = 0.75;
    vi.advanceTimersByTime(250);
    deck.stemPreset('all');
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(2);
    expect(first.connections).toHaveLength(0);
    deck.toggleLoop();
    const window = graph.grains[2];
    expect(window.start).toHaveBeenCalledExactlyOnceWith(0, 1);
    expect(window).toMatchObject({ loop: true, loopStart: 0, loopEnd: 1.75 });
    expect(window.buffer?.getChannelData(0)[1000]).toBe(0);
    expect(window.buffer?.getChannelData(0)[0]).toBe(3);
    graph.currentTime = 1.5;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBe(0.25);
    expect(graph.grains).toHaveLength(3);
    expect(graph.grains[0].start).toHaveBeenCalledExactlyOnceWith(0, 0.5);
    expect(window.connections[0].gain.value).toBe(1);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('loops the deck, long stem and silent-tailed short stem together without restarting on ticks', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.seek(1);
    deck.setLoopIn();
    deck.seek(1.3);
    deck.setLoopOut();
    deck.seek(1);
    const short = graph.createBuffer(1, 1150, 1000);
    short.getChannelData(0).fill(7, 1000);
    vi.spyOn(graph, 'decodeAudioData').mockResolvedValueOnce(short);
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset('all');
    await deck.play();
    const [main, vocals, drums] = graph.grains;
    for (const source of [main, drums]) {
      expect(source).toMatchObject({ loop: true, loopStart: 1, loopEnd: 1.3 });
      expect(source.start).toHaveBeenCalledExactlyOnceWith(0, 1);
    }
    expect(vocals.loop).toBe(true);
    expect(vocals.loopStart).toBe(0);
    expect(vocals.loopEnd).toBeCloseTo(0.3);
    expect(vocals.start).toHaveBeenCalledExactlyOnceWith(0, 0);
    expect(vocals.buffer!.length).toBeLessThanOrEqual(301);
    const samples = vocals.buffer!.getChannelData(0);
    expect(samples[0]).toBe(7);
    expect(samples[149]).toBe(7);
    expect(samples[150]).toBe(0);
    expect(samples[299]).toBe(0);
    graph.currentTime = 0.25;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBeCloseTo(1.25);
    graph.currentTime = 0.5;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBeCloseTo(1.2);
    deck.rate(2);
    graph.currentTime = 0.73;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBeCloseTo(1.06);
    expect(graph.grains).toHaveLength(3);
    graph.currentTime = 0.8;
    deck.toggleLoop();
    expect(deck.state.time).toBeCloseTo(1.2);
    expect(main.loop).toBe(false);
    expect(drums.loop).toBe(false);
    expect(vocals.connections).toHaveLength(0);
    graph.currentTime = 1;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBeCloseTo(1.6);
    expect(graph.grains).toHaveLength(3);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('schedules the short stem after the first pass and retimes it when the tempo changes', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    const short = graph.createBuffer(1, 1150, 1000);
    vi.spyOn(graph, 'decodeAudioData').mockResolvedValueOnce(short);
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('all');
    deck.seek(1);
    deck.setLoopIn();
    deck.seek(1.3);
    deck.setLoopOut();
    deck.seek(0);
    await deck.play();
    const [, scheduled, intro] = graph.grains;
    expect(intro.buffer).toBe(short);
    expect(intro.loop).toBe(false);
    expect(intro.start).toHaveBeenCalledExactlyOnceWith(0, 0);
    expect(scheduled.loop).toBe(true);
    expect(scheduled.start).toHaveBeenCalledExactlyOnceWith(1.3, 0);
    graph.currentTime = 0.5;
    deck.rate(2);
    expect(intro.connections).toHaveLength(0);
    expect(scheduled.connections).toHaveLength(0);
    expect(graph.grains[3].start).toHaveBeenCalledWith(expect.closeTo(0.9), 0);
    expect(graph.grains[4].start).toHaveBeenCalledExactlyOnceWith(0.5, 0.5);
    graph.currentTime = 0.95;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBeCloseTo(1.1);
    expect(graph.grains).toHaveLength(5);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('plays the intro before a loop and preserves its phase through scratch, pause and reload', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.seek(1);
    deck.setLoopIn();
    deck.seek(1.3);
    deck.setLoopOut();
    deck.seek(0);
    await deck.play();
    graph.currentTime = 0.75;
    vi.advanceTimersByTime(250);
    expect(deck.state.time).toBe(0.75);
    graph.currentTime = 1.5;
    deck.startScratch();
    expect(deck.state.time).toBeCloseTo(1.2);
    deck.scratch(-0.1);
    graph.currentTime = 2;
    deck.endScratch();
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains[2].start).toHaveBeenCalledWith(0, expect.closeTo(1.1));
    expect(graph.grains[2].loop).toBe(true);
    graph.currentTime = 2.25;
    deck.pause();
    expect(deck.state.time).toBeCloseTo(1.05);
    graph.currentTime = 3;
    await deck.play();
    expect(graph.grains[3].start).toHaveBeenCalledWith(0, expect.closeTo(1.05));
    deck.load({ id: 'next', audioUrl: '/next' } as Song, []);
    await deck.play();
    expect(graph.grains[4].loop).toBe(false);
    expect(deck.state.looping).toBe(false);
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('reports a buffered scratch decode failure without fetching twice and retries explicitly', async () => {
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    vi.spyOn(graph, 'decodeAudioData').mockRejectedValueOnce(new Error('bad audio buffer'));
    await deck.prepareScratch();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(deck.state).toMatchObject({ scratchReady: false, error: 'bad audio buffer' });
    await deck.prepareScratch();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(deck.state).toMatchObject({ scratchReady: true, error: null });
    await deck.play();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(graph.grains).toHaveLength(1);
  } finally {
    mix.dispose();
  }
});

it('ignores a cancelled scratch decode failure after the next song is ready', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    const release = delayNextDecode(graph, new Error('obsolete buffer'));
    const first = deck.prepareScratch();
    await vi.advanceTimersByTimeAsync(0);
    deck.load({ id: 'next', audioUrl: '/next' } as Song, []);
    await deck.prepareScratch();
    release();
    await first;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(deck.state).toMatchObject({ song: { id: 'next' }, scratchReady: true, error: null });
  } finally {
    mix.dispose();
  }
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

it.each(['original', 'instrumental'] as const)('defers a play toggle until the platter is released (%s)', async preset => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.attachNativeStems('song', ['vocals', 'drums']);
    deck.stemPreset(preset);
    await deck.prepareScratch();
    deck.seek(1);
    deck.startScratch();
    deck.toggle();
    await vi.advanceTimersByTimeAsync(0);
    graph.currentTime = 1;
    await vi.advanceTimersByTimeAsync(1000);
    expect(graph.grains).toHaveLength(0);
    expect(deck.state).toMatchObject({ playing: false, scratching: true, time: 1 });

    deck.scratch(0.25);
    const scratchCount = graph.grains.length;
    expect(scratchCount).toBe(preset === 'original' ? 1 : 2);
    graph.currentTime = 2;
    await vi.advanceTimersByTimeAsync(1000);
    expect(deck.state).toMatchObject({ playing: false, scratching: true, time: 1.25 });
    expect(graph.grains).toHaveLength(scratchCount);
    deck.endScratch();
    deck.endScratch();
    await vi.advanceTimersByTimeAsync(0);
    const transport = graph.grains.slice(scratchCount);
    expect(transport.map(source => source.gainAtStart)).toEqual(preset === 'original' ? [1] : [0, 0, 1]);
    for (const source of transport) expect(source.start).toHaveBeenCalledExactlyOnceWith(0, 1.25);
    expect(deck.state).toMatchObject({ playing: true, scratching: false, time: 1.25 });
  } finally {
    mix.dispose();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['toggle', 'pause', 'load', 'dispose'])('cancels a play requested during scratching on %s', async action => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    deck.attachNativeStems('song', ['drums']);
    deck.stemPreset('all');
    await deck.prepareScratch();
    deck.seek(1);
    deck.startScratch();
    deck.toggle();
    await vi.advanceTimersByTimeAsync(0);
    if (action === 'toggle') deck.toggle();
    if (action === 'pause') deck.pause();
    if (action === 'load') deck.load({ id: 'next', audioUrl: '/next' } as Song, []);
    if (action === 'dispose') mix.dispose();
    deck.endScratch();
    graph.currentTime = 2;
    await vi.advanceTimersByTimeAsync(2000);
    expect(graph.grains).toHaveLength(0);
    expect(deck.state).toMatchObject({ playing: false, scratching: false, time: action === 'load' ? 0 : 1 });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    if (action !== 'dispose') mix.dispose();
  }
});

it('resumes an already playing deck from the new scratch position', async () => {
  vi.useFakeTimers();
  const { mix, deck, graph } = mixer(WEBKITGTK);
  try {
    await deck.prepareScratch();
    await deck.play();
    graph.currentTime = 1;
    deck.startScratch();
    deck.scratch(-0.25);
    graph.currentTime = 2;
    deck.endScratch();
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.grains).toHaveLength(3);
    expect(graph.grains[2].start).toHaveBeenCalledExactlyOnceWith(0, 0.75);
    expect(deck.state.playing).toBe(true);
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
