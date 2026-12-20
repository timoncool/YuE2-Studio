import type { Song } from '../types';
import { stemOf } from './songStems';
import { compatibleNativeStems } from './separationStems';
import { readDjNativeStems } from './djSeparation';
import { apiUrl } from './apiBase';
import { MAX_PLAYBACK_RATE, MIN_PLAYBACK_RATE } from './playbackTempo';
import { BufferMediaElement, mediaElementSourceSilences } from './bufferMedia';

/** Web Audio mixing uses equal-power crossfades so the middle does not fall silent. */
export function crossfadeGains(value: number): [number, number] {
  const x = Math.min(1, Math.max(0, value));
  return [Math.cos(x * Math.PI / 2), Math.sin(x * Math.PI / 2)];
}
export function rateForSync(sourceBpm: number, targetBpm: number, targetRate: number): number {
  return Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, targetBpm * targetRate / sourceBpm));
}
export function songBpm(song: Song | null): number | null {
  if (!song) return null;
  if (song.bpm && Number.isFinite(song.bpm) && song.bpm > 0) return song.bpm;
  const match = /\b(\d{2,3}(?:\.\d+)?)\s*bpm\b/i.exec(song.style ?? '');
  return match ? Number(match[1]) : null;
}

export interface DjStem {
  id: string;
  label: string;
  level: number;
  mute: boolean;
  solo: boolean;
}
export interface DjDeckSnapshot {
  song: Song | null;
  playing: boolean;
  time: number;
  duration: number;
  rate: number;
  level: number;
  filter: number;
  echo: number;
  eq: [number, number, number];
  cue: number;
  hotCues: Array<number | null>;
  loopIn: number;
  loopOut: number;
  looping: boolean;
  stemMode: boolean;
  stems: DjStem[];
  scratchReady: boolean;
  scratching: boolean;
  bpm: number | null;
  error: string | null;
}
/** A deck's audio: a media element fed into the graph, or, where such a feed goes silent, a decoded buffer. */
type DeckMedia = HTMLAudioElement | BufferMediaElement;
type StemPreset = 'original' | 'all' | 'vocals' | 'instrumental' | 'bass' | 'drums';
type StemRefresh = { preset?: StemPreset; runId?: number; failed?: boolean };
interface StemVoice {
  audio: DeckMedia;
  source: AudioNode | null;
  gain: GainNode;
  state: DjStem;
}
const clamped = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Number.isFinite(value) ? value : min));
const MIN_LOOP_SECONDS = 0.25;
const STEM_DRIFT_SECONDS = 0.045;

/**
 * Each deck has its own audio elements, EQ, filter, cue points, loops, stem mixer and
 * short sample-grain scratch playback. Both feed the same AudioContext/master bus.
 * The studio's own player is paused on entering DJ mode: no competing sound sources.
 */
/** Do not sum stems made by different separators of the same song. */
export function latestLibraryStems(songId: string, library: Song[]): Song[] {
  const stems = library.filter(song => song.audioUrl && song.derived?.from === songId && stemOf(song) !== null)
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const model = stems[0]?.derived?.settings?.model;
  const roles = new Set<string>();
  return stems.filter(stem => {
    const role = stemOf(stem)!;
    if (stem.derived?.settings?.model !== model || roles.has(role)) return false;
    roles.add(role);
    return true;
  });
}

export class DjDeck {
  private readonly ctx: AudioContext;
  private readonly input: GainNode;
  private readonly mainGain: GainNode;
  private readonly mainSource: AudioNode | null;
  private readonly eqNodes: [BiquadFilterNode, BiquadFilterNode, BiquadFilterNode];
  private readonly filterNode: BiquadFilterNode;
  private readonly delay: DelayNode;
  private readonly feedback: GainNode;
  private readonly wet: GainNode;
  readonly output: GainNode;
  readonly meter: AnalyserNode;
  private readonly audio: DeckMedia;
  private readonly buffered = mediaElementSourceSilences();
  private stemVoices: StemVoice[] = [];
  private readonly changed: () => void;
  private scratchBuffer: AudioBuffer | null = null;
  private readonly scratchStems = new Map<StemVoice, AudioBuffer>();
  private scratchRequest: AbortController | null = null;
  private scratchPromise: Promise<void> | null = null;
  private scratchError: string | null = null;
  private scratchPrevious = 0;
  private scratchLastAt = -1;
  private scratchSources: AudioBufferSourceNode[] = [];
  private disposed = false;
  private playingRequested = false;
  private pendingSeek: number | null = null;
  private pendingStemRefresh: StemRefresh | null = null;
  private activeStemPreset?: StemPreset;
  private playAttempt = 0;
  private stemAttempt = 0;
  private releaseStemWait: (() => void) | null = null;

