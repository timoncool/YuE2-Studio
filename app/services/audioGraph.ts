import { bandFilters, EQ_BANDS, EQ_RANGE_DB, responseDb } from './equalizerCurve';
import { describeContext, reportPlayerAudio } from './playerAudioLog';
import { mirrorPlayer, type PlayerMirror } from './playerMirror';
import { webAudioOutputHeard } from './webAudioOutput';

export { EQ_BANDS, EQ_RANGE_DB };

/**
 * What the studio's player sounds through: its audio element feeds one Web
 * Audio graph - preamp, ten peaking filters on Winamp's bands, mono and
 * balance - and on to the speakers; the visualisers read where it ends. The
 * filters are the browser's own BiquadFilterNode; nothing here decodes or
 * resamples.
 *
 * An element can be fed into only one graph, once, and after that it is heard
 * only through the graph: it is fed in when the graph's audio context runs,
 * and until then it plays straight to the speakers. Playback never waits.
 *
 * Where Web Audio output is not heard (WebKitGTK on some Linux systems, see
 * webAudioOutput.ts) the player is never fed in: it keeps playing straight to
 * the speakers, the graph is built on a silent copy that follows it, and its
 * output goes to a muted sink. The visualisers read it as always; the
 * equalizer, balance and mono, which would only change the copy, stay flat.
 */

export interface EqualizerState {
  enabled: boolean;
  preamp: number;
  gains: number[];
  /** The preset the curve came from, until a band is moved. */
  preset: string | null;
  /** -1 is all left, 1 all right. Balance and mono apply with the equalizer off too. */
  balance: number;
  mono: boolean;
}

export interface AudioGraph {
  context: AudioContext;
  preamp: GainNode;
  filters: BiquadFilterNode[];
  /** Two channels, or one for mono. */
  mix: GainNode;
  left: GainNode;
  right: GainNode;
  /** Where the sound leaves the equalizer; visualisers and the tap read it. */
  output: GainNode;
}

const STORE = 'studio:equalizer';
const DEFAULT: EqualizerState = { enabled: false, preamp: 0, gains: EQ_BANDS.map(() => 0), preset: null, balance: 0, mono: false };

function load(): EqualizerState {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<EqualizerState> | null;
    if (!saved) return DEFAULT;
    const gains = Array.isArray(saved.gains) && saved.gains.length === EQ_BANDS.length ? saved.gains.map(Number) : DEFAULT.gains;
    return {
      enabled: Boolean(saved.enabled),
      preamp: Number(saved.preamp) || 0,
      gains,
      preset: saved.preset ?? null,
      balance: Math.max(-1, Math.min(1, Number(saved.balance) || 0)),
      mono: Boolean(saved.mono),
    };
  } catch {
    return DEFAULT;
  }
}

let state: EqualizerState = load();
let graph: AudioGraph | null = null;
const listeners = new Set<(state: EqualizerState) => void>();
const graphListeners = new Set<(graph: AudioGraph) => void>();

const decibels = (value: number) => Math.max(-EQ_RANGE_DB, Math.min(EQ_RANGE_DB, value));

/** Whether the equalizer, balance and mono reach the speakers in this window. */
export function equalizerHeard(): boolean {
  return webAudioOutputHeard();
}

/** What the graph plays: the saved settings where they are heard, flat where the graph only feeds the visualisers. */
function effective(): EqualizerState {
  return equalizerHeard() ? state : { ...state, enabled: false, balance: 0, mono: false };
}

function apply(target = graph): void {
  if (!target) return;
  const now = target.context.currentTime;
  const eq = effective();
  target.preamp.gain.setTargetAtTime(eq.enabled ? Math.pow(10, decibels(eq.preamp) / 20) : 1, now, 0.015);
  const bands = bandFilters(eq.enabled ? eq.gains.map(decibels) : EQ_BANDS.map(() => 0), target.context.sampleRate);
  target.filters.forEach((filter, index) => filter.gain.setTargetAtTime(bands[index].gain, now, 0.015));
  // the quieter side is turned down, the other stays
  target.left.gain.setTargetAtTime(Math.min(1, 1 - eq.balance), now, 0.015);
  target.right.gain.setTargetAtTime(Math.min(1, 1 + eq.balance), now, 0.015);
  target.mix.channelCount = eq.mono ? 1 : 2;
}

/**
 * Feeds `audio` through a graph on `context`, which runs. With `toSpeakers`
 * the element is from now on heard only through it; without, the graph ends
 * in a muted sink - it is processed, so analysers read it, and nothing of it
 * is heard.
 */
