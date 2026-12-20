import { isWebKitGtk } from './webAudioOutput';

/**
 * A media element played from a decoded AudioBuffer, for where a
 * MediaElementAudioSourceNode stops carrying sound.
 *
 * On WebKitGTK (measured on 2.52.6, Ubuntu 24.04, PipeWire) a media element
 * fed into an AudioContext with createMediaElementSource is heard for about
 * three seconds and then turns to silence for good, while the element keeps
 * playing, its clock keeps moving and analysers see nothing wrong. Buffers
 * played with AudioBufferSourceNode, oscillators and the rest of the graph
 * stay audible in the same context. So the DJ decks there decode their files
 * and play them as buffers, through the very same graph.
 *
 * This implements the part of HTMLAudioElement the DJ decks use. The pitch
 * follows the speed, as it does on the decks (`preservesPitch = false`).
 */

type MediaEvent = 'loadedmetadata' | 'canplay' | 'timeupdate' | 'play' | 'pause' | 'ended' | 'error';

/** Where a media element source fed into Web Audio is known to go silent after a few seconds. */
export const mediaElementSourceSilences = (agent?: string): boolean => isWebKitGtk(agent);

export class BufferMediaElement extends EventTarget {
  private readonly context: BaseAudioContext;
  private readonly destination: AudioNode;
  private url = '';
  private buffer: AudioBuffer | null = null;
  private loading: Promise<AudioBuffer | null> | null = null;
  private request: AbortController | null = null;
  private source: AudioBufferSourceNode | null = null;
  /** Media time at `anchorAt` (context time) while playing; the position while paused. */
  private anchorTime = 0;
  private anchorAt = 0;
  private rate = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private playbackGeneration = 0;

  preload: '' | 'none' | 'metadata' | 'auto' = 'metadata';
  crossOrigin: string | null = null;
  preservesPitch = false;
  defaultPlaybackRate = 1;
  paused = true;
  ended = false;
  error: { code: number; message: string } | null = null;
  readyState = 0;

  readonly HAVE_NOTHING = 0;
  readonly HAVE_ENOUGH_DATA = 4;

  constructor(context: BaseAudioContext, destination: AudioNode) {
    super();
    this.context = context;
    this.destination = destination;
  }

  get src(): string { return this.url; }
  set src(value: string) {
    this.reset();
    this.url = value ? new URL(value, typeof location === 'undefined' ? 'http://localhost/' : location.href).href : '';
    if (this.url && this.preload !== 'none') void this.decode();
  }

  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }

  /** Back to the start, paused, as HTMLMediaElement.load() leaves it; audio already decoded or loading is kept. */
  load(): void {
    this.stopPlayback();
    this.paused = true;
    this.ended = false;
    this.anchorTime = 0;
    if (this.url && this.preload !== 'none') void this.decode();
  }

  /** Decodes now, ahead of play(). */
  async prepare(): Promise<void> {
    await this.decode();
  }

  get duration(): number { return this.buffer ? this.buffer.duration : NaN; }

  /** The decoded audio, once loaded: the decks reuse it for scratching. */
  get decoded(): AudioBuffer | null { return this.buffer; }

  get currentTime(): number {
    if (this.paused || !this.source) return this.anchorTime;
    const time = this.anchorTime + (this.context.currentTime - this.anchorAt) * this.rate;
    return this.buffer ? Math.min(this.buffer.duration, time) : time;
  }
  set currentTime(value: number) {
    const limit = this.buffer ? this.buffer.duration : Number.MAX_SAFE_INTEGER;
    const time = Math.max(0, Math.min(limit, Number.isFinite(value) ? value : 0));
    this.ended = false;
    if (this.paused || !this.source) {
      this.anchorTime = time;
      return;
    }
    this.startSource(time);
  }

  get playbackRate(): number { return this.rate; }
  set playbackRate(value: number) {
    const rate = Number.isFinite(value) && value > 0 ? value : 1;
    if (this.source) {
      // re-anchor so the clock stays continuous across the change
      this.anchorTime = this.currentTime;
      this.anchorAt = this.context.currentTime;
      this.source.playbackRate.setValueAtTime(rate, this.context.currentTime);
    }
    this.rate = rate;
  }

  async play(): Promise<void> {
    if (this.source) return;
    if (!this.url) throw new Error('Unable to play this audio file.');
    this.paused = false;
    const playback = this.playbackGeneration;
    const buffer = this.buffer ?? await this.decode();
    if (playback !== this.playbackGeneration) return;
    if (!buffer) throw new Error(this.error?.message ?? 'Unable to play this audio file.');
    if (this.ended || this.anchorTime >= buffer.duration) this.anchorTime = 0;
    this.ended = false;
    this.startSource(this.anchorTime);
    this.emit('play');
  }

  pause(): void {
    if (this.paused) return;
    this.anchorTime = this.currentTime;
    this.paused = true;
    this.stopPlayback();
    this.emit('pause');
  }

  private startSource(time: number): void {
    const buffer = this.buffer;
    if (!buffer) return;
    this.stopPlayback();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.rate;
    source.connect(this.destination);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      source.disconnect();
      this.anchorTime = buffer.duration;
      this.paused = true;
      this.ended = true;
      this.stopTimer();
      this.emit('timeupdate');
      this.emit('ended');
    };
    this.anchorTime = Math.min(time, buffer.duration);
    this.anchorAt = this.context.currentTime;
    source.start(0, this.anchorTime);
    this.source = source;
    this.timer = setInterval(() => this.emit('timeupdate'), 250);
  }

  private stopPlayback(): void {
    // A pause or load cancels pending play calls without discarding a shared decode.
    this.playbackGeneration++;
    const source = this.source;
    this.source = null;
    this.stopTimer();
    if (!source) return;
    source.onended = null;
    source.stop();
    source.disconnect();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private decode(): Promise<AudioBuffer | null> {
    if (this.buffer) return Promise.resolve(this.buffer);
    if (this.loading) return this.loading;
    const url = this.url;
    if (!url) return Promise.resolve(null);
    const request = new AbortController();
    this.request = request;
    this.loading = (async () => {
      const response = await fetch(url, { signal: request.signal, credentials: this.crossOrigin === 'use-credentials' ? 'include' : 'same-origin' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.arrayBuffer();
      if (request.signal.aborted) return null;
      return this.context.decodeAudioData(data);
    })().then(decoded => {
      if (this.request !== request || !decoded) return null;
      this.request = null;
      this.loading = null;
      this.buffer = decoded;
      this.error = null;
      this.readyState = this.HAVE_ENOUGH_DATA;
      this.emit('loadedmetadata');
      this.emit('canplay');
      return decoded;
    }, problem => {
      if (this.request !== request) return null;
      // An error listener may start a new request synchronously.
      this.request = null;
      this.loading = null;
      this.paused = true;
      this.error = { code: 4, message: problem instanceof Error ? problem.message : String(problem) };
      this.emit('error');
      return null;
    });
    return this.loading;
  }

  private reset(): void {
    this.request?.abort();
    this.request = null;
    this.loading = null;
    this.stopPlayback();
    this.buffer = null;
    this.readyState = 0;
    this.anchorTime = 0;
    this.paused = true;
    this.ended = false;
    this.error = null;
  }

  private emit(type: MediaEvent): void {
    this.dispatchEvent(new Event(type));
  }
}