  state: DjDeckSnapshot = {
    song: null, playing: false, time: 0, duration: 0, rate: 1, level: 1, filter: 0,
    echo: 0, eq: [0, 0, 0], cue: 0, hotCues: [null, null, null, null],
    loopIn: 0, loopOut: 0, looping: false, stemMode: false, stems: [],
    scratchReady: false, scratching: false, bpm: null, error: null,
  };

  constructor(ctx: AudioContext, destination: AudioNode, changed: () => void) {
    this.ctx = ctx;
    this.changed = changed;
    this.input = ctx.createGain();
    this.mainGain = ctx.createGain();
    this.mainGain.connect(this.input);
    const main = this.media(this.mainGain, 'metadata');
    this.audio = main.audio;
    this.mainSource = main.source;
    this.eqNodes = [ctx.createBiquadFilter(), ctx.createBiquadFilter(), ctx.createBiquadFilter()];
    this.eqNodes[0].type = 'lowshelf';
    this.eqNodes[0].frequency.value = 240;
    this.eqNodes[1].type = 'peaking';
    this.eqNodes[1].frequency.value = 1300;
    this.eqNodes[1].Q.value = 0.7;
    this.eqNodes[2].type = 'highshelf';
    this.eqNodes[2].frequency.value = 5200;
    this.filterNode = ctx.createBiquadFilter();
    this.filterNode.type = 'allpass';
    this.delay = ctx.createDelay(2);
    this.delay.delayTime.value = 0.28;
    this.feedback = ctx.createGain();
    this.feedback.gain.value = 0.32;
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.output = ctx.createGain();
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 512;
    this.input.connect(this.eqNodes[0]);
    this.eqNodes[0].connect(this.eqNodes[1]);
    this.eqNodes[1].connect(this.eqNodes[2]);
    this.eqNodes[2].connect(this.filterNode);
    this.filterNode.connect(this.output);
    this.filterNode.connect(this.delay);
    this.delay.connect(this.feedback).connect(this.delay);
    this.delay.connect(this.wet).connect(this.output);
    this.output.connect(this.meter).connect(destination);
    this.audio.addEventListener('loadedmetadata', () => {
      if (this.disposed || this.audio.readyState === 0) return;
      this.state.duration = Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
      this.state.loopIn = Math.min(this.state.loopIn, this.state.duration);
      this.state.loopOut = Math.min(this.state.loopOut || this.state.duration, this.state.duration);
      if (!this.hasLoop()) this.state.looping = false;
      void this.applyBufferedLoop();
      if (this.pendingSeek !== null) {
        const position = this.pendingSeek;
        this.pendingSeek = null;
        try { this.seek(position); } catch { this.state.time = this.audio.currentTime; }
      }
      this.changed();
    });
    this.audio.addEventListener('timeupdate', () => this.updateTime());
    this.audio.addEventListener('ended', () => {
      this.playAttempt++;
      this.invalidateStemAttempt();
      if (this.playingRequested && this.state.looping && this.hasLoop()) {
        this.seek(this.state.loopIn);
        void this.play();
        return;
      }
      this.playingRequested = false;
      this.state.playing = false;
      this.stopStems();
      this.changed();
    });
    this.audio.addEventListener('error', () => {
      if (this.disposed) return;
      this.state.error = this.audio.error?.message || 'Unable to play this audio file.';
      this.changed();
    });
  }

  /** A media element feeding `output`; a decoded buffer where an element's feed would go silent. */
  private media(output: AudioNode, preload: 'metadata' | 'none'): { audio: DeckMedia; source: AudioNode | null } {
    if (this.buffered) {
      const audio = new BufferMediaElement(this.ctx, output);
      audio.preload = preload;
      audio.crossOrigin = 'anonymous';
      return { audio, source: null };
    }
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.crossOrigin = 'anonymous';
    audio.preservesPitch = false;
    const source = this.ctx.createMediaElementSource(audio);
    source.connect(output);
    return { audio, source };
  }

  private updateTime(): void {
    if (this.pendingSeek !== null) return;
    this.state.time = this.audio.currentTime || 0;
    if (!this.buffered && this.state.looping && this.state.loopOut > this.state.loopIn && this.state.time >= this.state.loopOut) {
      this.seek(this.state.loopIn);
    }
    if (this.state.stemMode) {
      if (this.buffered) void this.syncBufferedStems();
      else for (const { audio } of this.stemVoices) {
        if (Math.abs(audio.currentTime - this.audio.currentTime) > STEM_DRIFT_SECONDS) audio.currentTime = this.audio.currentTime;
      }
    }
    this.changed();
  }