function feed(context: AudioContext, audio: HTMLMediaElement, toSpeakers = true): void {
  const preamp = context.createGain();
  const filters = bandFilters(EQ_BANDS.map(() => 0), context.sampleRate).map((band) => {
    const filter = context.createBiquadFilter();
    filter.type = 'peaking';
    filter.frequency.value = band.frequency;
    filter.Q.value = band.q;
    return filter;
  });
  // mono is a one-channel mix, (L + R) / 2, spread back over both sides
  const mix = context.createGain();
  mix.channelCountMode = 'explicit';
  mix.channelInterpretation = 'speakers';
  const spread = context.createGain();
  spread.channelCount = 2;
  spread.channelCountMode = 'explicit';
  spread.channelInterpretation = 'speakers';
  const split = context.createChannelSplitter(2);
  const merge = context.createChannelMerger(2);
  const left = context.createGain();
  const right = context.createGain();
  const output = context.createGain();
  filters.reduce<AudioNode>((previous, filter) => {
    previous.connect(filter);
    return filter;
  }, preamp).connect(mix);
  mix.connect(spread).connect(split);
  split.connect(left, 0).connect(merge, 0, 0);
  split.connect(right, 1).connect(merge, 0, 1);
  merge.connect(output);
  if (toSpeakers) output.connect(context.destination);
  else {
    // a node nothing pulls on is never processed: the graph is pulled through a muted sink
    const sink = context.createGain();
    sink.gain.value = 0;
    output.connect(sink).connect(context.destination);
  }
  const readyGraph = { context, preamp, filters, mix, left, right, output };
  apply(readyGraph);
  // Creating the media source permanently removes the element's direct speaker output.
  context.createMediaElementSource(audio).connect(preamp);
  graph = readyGraph;
  reportPlayerAudio(toSpeakers ? 'graph-fed' : 'graph-fed-mirror', describeContext(context, audio));
  // the watch tells a silent graph; a muted one is silent on purpose past its output, which it does not read
  watchPlayerOutput(readyGraph, audio);
  graphListeners.forEach((listener) => listener(readyGraph));
}

/**
 * After the element is fed in, the graph is the only way to the speakers. This
 * writes down, once per kind, what a silent player would show: the context
 * not running, its clock standing, or the graph itself carrying silence while
 * the element plays.
 */
function watchPlayerOutput(ready: AudioGraph, audio: HTMLMediaElement): void {
  const { context } = ready;
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  ready.output.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const told = new Set<string>();
  const tell = (kind: string) => {
    if (told.has(kind)) return;
    told.add(kind);
    reportPlayerAudio(kind, describeContext(context, audio));
  };
  context.addEventListener('statechange', () => reportPlayerAudio('context-state', describeContext(context, audio)));
  audio.addEventListener('volumechange', () => {
    if (audio.muted || audio.volume === 0) reportPlayerAudio('element-silenced', describeContext(context, audio));
  });
  let clock = context.currentTime;
  let element = audio.currentTime;
  let silentTicks = 0;
  window.setInterval(() => {
    const playing = !audio.paused && audio.currentTime !== element;
    element = audio.currentTime;
    const advancing = context.currentTime !== clock;
    clock = context.currentTime;
    analyser.getFloatTimeDomainData(samples);
    const loud = samples.some((sample) => Math.abs(sample) > 1e-5);
    silentTicks = playing && !loud ? silentTicks + 1 : 0;
    if (!playing) return;
    if (context.state !== 'running') tell(`context-${context.state}-while-playing`);
    else if (!advancing) tell('context-clock-stalled');
    else if (silentTicks >= 6) tell('graph-silent-while-playing');
  }, 500);
}

/** The context made for the graph, until it runs and the player is fed into it. */
let pending: { context: AudioContext; stopWatching: () => void } | null = null;

/**
 * Makes the graph for the player's element, once. The element is fed into it
 * only when its audio context runs - one made before the user's click waits
 * for one - and until then it plays straight to the speakers, without the
 * equalizer.
 */
function startAudioGraph(audio: HTMLMediaElement): void {
  player = audio;
  if (graph) {
    wake(graph.context);
    return;
  }
  if (pending) {
    const { context } = pending;
    feedWhenRunning(context);
    if (pending) wake(context);
    return;
  }
  // a playback hint asks for a roomier buffer: the filters cost a little time a live hint does not allow for
  const context = new AudioContext({ latencyHint: 'playback' });
  pending = { context, stopWatching: keepContextRunning(context) };
  context.addEventListener('statechange', () => feedWhenRunning(context));
  feedWhenRunning(context);
  wake(context);
}