  load(song: Song, library: Song[]): void {
    if (this.disposed || !song.audioUrl) return;
    this.pendingSeek = null;
    this.pendingStemRefresh = null;
    this.activeStemPreset = undefined;
    this.playAttempt++;
    this.invalidateStemAttempt();
    this.scratchRequest?.abort();
    this.scratchRequest = null;
    this.scratchPromise = null;
    this.scratchError = null;
    this.scratchBuffer = null;
    this.stopScratchGrains();
    this.scratchLastAt = -1;
    this.playingRequested = false;
    this.audio.pause();
    this.stopStems();
    this.clearStemVoices();
    this.audio.src = song.audioUrl;
    this.audio.load();
    this.audio.defaultPlaybackRate = 1;
    this.audio.playbackRate = 1;
    this.audio.preservesPitch = false;
    this.mainGain.gain.value = 1;
    this.state = {
      song, playing: false, time: 0, duration: 0, rate: 1, level: this.state.level,
      filter: this.state.filter, echo: this.state.echo, eq: [this.state.eq[0], this.state.eq[1], this.state.eq[2]],
      cue: 0, hotCues: [null, null, null, null], loopIn: 0, loopOut: 0, looping: false,
      stemMode: false, stems: [], scratchReady: false, scratching: false,
      bpm: songBpm(song), error: null,
    };
    for (const stem of latestLibraryStems(song.id, library)) {
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.input);
      // a buffered stem is decoded when stem mode first needs it, not with every loaded track
      const { audio, source } = this.media(gain, 'none');
      audio.src = stem.audioUrl!;
      const state: DjStem = { id: stem.id, label: stemOf(stem) ?? 'other', level: 1, mute: false, solo: false };
      this.stemVoices.push({ audio, source, gain, state });
    }
    this.state.stems = this.stemVoices.map(voice => ({ ...voice.state }));
    this.changed();
    // Prepare scratch audio in the background as soon as the track is loaded.
    // Playback starts independently; the platter becomes scratch-ready when decoding finishes.
    void this.prepareScratch();
  }


  /** Reuse the native separator's files immediately, without needing a DJ-mode restart.
   * Their source track stays on the deck: the main clock remains the transport.
   */
  async attachNativeStems(songId: string, names: string[], force = false, runId?: number): Promise<'attached' | 'unchanged' | 'stale' | 'superseded'> {
    if (this.disposed || this.state.song?.id !== songId) return 'superseded';
    let stems: string[];
    let preset = this.state.stemMode ? this.activeStemPreset : undefined;
    if (force) {
      const previous = this.pendingStemRefresh;
      const refresh: StemRefresh = { runId, preset };
      if (previous?.failed && runId !== undefined && previous.runId === runId) {
        refresh.preset = previous.preset;
      }
      this.pendingStemRefresh = refresh;
      try {
        stems = await readDjNativeStems(songId, Array.isArray(names) ? names : []);
        if (this.pendingStemRefresh !== refresh) return 'superseded';
        preset = refresh.preset;
        this.pendingStemRefresh = null;
      } catch (error) {
        if (this.pendingStemRefresh !== refresh) return 'superseded';
        // Keep tracking the user's selection until retry, without delaying controls on the old voices.
        refresh.failed = true;
        throw error;
      }
    } else {
      if (!this.pendingStemRefresh?.failed) this.pendingStemRefresh = null;
      stems = compatibleNativeStems(names);
    }
    if (!stems.length) return 'stale';
    const loaded = this.state.stems;
    if (!force && loaded.length === stems.length && loaded.every(stem => stems.includes(stem.label))) return 'unchanged';
    const enabled = this.state.stemMode;
    // Internal mode changes during a disk fallback must not overwrite the retry selection.
    const failedRefresh = this.pendingStemRefresh;
    this.pendingStemRefresh = null;
    if (enabled) this.setStemMode(false);
    this.clearStemVoices();
    for (const name of stems) {
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.input);
      const { audio, source } = this.media(gain, 'none');
      audio.src = apiUrl(`/v1/library/songs/${encodeURIComponent(songId)}/stems/${encodeURIComponent(name)}`);
      audio.playbackRate = this.state.rate;
      if (audio instanceof BufferMediaElement && this.state.looping) audio.setLoop(this.state.loopIn, this.state.loopOut);
      this.stemVoices.push({ audio, source, gain,
        state: { id: `${songId}:${name}`, label: name, level: 1, mute: false, solo: false } });
    }
    this.state.stems = this.stemVoices.map(voice => ({ ...voice.state }));
    this.activeStemPreset = undefined;
    this.changed();
    const applied = preset && this.stemPreset(preset);
    if (!applied && enabled) this.setStemMode(true);
    this.pendingStemRefresh = failedRefresh;
    return 'attached';
  }

  /** The named buttons are actual separated audio, not EQ-only approximations. */
  stemPreset(preset: StemPreset, source: 'explicit' | 'automatic' = 'explicit'): boolean {
    if (this.pendingStemRefresh) {
      this.pendingStemRefresh.preset = preset;
      if (source === 'automatic') return true;
    }
    if (preset === 'original') { this.setStemMode(false); return true; }
    if (!this.stemVoices.length) return false;
    const available = this.stemVoices.some(voice => voice.state.label === preset);
    if (preset !== 'all' && preset !== 'instrumental' && !available) return false;
    if (preset === 'instrumental' && !this.stemVoices.some(voice => voice.state.label !== 'vocals')) return false;
    this.activeStemPreset = preset;
    for (const voice of this.stemVoices) {
      const name = voice.state.label;
      const selected = preset === 'all' || (preset === 'instrumental' ? name !== 'vocals' : name === preset);
      voice.state = { ...voice.state, mute: !selected, solo: false };
    }
    this.state.stems = this.stemVoices.map(voice => ({ ...voice.state }));
    this.setStemMode(true);
    this.applyStemLevels();
    this.changed();
    return true;
  }

  private clearStemVoices(): void {
    this.scratchStems.clear();
    for (const voice of this.stemVoices) {
      voice.audio.pause();
      voice.audio.removeAttribute('src');
      voice.audio.load();
      voice.source?.disconnect();
      voice.gain.disconnect();
    }
    this.stemVoices = [];
  }

  async play(): Promise<void> {
    if (this.disposed || !this.state.song) return;
    this.playingRequested = true;
    if (this.state.scratching) return;
    this.state.error = null;
    const attempt = ++this.playAttempt;
    this.invalidateStemAttempt();
    try {
      await this.ctx.resume();
      if (attempt !== this.playAttempt) return;
      if (this.audio instanceof BufferMediaElement && this.audio.paused) {
        await this.audio.prepare();
        if (attempt !== this.playAttempt) return;
        if (!this.audio.decoded) throw new Error(this.audio.error?.message ?? 'Unable to play this audio file.');
        // A cold start must not play (or record) the original while a selected preset loads.
        while (this.state.stemMode && !this.bufferedStemsReady()) {
          await this.prepareBufferedStems();
          if (attempt !== this.playAttempt) return;
        }
        this.applyStemLevels(true);
      }
      await this.audio.play();
      if (attempt !== this.playAttempt) return;
      if (this.buffered) this.state.time = this.audio.currentTime;
      if (this.state.stemMode) {
        await this.playStems();
      }
      if (attempt !== this.playAttempt) return;
      this.state.playing = true;
    } catch (error) {
      if (attempt !== this.playAttempt) return;
      this.playingRequested = false;
      this.audio.pause();
      this.stopStems();
      this.state.playing = false;
      this.state.error = error instanceof Error ? error.message : String(error);
    }
    this.changed();
  }

  pause(): void {
    this.playAttempt++;
    this.invalidateStemAttempt();
    this.playingRequested = false;
    this.pauseTransport();
    this.state.playing = false;
    this.changed();
  }

  private pauseTransport(): void {
    this.audio.pause();
    if (this.buffered && this.pendingSeek === null) this.state.time = this.audio.currentTime;
    this.stopStems();
  }

  toggle(): void {
    if (this.playingRequested) this.pause();
    else void this.play();
  }

  seek(seconds: number): void {
    if (!this.state.song) return;
    const waiting = this.audio.readyState === 0;
    const duration = this.audio.duration;
    const value = clamped(seconds, 0, !waiting && Number.isFinite(duration) ? duration : Number.MAX_SAFE_INTEGER);
    this.pendingSeek = waiting ? value : null;
    if (!waiting) {
      this.audio.currentTime = value;
      if (this.buffered) void this.syncBufferedStems(true);
      else this.syncStemClock();
    }
    this.state.time = this.buffered && !waiting ? this.audio.currentTime : value;
    this.changed();
  }
  private syncStemClock(): void {
    const position = this.audio.currentTime;
    for (const { audio } of this.stemVoices) {
      audio.currentTime = position;
      if (audio.playbackRate !== this.state.rate) audio.playbackRate = this.state.rate;
    }
  }

  private async syncBufferedStems(seeking = false): Promise<void> {
    const attempt = this.stemAttempt;
    const position = this.audio.currentTime;
    const resume = this.state.stemMode && this.playingRequested && !this.audio.paused &&
      !this.state.scratching && this.bufferedStemsReady();
    const starts: Promise<void>[] = [];
    try {
      for (const { audio } of this.stemVoices) {
        // Playing a buffer at its end would rewind it, even though the main track is still advancing.
        if (!(audio instanceof BufferMediaElement)) throw new Error('Expected buffered stem audio.');
        if (position >= audio.playbackEnd) {
          audio.pause();
          continue;
        }
        const stemTime = audio.currentTime;
        let drift = Math.abs(stemTime - position);
        if (this.state.looping && stemTime >= this.state.loopIn && position >= this.state.loopIn) {
          drift = Math.min(drift, Math.abs(this.state.loopOut - this.state.loopIn - drift));
        }
        if (seeking || audio.paused || drift > STEM_DRIFT_SECONDS) {
          audio.currentTime = position;
        }
        if (audio.playbackRate !== this.state.rate) audio.playbackRate = this.state.rate;
        if (resume && audio.paused) starts.push(audio.play());
      }
      if (starts.length) await Promise.all(starts);
    } catch (error) {
      if (attempt === this.stemAttempt && this.state.stemMode) this.failStems(error);
    }
  }
  private stopStems(): void {
    for (const voice of this.stemVoices) voice.audio.pause();
  }

  rate(rate: number): void {
    const next = clamped(rate, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE);
    if (this.buffered && this.pendingSeek === null) this.state.time = this.audio.currentTime;
    this.state.rate = next;
    this.audio.defaultPlaybackRate = next;
    this.audio.playbackRate = next;
    this.audio.preservesPitch = false;
    for (const voice of this.stemVoices) {
      voice.audio.playbackRate = next;
      voice.audio.preservesPitch = false;
    }
    this.changed();
  }

  gain(level: number): void { this.state.level = clamped(level, 0, 1.5); this.changed(); }
  equalizer(band: number, db: number): void {
    if (band < 0 || band > 2) return;
    this.state.eq[band] = clamped(db, -18, 12);
    this.eqNodes[band].gain.setTargetAtTime(this.state.eq[band], this.ctx.currentTime, 0.015);
    this.changed();
  }
  filter(amount: number): void {
    const x = clamped(amount, -1, 1);
    this.state.filter = x;
    if (Math.abs(x) < 0.01) this.filterNode.type = 'allpass';
    else if (x < 0) {
      this.filterNode.type = 'lowpass';
      this.filterNode.frequency.setTargetAtTime(20000 * Math.pow(120 / 20000, -x), this.ctx.currentTime, 0.015);
    } else {
      this.filterNode.type = 'highpass';
      this.filterNode.frequency.setTargetAtTime(20 * Math.pow(8000 / 20, x), this.ctx.currentTime, 0.015);
    }
    this.changed();
  }
  echo(amount: number): void {
    this.state.echo = clamped(amount, 0, 1);
    this.wet.gain.setTargetAtTime(this.state.echo * 0.7, this.ctx.currentTime, 0.015);
    this.changed();
  }

  private invalidateStemAttempt(): void {
    this.stemAttempt++;
    this.releaseStemWait?.();
    this.releaseStemWait = null;
  }

  private bufferedStemsReady(): boolean {
    return this.stemVoices.every(({ audio }) => audio instanceof BufferMediaElement && audio.decoded);
  }

  private failStems(error: unknown): void {
    this.state.error = error instanceof Error ? error.message : String(error);
    this.setStemMode(false);
  }

  private async prepareBufferedStems(): Promise<void> {
    const attempt = this.stemAttempt;
    // Changing the selection must release play() even if a decoder never settles.
    const cancelled = new Promise<void>(resolve => { this.releaseStemWait = resolve; });
    const ready = Promise.all(this.stemVoices.map(async ({ audio }) => {
      if (!(audio instanceof BufferMediaElement)) throw new Error('Expected buffered stem audio.');
      await audio.prepare();
      if (!audio.decoded) throw new Error(audio.error?.message ?? 'Unable to decode stem audio.');
    }));
    try {
      await Promise.race([ready, cancelled]);
    } catch (error) {
      if (attempt === this.stemAttempt) this.failStems(error);
    } finally {
      if (attempt === this.stemAttempt) this.releaseStemWait = null;
    }
  }

  private async playStems(): Promise<void> {
    this.invalidateStemAttempt();
    const attempt = this.stemAttempt;
    try {
      if (this.buffered && !this.bufferedStemsReady()) {
        await this.prepareBufferedStems();
        if (attempt !== this.stemAttempt || !this.playingRequested || this.state.scratching) return;
      }
      if (this.buffered) {
        await this.applyBufferedLoop();
        if (attempt === this.stemAttempt) this.applyStemLevels();
      } else {
        this.syncStemClock();
        await Promise.all(this.stemVoices.map(voice => voice.audio.play()));
      }
    } catch (error) {
      if (attempt !== this.stemAttempt || !this.state.stemMode) return;
      this.failStems(error);
    }
  }

  setStemMode(enabled: boolean): void {
    if (this.pendingStemRefresh) {
      if (!enabled) this.pendingStemRefresh.preset = 'original';
      else if (this.pendingStemRefresh.preset === 'original') this.pendingStemRefresh.preset = 'all';
    }
    if (!this.stemVoices.length) return;
    this.invalidateStemAttempt();
    if (this.state.stemMode !== enabled) {
      this.stopScratchGrains();
      this.scratchRequest?.abort();
      this.scratchRequest = null;
      this.scratchPromise = null;
      this.state.stemMode = enabled;
      this.state.scratchReady = enabled
        ? this.stemVoices.every(voice => this.scratchStems.has(voice))
        : this.scratchBuffer !== null;
      if (this.state.scratching) void this.prepareScratch();
    }
    this.applyStemLevels();
    if (enabled && this.playingRequested && !this.state.scratching && (!this.buffered || !this.audio.paused)) {
      void this.playStems();
    } else {
      this.stopStems();
      if (enabled) for (const voice of this.stemVoices) {
        if (voice.audio instanceof BufferMediaElement) void voice.audio.prepare();
      }
    }
    this.changed();
  }

  updateStem(id: string, change: Partial<Pick<DjStem, 'level' | 'mute' | 'solo'>>): void {
    const voice = this.stemVoices.find(entry => entry.state.id === id);
    if (!voice) return;
    voice.state = { ...voice.state, ...change, level: clamped(change.level ?? voice.state.level, 0, 1.5) };
    this.state.stems = this.stemVoices.map(entry => ({ ...entry.state }));
    this.applyStemLevels();
    this.changed();
  }

  private applyStemLevels(immediate = false): void {
    // Keep the original on the bus until the whole buffered mix can start together.
    const enabled = this.state.stemMode && (!this.buffered || this.state.scratching || this.bufferedStemsReady());
    const now = this.ctx.currentTime;
    const setLevel = (gain: AudioParam, level: number) => {
      if (immediate) gain.setValueAtTime(level, now);
      else gain.setTargetAtTime(level, now, 0.02);
    };
    setLevel(this.mainGain.gain, enabled ? 0 : 1);
    const solos = this.stemVoices.some(voice => voice.state.solo);
    for (const voice of this.stemVoices) {
      const state = voice.state;
      const level = enabled && !state.mute && (!solos || state.solo) ? state.level : 0;
      setLevel(voice.gain.gain, level);
    }
  }

  setCue(): void { this.state.cue = this.state.time; this.changed(); }
  cue(): void { this.pause(); this.seek(this.state.cue); }
  setHotCue(index: number): void {
    if (index < 0 || index >= this.state.hotCues.length) return;
    this.state.hotCues[index] = this.state.time;
    this.changed();
  }
  hotCue(index: number): void {
    const time = this.state.hotCues[index];
    if (time !== null && time !== undefined) this.seek(time);
  }
  setLoopIn(): void {
    if (this.buffered && this.pendingSeek === null) this.state.time = this.audio.currentTime;
    this.state.loopIn = clamped(this.state.time, 0, this.state.duration);
    if (!this.hasLoop()) {
      this.state.loopOut = Math.min(this.state.duration, this.state.loopIn + 4);
      if (!this.hasLoop()) this.state.looping = false;
    }
    void this.applyBufferedLoop();
    this.changed();
  }
  setLoopOut(): void {
    if (this.buffered && this.pendingSeek === null) this.state.time = this.audio.currentTime;
    this.state.loopOut = clamped(Math.max(this.state.loopIn + MIN_LOOP_SECONDS, this.state.time), this.state.loopIn, this.state.duration);
    this.state.looping = this.hasLoop();
    void this.applyBufferedLoop();
    this.changed();
  }
  toggleLoop(): void {
    if (!this.hasLoop()) return;
    this.state.looping = !this.state.looping;
    void this.applyBufferedLoop();
    this.changed();
  }

  private applyBufferedLoop(): Promise<void> | void {
    if (!(this.audio instanceof BufferMediaElement)) return;
    const start = this.state.looping ? this.state.loopIn : 0;
    const end = this.state.looping ? this.state.loopOut : 0;
    this.audio.setLoop(start, end);
    for (const { audio } of this.stemVoices) {
      if (audio instanceof BufferMediaElement) audio.setLoop(start, end);
    }
    if (this.pendingSeek === null) this.state.time = this.audio.currentTime;
    if (this.state.stemMode && !this.audio.paused) return this.syncBufferedStems();
  }

  private hasLoop(): boolean {
    return this.state.loopOut >= this.state.loopIn + MIN_LOOP_SECONDS && this.state.loopOut <= this.state.duration;
  }

  /** The pitch bend wheel has no artificial sound-sample length limit.
   * The track is decoded on first scratch, and small forward/reverse grains
   * are played at the actual pointer position while its transport is paused.
   */
  async prepareScratch(): Promise<void> {
    const url = this.state.song?.audioUrl;
    if (!url || this.state.scratchReady || this.scratchPromise) return this.scratchPromise ?? Promise.resolve();
    const stems = this.state.stemMode ? this.stemVoices : [];
    const request = new AbortController();
    this.scratchRequest = request;
    this.scratchPromise = (async () => {
      try {
        const decode = async (source: string, media?: DeckMedia) => {
          // a buffered deck already holds the decoded track: scratch from the same audio
          if (media instanceof BufferMediaElement) {
            await media.prepare();
            if (!media.decoded) throw new Error(media.error?.message ?? 'Could not read audio for scratching.');
            return media.decoded;
          }
          const response = await fetch(source, { signal: request.signal });
          if (!response.ok) throw new Error('Could not read audio for scratching.');
          return this.ctx.decodeAudioData(await response.arrayBuffer());
        };
        if (stems.length) {
          for (const voice of stems) {
            if (this.scratchStems.has(voice)) continue;
            const decoded = await decode(voice.audio.src, voice.audio);
            if (request.signal.aborted) return;
            this.scratchStems.set(voice, decoded);
          }
        } else {
          const decoded = await decode(url, this.audio);
          if (request.signal.aborted) return;
          this.scratchBuffer = decoded;
        }
        if (this.buffered && this.state.error === this.scratchError) this.state.error = null;
        this.scratchError = null;
        this.state.scratchReady = true;
        this.changed();
      } catch (error) {
        if (!request.signal.aborted) {
          this.scratchError = error instanceof Error ? error.message : String(error);
          this.state.error = this.scratchError;
          this.changed();
        }
      } finally {
        if (this.scratchRequest === request) {
          this.scratchRequest = null;
          this.scratchPromise = null;
        }
      }
    })();
    await this.scratchPromise;
  }

  startScratch(): void {
    if (!this.state.song) return;
    this.playAttempt++;
    this.invalidateStemAttempt();
    this.state.scratching = true;
    this.pauseTransport();
    if (this.buffered && this.state.stemMode) this.applyStemLevels();
    this.scratchPrevious = this.state.time;
    this.scratchLastAt = -1;
    void this.ctx.resume();
    void this.prepareScratch();
    this.changed();
  }

  scratch(deltaSeconds: number): void {
    if (!this.state.scratching || !this.state.song || !Number.isFinite(deltaSeconds)) return;
    const position = clamped(this.scratchPrevious + deltaSeconds, 0, this.state.duration || Number.MAX_SAFE_INTEGER);
    this.scratchPrevious = position;
    // Track the stylus position without repeatedly seeking every stem's media element.
    this.audio.currentTime = position;
    this.state.time = position;
    this.changed();
    if (!this.state.scratchReady || Math.abs(deltaSeconds) < 0.0005) return;

    // Bounded, overlapping windowed grains are smoother than one full sample
    // for every pointer event; a reversed window provides backwards scratching.
    const now = this.ctx.currentTime;
    if (this.scratchLastAt >= 0 && now - this.scratchLastAt < 0.028) return;
    this.scratchLastAt = now;
    const backwards = deltaSeconds < 0;
    if (this.state.stemMode) {
      for (const voice of this.stemVoices) {
        const decoded = this.scratchStems.get(voice);
        if (!decoded || (this.buffered && position >= decoded.duration)) continue;
        this.playScratchGrain(decoded, voice.gain, position, backwards, now);
      }
    } else if (this.scratchBuffer) {
      this.playScratchGrain(this.scratchBuffer, this.input, position, backwards, now);
    }
  }

  private playScratchGrain(decoded: AudioBuffer, destination: AudioNode, position: number, backwards: boolean, now: number): void {
    const lengthSeconds = 0.09;
    const frames = Math.min(decoded.length, Math.max(128, Math.round(decoded.sampleRate * lengthSeconds)));
    if (decoded.length < 128) return;
    const start = Math.max(0, Math.min(decoded.length - frames, Math.round(position * decoded.sampleRate) - (backwards ? frames : 0)));
    const grain = this.ctx.createBuffer(decoded.numberOfChannels, frames, decoded.sampleRate);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const original = decoded.getChannelData(channel);
      const target = grain.getChannelData(channel);
      for (let frame = 0; frame < frames; frame++) {
        target[frame] = original[start + (backwards ? frames - 1 - frame : frame)];
      }
    }
    const source = this.ctx.createBufferSource();
    const envelope = this.ctx.createGain();
    source.buffer = grain;
    const duration = frames / decoded.sampleRate;
    envelope.gain.setValueAtTime(0, now);
    envelope.gain.linearRampToValueAtTime(0.45, now + Math.min(0.014, duration / 4));
    envelope.gain.setValueAtTime(0.45, now + duration * 0.62);
    envelope.gain.linearRampToValueAtTime(0, now + duration);
    source.connect(envelope).connect(destination);
    source.onended = () => {
      source.disconnect();
      envelope.disconnect();
      this.scratchSources = this.scratchSources.filter(entry => entry !== source);
    };
    this.scratchSources.push(source);
    source.start(now);
    source.stop(now + duration);
  }

  private stopScratchGrains(): void {
    for (const source of this.scratchSources) {
      source.disconnect();
      try { source.stop(); } catch { /* already stopped */ }
    }
    this.scratchSources = [];
  }

  endScratch(): void {
    if (!this.state.scratching) return;
    this.state.scratching = false;
    if (this.buffered && this.state.stemMode) this.applyStemLevels();
    if (this.playingRequested) void this.play();
    this.changed();
  }

  close(): void {
    this.disposed = true;
    this.pendingStemRefresh = null;
    this.scratchRequest?.abort();
    this.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.clearStemVoices();
    this.stopScratchGrains();
    this.mainSource?.disconnect();
    this.mainGain.disconnect();
    this.input.disconnect();
    this.output.disconnect();
    this.meter.disconnect();
    this.delay.disconnect();
    this.feedback.disconnect();
    this.wet.disconnect();
  }
}