function feedWhenRunning(context: AudioContext): void {
  if (context.state !== 'running' || pending?.context !== context || !player) return;
  const { stopWatching } = pending;
  try {
    if (equalizerHeard()) feed(context, player);
    else {
      // Synchronization can start playback immediately, so attach the muted path first.
      const copy = new Audio();
      feed(context, copy, false);
      mirror = mirrorPlayer(player, copy);
    }
    pending = null;
  } catch (error) {
    // the element can be fed into one graph only: waiting for another attempt would never succeed
    pending = null;
    console.error('[ERROR] the player could not be fed to the equalizer:', error);
    if (!graph) {
      stopWatching();
      const reportCloseError = (problem: unknown) => console.error('[ERROR] the unused audio context could not close:', problem);
      try {
        void context.close?.().catch(reportCloseError);
      } catch (problem) {
        reportCloseError(problem);
      }
    }
  }
}

/**
 * Asks a context to run: the browser lets it after the user's click. WebKitGTK
 * calls the state "interrupted" where other browsers say "suspended", and a
 * context that stays interrupted silences everything the player sends to it.
 */
function wake(context: AudioContext): void {
  if (context.state === 'running' || context.state === 'closed') return;
  // a context that is not running yet may refuse until the next gesture: the watch asks again
  context.resume().catch((problem: unknown) => {
    console.error('[ERROR] the audio context did not resume:', problem);
    if (graph?.context === context) reportPlayerAudio('resume-refused', { state: context.state, problem: String(problem) });
  });
}

const kept = new WeakSet<AudioContext>();

/**
 * Keeps a context running for as long as it is open: WebKitGTK interrupts the
 * sound when another context or audio session takes over, and only a `resume`
 * brings it back. The player must never stay silent because nobody asked.
 */
export function keepContextRunning(context: AudioContext): () => void {
  if (kept.has(context)) return () => {};
  kept.add(context);
  const resume = () => wake(context);
  const options: AddEventListenerOptions = { capture: true, passive: true };
  context.addEventListener('statechange', resume);
  document.addEventListener('pointerdown', resume, options);
  document.addEventListener('touchend', resume, options);
  document.addEventListener('click', resume, options);
  document.addEventListener('keydown', resume, options);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);
  // an interruption can come from outside the page: nothing announces it, so it is asked about
  const timer = window.setInterval(resume, 1500);
  resume();
  return () => {
    context.removeEventListener('statechange', resume);
    document.removeEventListener('pointerdown', resume, options);
    document.removeEventListener('touchend', resume, options);
    document.removeEventListener('click', resume, options);
    document.removeEventListener('keydown', resume, options);
    document.removeEventListener('visibilitychange', resume);
    window.removeEventListener('focus', resume);
    window.clearInterval(timer);
    kept.delete(context);
  };
}

let player: HTMLMediaElement | null = null;
let mirror: PlayerMirror | null = null;

function onPlayerPlay(): void {
  if (player && (needsGraph() || pending)) startAudioGraph(player);
  else if (graph) wake(graph.context);
}

/**
 * The studio's player element. Playback never waits for the graph: each play
 * starts it when the sound needs it and wakes it when it is there.
 */
export function registerPlayer(audio: HTMLMediaElement): void {
  if (player === audio) return;
  player?.removeEventListener('play', onPlayerPlay);
  player = audio;
  audio.addEventListener('play', onPlayerPlay);
  if (mirror) {
    const copy = mirror.element;
    mirror.dispose();
    mirror = mirrorPlayer(audio, copy);
  }
}

/**
 * The equalizer, balance or mono change the sound; plain playback does not
 * need the graph, and where they are not heard they never ask for it - only
 * a visualiser does.
 */
function needsGraph(): boolean {
  return equalizerHeard() && (state.enabled || state.balance !== 0 || state.mono);
}

/** Starts the graph if the player is there; `onAudioGraph` hands it over once it runs. */
export function ensureAudioGraph(): void {
  if (player) startAudioGraph(player);
}

export function audioGraph(): AudioGraph | null {
  return graph;
}

/** Called with the graph as soon as there is one. */
export function onAudioGraph(listener: (graph: AudioGraph) => void): () => void {
  graphListeners.add(listener);
  if (graph) listener(graph);
  return () => graphListeners.delete(listener);
}

export function equalizer(): EqualizerState {
  return state;
}

export function setEqualizer(change: Partial<EqualizerState>): void {
  state = { ...state, ...change };
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {
    // the equalizer still works for this session
  }
  if (needsGraph()) ensureAudioGraph();
  apply();
  listeners.forEach((listener) => listener(state));
}

export function onEqualizer(listener: (state: EqualizerState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The response the filters and the preamp play, in decibels, at the given frequencies: what the curve shows. */
export function equalizerResponse(frequencies: ArrayLike<number>, eq: EqualizerState): number[] {
  if (!eq.enabled || !equalizerHeard()) return Array.from(frequencies, () => 0);
  return responseDb(frequencies, eq.gains.map(decibels), decibels(eq.preamp), graph?.context.sampleRate ?? 48000);
}