export class DjMixer {
  readonly context: AudioContext;
  readonly decks: [DjDeck, DjDeck];
  private readonly bus: GainNode;
  private readonly recordingOutput: MediaStreamAudioDestinationNode;
  private crossfade = 0.5;
  private readonly onChange: () => void;
  private recorder: MediaRecorder | null = null;
  private startingRecording = false;
  private recordingParts: Blob[] = [];
  recording = false;

  constructor(onChange: () => void) {
    this.onChange = onChange;
    this.context = new AudioContext({ latencyHint: 'interactive' });
    this.bus = this.context.createGain();
    const limiter = this.context.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 8;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;
    this.bus.connect(limiter).connect(this.context.destination);
    this.recordingOutput = this.context.createMediaStreamDestination();
    limiter.connect(this.recordingOutput);
    this.decks = [
      new DjDeck(this.context, this.bus, onChange),
      new DjDeck(this.context, this.bus, onChange),
    ];
    this.setCrossfade(0.5);
  }

  setCrossfade(value: number): void {
    this.crossfade = clamped(value, 0, 1);
    const [a, b] = crossfadeGains(this.crossfade);
    this.decks[0].output.gain.setTargetAtTime(a * this.decks[0].state.level, this.context.currentTime, 0.012);
    this.decks[1].output.gain.setTargetAtTime(b * this.decks[1].state.level, this.context.currentTime, 0.012);
    this.onChange();
  }
  getCrossfade(): number { return this.crossfade; }
  gain(index: number, level: number): void {
    this.decks[index].gain(level);
    this.setCrossfade(this.crossfade);
  }
  sync(index: 0 | 1): boolean {
    const mine = this.decks[index].state;
    const other = this.decks[index === 0 ? 1 : 0].state;
    if (!mine.bpm || !other.bpm) return false;
    this.decks[index].rate(rateForSync(mine.bpm, other.bpm, other.rate));
    return true;
  }
  async startRecording(): Promise<void> {
    if (this.startingRecording) return;
    if (this.recorder || typeof MediaRecorder === 'undefined') throw new Error('Audio recording is not available in this browser.');
    this.startingRecording = true;
    try {
      await this.context.resume();
      const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(this.recordingOutput.stream, mimeType ? { mimeType } : undefined);
      this.recordingParts = [];
      recorder.ondataavailable = (event) => { if (event.data.size) this.recordingParts.push(event.data); };
      recorder.start(1000);
      this.recorder = recorder;
      this.recording = true;
    } finally {
      this.startingRecording = false;
    }
    this.onChange();
  }
  async stopRecording(): Promise<Blob> {
    const recorder = this.recorder;
    if (!recorder) throw new Error('There is no recording in progress.');
    return new Promise<Blob>((resolve, reject) => {
      recorder.addEventListener('stop', () => {
        const result = new Blob(this.recordingParts, { type: recorder.mimeType || 'audio/webm' });
        this.recorder = null;
        this.recordingParts = [];
        this.recording = false;
        this.onChange();
        resolve(result);
      }, { once: true });
      recorder.addEventListener('error', () => reject(new Error('DJ mix recording failed.')), { once: true });
      recorder.stop();
    });
  }
  dispose(): void {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    this.decks.forEach(deck => deck.close());
    void this.context.close();
  }
}
