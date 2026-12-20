import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { SecondaryButton } from './kit/Buttons';
import { stemMaster } from '../i18n/stemMaster';
import { Notice } from './kit/Notice';
import { Download, Pause, Play, Repeat, SlidersHorizontal } from 'lucide-react';
import { AudioWaveform } from './AudioWaveform';
import { useI18n } from '../context/I18nContext';
import type { Language } from '../i18n/translations';
import { keepContextRunning } from '../services/audioGraph';
import type { DjSeparationStatus } from '../services/djSeparation';
import { readJson } from '../services/studioQueries';
import { clampLoop, clampPan, drifted, freshChannel, heardGain, loopJump, panLabel, volumeDb, type LoopRegion, type StemChannel } from '../services/stemMix';

const clock = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
};

interface Props {
  stems: string[];
  /** Where a stem's audio is served. */
  urlFor: (stem: string) => string;
  /** The mix the stems came from, drawn as the transport's waveform. */
  mixUrl: string;
  label: (stem: string) => string;
  onDownload: (stem: string) => void;
  onSaveMix?: (mix: { levels: Record<string, number>; pans: Record<string, number> }) => Promise<void>;
  mixDisabled?: boolean;
  /** Opens the stem in the audio editor. */
  onEdit?: (stem: string) => void;
}

interface Graph {
  context: AudioContext;
  nodes: Map<string, {
    gain: GainNode;
    pan: StereoPannerNode;
    decoded?: { buffer: AudioBuffer; metadata: ReturnType<typeof wavMetadata>; etag: string | null };
  }>;
  /** Ends the watch that keeps the context running. */
  release: () => void;
}

interface Playback {
  sources: Set<AudioBufferSourceNode>;
  startedAt: number;
  offset: number;
  loop: LoopRegion | null;
  nextAt: number;
}

interface StreamStem {
  audio: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  duration: number;
  lastSeekAt: number;
  playAttempt?: Promise<void>;
}

interface Startup {
  controller: AbortController;
  streamWait?: AbortController;
}

const disposeStream = ({ audio, source }: StreamStem) => {
  audio.onended = null;
  audio.onerror = null;
  audio.pause();
  source.disconnect();
  audio.removeAttribute('src');
  audio.load();
};

const longestStream = (streams: Iterable<StreamStem>) => {
  let longest: StreamStem | null = null;
  for (const stream of streams) {
    if (!longest || stream.duration > longest.duration) longest = stream;
  }
  return longest;
};

const streamError = (audio: HTMLAudioElement) =>
  new Error(audio.error?.message || `Media playback error (${audio.error?.code})`);

const alignStream = async (audio: HTMLAudioElement, time: number, signal: AbortSignal) => {
  if (signal.aborted) return;
  if (audio.error) throw streamError(audio);
  if (audio.currentTime !== time) audio.currentTime = time;
  const ready = () => !audio.seeking && audio.readyState >= audio.HAVE_FUTURE_DATA;
  if (ready()) return;
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (!signal.aborted && !audio.error && !ready()) return;
      audio.removeEventListener('seeked', finish);
      audio.removeEventListener('canplay', finish);
      audio.removeEventListener('error', finish);
      signal.removeEventListener('abort', finish);
      if (!signal.aborted && audio.error) reject(streamError(audio));
      else resolve();
    };
    audio.addEventListener('seeked', finish);
    audio.addEventListener('canplay', finish);
    audio.addEventListener('error', finish);
    signal.addEventListener('abort', finish);
  });
};

const strongEtag = (response: Response) => {
  const etag = response.headers.get('ETag');
  return etag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag) ? etag : null;
};

const discardDecoded = (built: Graph) => {
  built.nodes.forEach(node => { delete node.decoded; });
};

const playbackPosition = (context: AudioContext, playback: Playback) => {
  const time = playback.offset + Math.max(0, context.currentTime - playback.startedAt);
  const loop = playback.loop;
  return loop && time >= loop.end ? loop.start + (time - loop.end) % (loop.end - loop.start) : time;
};

const MAX_DECODED_BYTES = 1_500_000_000;
const LOOP_LOOKAHEAD = 0.5;
const STREAM_SEEK_INTERVAL_MS = 250;
let streamSession = 0;
const readSeparationStatus = () => readJson<Pick<DjSeparationStatus, 'run'>>('/v1/separation/status');
const writtenRevision = (run: DjSeparationStatus['run'], song: string) =>
  run?.done && run.stems.length > 0 && encodeURIComponent(run.song_id) === song ? run.started_ms : null;
const LONG_TRACK_NOTICE: Record<Language | 'sl', string> = {
  de: 'Der Track ist zu lang für eine exakte Mischung – die Stems werden getrennt abgespielt.',
  sl: 'Posnetek je predolg za natančno mešanje – steze se predvajajo ločeno.',
  ru: 'Трек слишком длинный для точного сведения — дорожки играют по отдельности.',
  en: 'The track is too long for exact mixing - stems play separately.',
  zh: '曲目太长，无法精确混音，各分轨将单独播放。',
  ja: '曲が長すぎて正確にミックスできないため、各ステムを個別に再生します。',
  ko: '곡이 너무 길어 정확하게 믹싱할 수 없어 각 스템을 개별 재생합니다.',
  pt: 'A faixa é longa demais para uma mistura precisa; as pistas são reproduzidas separadamente.',
  hu: 'A felvétel túl hosszú a pontos keveréshez; a külön sávok önállóan szólnak.',
};

const wavMetadata = (data: ArrayBuffer) => {
  const header = new DataView(data);
  const decoder = new TextDecoder();
  const tagAt = (offset: number) => decoder.decode(new Uint8Array(data, offset, 4));
  if (header.byteLength < 12 || tagAt(0) !== 'RIFF' || tagAt(8) !== 'WAVE') {
    throw new Error('Invalid WAV header');
  }

  let channels = 0;
  let sampleRate = 0;
  let frameBytes = 0;
  for (let offset = 12; offset + 8 <= header.byteLength;) {
    const tag = tagAt(offset);
    const size = header.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (tag === 'fmt ' && size >= 16 && payload + 16 <= header.byteLength) {
      channels = header.getUint16(payload + 2, true);
      sampleRate = header.getUint32(payload + 4, true);
      frameBytes = header.getUint16(payload + 12, true);
    }
    if (tag === 'data' && channels && sampleRate && frameBytes) {
      const frames = Math.floor(size / frameBytes);
      return { duration: frames / sampleRate, frames, channels, sampleRate };
    }
    offset = payload + size + size % 2;
  }
  throw new Error('WAV header has no usable format and data chunks');
};

const CONTROL_FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pink-700 dark:focus-visible:outline-pink-300';
const SLIDER = `h-7 min-w-0 flex-1 accent-pink-600 dark:accent-pink-400 ${CONTROL_FOCUS}`;
const SMALL_BUTTON = `grid size-7 place-items-center rounded text-xs font-bold transition ${CONTROL_FOCUS}`;
const ACTION_BUTTON = `${SMALL_BUTTON} hover:text-pink-700 dark:hover:text-pink-300`;

function SaveMix({ stems, channels, onSaveMix, mixDisabled }: {
  stems: string[];
  channels: Record<string, StemChannel>;
  onSaveMix: NonNullable<Props['onSaveMix']>;
  mixDisabled?: boolean;
}) {
  const { language } = useI18n();
  const words = stemMaster[language];
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [savedMix, setSavedMix] = useState<Parameters<typeof onSaveMix>[0] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mix = useMemo(() => {
    const active = stems.map(stem => channels[stem] ?? freshChannel());
    return {
      levels: Object.fromEntries(stems.map((stem, index) => [stem, heardGain(active[index], active)])),
      pans: Object.fromEntries(stems.map((stem, index) => [stem, clampPan(active[index].pan)])),
    };
  }, [channels, stems]);
  const saved = savedMix !== null && stems.every(stem =>
    savedMix.levels[stem] === mix.levels[stem] && savedMix.pans[stem] === mix.pans[stem]);
  const audible = Object.values(mix.levels).some(level => level > 0);
  const disabled = mixDisabled || !audible || saving;

  const save = async () => {
    if (disabled || busy.current) return;
    busy.current = true;
    setSaving(true);
    setSavedMix(null);
    setError(null);
    try {
      await onSaveMix(mix);
      setSavedMix(mix);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
      busy.current = false;
    }
  };

  return (
    <div className="min-w-0 space-y-1 break-words text-xs text-zinc-600 dark:text-zinc-300">
      <SecondaryButton className="max-w-full whitespace-normal" disabled={disabled} onClick={() => void save()}>
        {saving ? words.saving : words.save}
      </SecondaryButton>
      <p>{words.description}</p>
      {!audible && <p>{stems.length ? words.silent : words.empty}</p>}
      {saved && <p role="status">{words.saved}</p>}
      {error !== null && <ErrorNote compact text={words.failed} detail={error} onClose={() => setError(null)} />}
    </div>
  );
}

export const StemMixer: React.FC<Props> = ({ stems, urlFor, mixUrl, label, onDownload, onEdit, onSaveMix, mixDisabled }) => {
  const { language, t } = useI18n();
  const graph = useRef<Graph | null>(null);
  const playback = useRef<Playback | null>(null);
  const streams = useRef(new Map<string, StreamStem>());
  const streamLeader = useRef<StreamStem | null>(null);
  const separationRevision = useRef<number | null>(null);
  const loading = useRef<Startup | null>(null);
  const pausedAt = useRef(0);
  const pendingSeek = useRef<number | null>(null);
  const { stemUrls, sourceKey } = useMemo(() => {
    const stemUrls = stems.map(stem => [stem, urlFor(stem)] as const);
    return { stemUrls, sourceKey: JSON.stringify([mixUrl, stemUrls]) };
  }, [mixUrl, stems, urlFor]);
  const studioSong = /\/v1\/library\/media\/([^/?#]+)$/.exec(mixUrl)?.[1];
  const [channels, setChannels] = useState<Record<string, StemChannel>>(() => Object.fromEntries(stems.map(stem => [stem, freshChannel()])));
  const [transport, setTransport] = useState<'paused' | 'starting' | 'playing'>('paused');
  const [playError, setPlayError] = useState<Failure | null>(null);
  const [stemErrors, setStemErrors] = useState<{ stem: string; failure: Failure }[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [waveformSource, setWaveformSource] = useState<string | null>(null);
  const [queuedFraction, setQueuedFraction] = useState<number | null>(null);
  const playing = transport === 'playing';
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(0);
  const [loop, setLoop] = useState<LoopRegion>({ on: false, start: 0, end: 0 });
  const loopRef = useRef(loop);
  loopRef.current = loop;

  // a stem appearing or going (separated again with other choices) gets a fresh channel
  useEffect(() => {
    setChannels(current => Object.fromEntries(stems.map(stem => [stem, current[stem] ?? freshChannel()])));
  }, [stems]);

  // the audio graph is built on the first play: browsers keep a context made earlier suspended
  const ensureGraph = () => {
    if (graph.current) return graph.current;
    const context = new AudioContext();
    const built: Graph = { context, nodes: new Map(), release: keepContextRunning(context) };
    graph.current = built;
    const all = stems.map(stem => channels[stem] ?? freshChannel());
    for (const stem of stems) {
      const channel = channels[stem] ?? freshChannel();
      const gain = context.createGain();
      const pan = context.createStereoPanner();
      gain.gain.value = heardGain(channel, all);
      pan.pan.value = clampPan(channel.pan);
      gain.connect(pan).connect(context.destination);
      built.nodes.set(stem, { gain, pan });
    }
    return built;
  };

  // the graph follows the channel settings
  useEffect(() => {
    const built = graph.current;
    if (!built) return;
    const all = stems.map(stem => channels[stem] ?? freshChannel());
    for (const stem of stems) {
      const node = built.nodes.get(stem);
      const channel = channels[stem] ?? freshChannel();
      if (!node) continue;
      node.gain.gain.setTargetAtTime(heardGain(channel, all), built.context.currentTime, 0.01);
      node.pan.pan.setTargetAtTime(clampPan(channel.pan), built.context.currentTime, 0.01);
    }
  }, [channels, stems]);

  const stopSources = useCallback(() => {
    const current = playback.current;
    playback.current = null;
    if (!current) return;
    for (const source of current.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
  }, []);

  const stopPlayback = useCallback(() => {
    stopSources();
    streamLeader.current = null;
    streams.current.forEach(disposeStream);
    streams.current.clear();
  }, [stopSources]);

  const pauseAt = useCallback((time: number) => {
    stopPlayback();
    pausedAt.current = time;
    setPosition(time);
    setTransport('paused');
  }, [stopPlayback]);

  const resetPosition = useCallback(() => {
    pausedAt.current = 0;
    pendingSeek.current = null;
    setQueuedFraction(null);
    setPosition(0);
    setLength(0);
    setStreaming(false);
    setWaveformSource(null);
  }, []);

  // Studio supplies a fresh stem list after each status poll, even when the names are unchanged.
  useEffect(() => {
    const built = graph.current;
    if (!built || length <= 0 || !studioSong) return;
    let active = true;
    void readSeparationStatus().then(({ run }) => {
      if (!active || loading.current || graph.current !== built) return;
      const revision = writtenRevision(run, studioSong);
      if (revision === null || separationRevision.current === revision) return;
      separationRevision.current = revision;
      discardDecoded(built);
      pauseAt(0);
      resetPosition();
    }).catch(error => {
      if (active) setPlayError(failureOf('playAudio', error));
    });
    return () => { active = false; };
  }, [length, pauseAt, playing, resetPosition, stems, studioSong]);

  const scheduleSegment = useCallback((built: Graph, current: Playback, when: number, offset: number, duration: number, nativeLoop = false) => {
    const { context, nodes } = built;
    const loop = current.loop;
    for (const { decoded, gain } of nodes.values()) {
      const buffer = decoded?.buffer;
      if (!buffer || offset >= buffer.duration) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      current.sources.add(source);
      source.onended = () => {
        current.sources.delete(source);
        source.disconnect();
        if (!loop && buffer.duration === duration && playback.current === current) pauseAt(duration);
      };
      if (loop && nativeLoop) {
        source.loop = true;
        source.loopStart = loop.start;
        source.loopEnd = loop.end;
      }
      source.start(when, offset);
      if (loop && !nativeLoop && buffer.duration >= loop.end) source.stop(when + (loop.end - offset));
    }
  }, [pauseAt]);

  const startPlayback = useCallback((built: Graph, time: number, duration: number) => {
    stopSources();
    const region = clampLoop(loopRef.current, duration);
    const activeLoop = region?.on ? region : null;
    const offset = loopJump(time, activeLoop) ?? time;
    const startedAt = built.context.currentTime + 0.05;
    const nativeLoop = activeLoop !== null && [...built.nodes.values()].every(({ decoded }) => !decoded || decoded.buffer.duration >= activeLoop.end);
    const nextAt = activeLoop && !nativeLoop ? startedAt + (activeLoop.end - offset) : Infinity;
    const current: Playback = { sources: new Set(), startedAt, offset, loop: activeLoop, nextAt };
    playback.current = current;
    scheduleSegment(built, current, startedAt, offset, duration, nativeLoop);
    setPosition(offset);
    setTransport('playing');
  }, [scheduleSegment, stopSources]);

  const failStream = useCallback((stem: string, stream: StreamStem, error: unknown) => {
    if (streams.current.get(stem) !== stream) return;
    streams.current.delete(stem);
    const time = Math.min(stream.duration, stream.audio.currentTime);
    disposeStream(stream);
    setStemErrors(current => [...current.filter(item => item.stem !== stem), { stem, failure: failureOf('playAudio', error) }]);
    if (streamLeader.current !== stream) return;
    const leader = longestStream(streams.current.values());
    streamLeader.current = leader;
    if (!leader) {
      pauseAt(time);
      return;
    }
    setLength(leader.duration);
    if (leader.audio.paused && time >= leader.duration) pauseAt(leader.duration);
  }, [pauseAt]);

  const playStream = useCallback((stem: string, stream: StreamStem) => {
    if (stream.playAttempt) return;
    const attempt = stream.audio.play();
    stream.playAttempt = attempt;
    void attempt.then(() => {
      if (stream.playAttempt === attempt) delete stream.playAttempt;
    }, error => {
      if (stream.playAttempt !== attempt) return;
      delete stream.playAttempt;
      failStream(stem, stream, error);
    });
  }, [failStream]);

  const updateStreams = useCallback((time: number, jump: boolean) => {
    const now = performance.now();
    for (const [stem, stream] of streams.current) {
      const { audio, duration, lastSeekAt } = stream;
      if (time >= duration) {
        if (jump) {
          delete stream.playAttempt;
          audio.pause();
        }
        continue;
      }
      if (!jump && (audio.seeking || now - lastSeekAt < STREAM_SEEK_INTERVAL_MS || !drifted(audio.currentTime, time))) continue;
      audio.currentTime = time;
      stream.lastSeekAt = now;
      if (jump && audio.paused) playStream(stem, stream);
    }
    setPosition(time);
  }, [playStream]);

  const followStreams = useCallback(() => {
    const leader = streamLeader.current;
    if (!leader || leader.audio.seeking) return;
    const { duration } = leader;
    const time = Math.min(duration, leader.audio.currentTime);
    const jump = loopJump(time, clampLoop(loopRef.current, duration));
    if (jump !== null) updateStreams(jump, true);
    else if (time >= duration || leader.audio.ended) pauseAt(duration);
    else updateStreams(time, false);
  }, [pauseAt, updateStreams]);

  useEffect(() => {
    const built = graph.current;
    const current = playback.current;
    if (!built || !current) return;
    const region = clampLoop(loop, length);
    const active = region?.on ? region : null;
    if (current.loop?.start === active?.start && current.loop?.end === active?.end) return;
    const time = playbackPosition(built.context, current);
    if (time < length) startPlayback(built, time, length);
    else pauseAt(length);
  }, [length, loop, pauseAt, startPlayback]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const built = graph.current;
      const current = playback.current;
      if (built && current) setPosition(Math.min(length, playbackPosition(built.context, current)));
      else followStreams();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const schedule = () => {
      const built = graph.current;
      const current = playback.current;
      const loop = current?.loop;
      if (!built || !current || !loop || !Number.isFinite(current.nextAt)) return;
      const now = built.context.currentTime;
      const period = loop.end - loop.start;
      if (current.nextAt + period <= now) current.nextAt += Math.floor((now - current.nextAt) / period) * period;
      while (current.nextAt <= now + LOOP_LOOKAHEAD) {
        const when = Math.max(now, current.nextAt);
        scheduleSegment(built, current, when, loop.start + (when - current.nextAt), length);
        current.nextAt += period;
      }
    };
    const needsScheduling = playback.current && Number.isFinite(playback.current.nextAt);
    if (needsScheduling) schedule();
    const timer = needsScheduling ? window.setInterval(schedule, 25) : null;
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [followStreams, length, loop, playing, scheduleSegment]);

  const cancelLoading = useCallback(() => {
    const startup = loading.current;
    if (!startup) return;
    startup.controller.abort();
    startup.streamWait?.abort();
    loading.current = null;
  }, []);

  useEffect(() => {
    resetPosition();
    separationRevision.current = null;
    setTransport('paused');
    setPlayError(null);
    setStemErrors([]);
    return () => {
      cancelLoading();
      stopPlayback();
      const built = graph.current;
      graph.current = null;
      if (!built) return;
      built.nodes.clear();
      built.release();
      void built.context.close();
    };
  }, [cancelLoading, resetPosition, sourceKey, stopPlayback]);

  const toggle = async () => {
    if (loading.current) {
      cancelLoading();
      pauseAt(pausedAt.current);
      return;
    }
    if (playing) {
      const built = graph.current;
      const current = playback.current;
      const leader = streamLeader.current;
      if (built && current) pauseAt(Math.min(length, playbackPosition(built.context, current)));
      else if (leader) pauseAt(Math.min(length, leader.audio.currentTime));
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const startup: Startup = { controller };
    loading.current = startup;
    setPlayError(null);
    setStemErrors([]);
    setTransport('starting');
    const failures: typeof stemErrors = [];
    const recordFailure = (stem: string, error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      failures.push({ stem, failure: failureOf('playAudio', `${label(stem)}: ${reason}`) });
    };
    try {
      const built = ensureGraph();
      await built.context.resume();
      if (signal.aborted) return;
      if (studioSong) {
        const { run } = await readSeparationStatus();
        if (signal.aborted) return;
        const revision = writtenRevision(run, studioSong);
        if (revision !== null && revision !== separationRevision.current) {
          separationRevision.current = revision;
          discardDecoded(built);
          if (length > 0) resetPosition();
        }
      }
      const startOffset = (duration: number) => {
        const time = pendingSeek.current !== null ? pendingSeek.current * duration : pausedAt.current;
        const offset = time < duration ? time : 0;
        return loopJump(offset, clampLoop(loopRef.current, duration)) ?? offset;
      };
      const metadata = await Promise.all(stemUrls.map(async ([stem, url]) => {
        const node = built.nodes.get(stem);
        if (!node) throw new Error(`Missing audio channel for ${stem}`);
        try {
          const response = await fetch(url, { signal, cache: 'no-store', headers: { Range: 'bytes=0-65535' } });
          if (response.status !== 206) {
            await response.body?.cancel();
            throw new Error(`WAV header range returned HTTP ${response.status}`);
          }
          const metadata = wavMetadata(await response.arrayBuffer());
          if (signal.aborted) return null;
          const etag = strongEtag(response);
          const decoded = node.decoded;
          if (decoded && (!etag || decoded.etag !== etag ||
            decoded.metadata.frames !== metadata.frames || decoded.metadata.channels !== metadata.channels ||
            decoded.metadata.sampleRate !== metadata.sampleRate)) {
            delete node.decoded;
          }
          return { stem, url, ...metadata };
        } catch (error) {
          if (!signal.aborted) {
            delete node.decoded;
            recordFailure(stem, error);
          }
          return null;
        }
      }));
      if (signal.aborted) return;
      const available = metadata.filter(item => item !== null);
      const estimatedBytes = available.reduce((total, item) => (
        total + Math.ceil(item.frames * built.context.sampleRate / item.sampleRate) * item.channels * Float32Array.BYTES_PER_ELEMENT
      ), 0);
      const useStreams = estimatedBytes > MAX_DECODED_BYTES;
      setStreaming(useStreams);
      const mixBytes = available.reduce((largest, item) => Math.max(largest,
        Math.ceil(item.duration * built.context.sampleRate) * Math.max(2, item.channels) * Float32Array.BYTES_PER_ELEMENT,
      ), 0);
      setWaveformSource(available.length === stemUrls.length && mixBytes > 0 &&
        estimatedBytes + mixBytes <= MAX_DECODED_BYTES ? sourceKey : null);
      let duration = 0;
      if (useStreams) {
        discardDecoded(built);
        const session = `${Date.now()}-${++streamSession}`;
        const rejectStream = (stem: string, stream: StreamStem, error: unknown) => {
          if (signal.aborted) return;
          streams.current.delete(stem);
          disposeStream(stream);
          recordFailure(stem, error);
        };
        for (const { stem, url, duration } of available) {
          const audio = new Audio();
          audio.crossOrigin = 'anonymous';
          audio.preload = 'metadata';
          const mediaUrl = new URL(url, window.location.href);
          mediaUrl.searchParams.set('stemMix', session);
          const source = built.context.createMediaElementSource(audio);
          const stream = { audio, source, duration, lastSeekAt: -Infinity };
          streams.current.set(stem, stream);
          audio.src = mediaUrl.href;
        }
        const primed = new Set<StreamStem>();
        let notifyPriming: (() => void) | undefined;
        let leader = longestStream(streams.current.values());
        // Keep the primed elements paused and disconnected while any seek can still move the start.
        while (leader) {
          const wait = new AbortController();
          startup.streamWait = wait;
          const time = startOffset(leader.duration);
          let waitingForPlay = false;
          for (const [stem, stream] of streams.current) {
            const { audio } = stream;
            if (time >= stream.duration) {
              if (stream.playAttempt) {
                delete stream.playAttempt;
                audio.pause();
              }
              continue;
            }
            if (primed.has(stream)) continue;
            if (stream.playAttempt) {
              waitingForPlay = true;
              continue;
            }
            try {
              audio.currentTime = time;
              const attempt = audio.play();
              stream.playAttempt = attempt;
              waitingForPlay = true;
              void attempt.then(() => {
                if (signal.aborted || stream.playAttempt !== attempt) return;
                delete stream.playAttempt;
                audio.pause();
                primed.add(stream);
                notifyPriming?.();
              }, error => {
                if (signal.aborted || stream.playAttempt !== attempt) return;
                rejectStream(stem, stream, error);
                notifyPriming?.();
              });
            } catch (error) {
              rejectStream(stem, stream, error);
            }
          }
          if (waitingForPlay) {
            await new Promise<void>(resolve => {
              const finish = () => {
                wait.signal.removeEventListener('abort', finish);
                resolve();
              };
              notifyPriming = finish;
              wait.signal.addEventListener('abort', finish);
            });
            notifyPriming = undefined;
          }
          if (signal.aborted) return;
          leader = longestStream(streams.current.values());
          if (waitingForPlay || !leader || time !== startOffset(leader.duration)) continue;
          await Promise.all([...streams.current].map(async ([stem, stream]) => {
            if (time >= stream.duration) return;
            try {
              await alignStream(stream.audio, time, wait.signal);
            } catch (error) {
              if (!wait.signal.aborted) rejectStream(stem, stream, error);
            }
          }));
          if (signal.aborted) return;
          if (wait.signal.aborted) continue;
          for (const [stem, stream] of streams.current) {
            if (stream.audio.error) rejectStream(stem, stream, streamError(stream.audio));
          }
          leader = longestStream(streams.current.values());
          if (!leader || time !== startOffset(leader.duration)) continue;
          duration = leader.duration;
          streamLeader.current = leader;
          for (const [stem, stream] of streams.current) {
            const node = built.nodes.get(stem);
            if (!node) throw new Error(`Missing audio channel for ${stem}`);
            const { audio, source } = stream;
            audio.onerror = () => failStream(stem, stream, streamError(audio));
            audio.onended = () => { if (streamLeader.current === stream) followStreams(); };
            source.connect(node.gain);
            if (time < stream.duration) playStream(stem, stream);
          }
          setPosition(time);
          setTransport('playing');
          break;
        }
      } else {
        for (const { stem, url, frames, channels, sampleRate } of available) {
          const node = built.nodes.get(stem);
          if (!node) throw new Error(`Missing audio channel for ${stem}`);
          if (node.decoded) {
            duration = Math.max(duration, node.decoded.buffer.duration);
            continue;
          }
          try {
            const response = await fetch(url, { signal, cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.arrayBuffer();
            if (signal.aborted) return;
            const actual = wavMetadata(data);
            if (actual.frames !== frames || actual.channels !== channels || actual.sampleRate !== sampleRate) {
              throw new Error('WAV changed while loading');
            }
            const buffer = await built.context.decodeAudioData(data);
            if (signal.aborted) return;
            node.decoded = { buffer, metadata: actual, etag: strongEtag(response) };
            duration = Math.max(duration, buffer.duration);
          } catch (error) {
            if (signal.aborted) return;
            recordFailure(stem, error);
          }
        }
        if (duration > 0) startPlayback(built, startOffset(duration), duration);
      }
      setStemErrors(failures);
      setLength(duration);
      if (duration > 0) {
        pendingSeek.current = null;
        setQueuedFraction(null);
      } else pauseAt(0);
    } catch (error) {
      if (signal.aborted) return;
      pauseAt(pausedAt.current);
      setPlayError(failureOf('playAudio', error));
    } finally {
      if (loading.current === startup) loading.current = null;
    }
  };

  const seek = (share: number) => {
    if (!Number.isFinite(share)) return;
    const fraction = Math.max(0, Math.min(1, share));
    if (length <= 0 || loading.current) {
      pendingSeek.current = fraction;
      setQueuedFraction(fraction);
      loading.current?.streamWait?.abort();
      return;
    }
    const time = fraction * length;
    if (graph.current && playback.current) {
      if (time < length) startPlayback(graph.current, time, length);
      else pauseAt(length);
    } else if (streamLeader.current) {
      if (time < length) updateStreams(loopJump(time, shownLoop) ?? time, true);
      else pauseAt(length);
    } else {
      pendingSeek.current = fraction;
      setQueuedFraction(fraction);
      pausedAt.current = time;
      setPosition(time);
    }
  };

  const update = (stem: string, change: Partial<StemChannel>) =>
    setChannels(current => ({ ...current, [stem]: { ...(current[stem] ?? freshChannel()), ...change } }));

  const shownLoop = clampLoop(loop, length);
  const transportLabel = t(transport === 'starting' ? 'cancel' : playing ? 'stemMixPause' : 'stemMixPlay');

  return (
    <div className="space-y-2" data-testid="stem-mixer">
      {playError && <FailureNote compact failure={playError} onClose={() => setPlayError(null)} />}
      {stemErrors.map(({ stem, failure }) => (
        <FailureNote key={stem} compact failure={failure} hint={label(stem)}
          onClose={() => setStemErrors(current => current.filter(error => error.stem !== stem))} />
      ))}
      {streaming && <Notice variant="plain" text={LONG_TRACK_NOTICE[language]} />}
      {transport === 'starting' && <p role="status" className="text-sm">{t('starting')}</p>}
      <div className="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-white/10">
        <button
          type="button"
          onClick={() => void toggle()}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-linear-to-r from-orange-500 to-pink-600 text-white"
          aria-label={transportLabel}
          title={transportLabel}
        >
          {transport !== 'paused' ? <Pause size={15} /> : <Play size={15} className="ml-0.5" />}
        </button>
        <span className="w-14 shrink-0 text-right text-[11px] tabular-nums text-zinc-500" data-testid="stem-position">{clock(position)}</span>
        <div className="relative min-w-0 flex-1">
          {waveformSource === sourceKey ? (
            <AudioWaveform url={mixUrl} currentTime={position} duration={length} height={36} onSeek={seek} />
          ) : (
            <input type="range" min={0} max={1} step="any" aria-label={t('position')}
              value={queuedFraction ?? (length > 0 ? position / length : 0)}
              onChange={event => seek(Number(event.target.value))} className="h-9 w-full accent-pink-500" />
          )}
          {shownLoop?.on && length > 0 && (
            <div
              className="pointer-events-none absolute inset-y-0 rounded bg-pink-500/15 ring-1 ring-pink-500/50"
              style={{ left: `${(shownLoop.start / length) * 100}%`, width: `${((shownLoop.end - shownLoop.start) / length) * 100}%` }}
            />
          )}
        </div>
        <span className="w-14 shrink-0 text-[11px] tabular-nums text-zinc-500">{clock(length)}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
        <button
          type="button"
          aria-pressed={loop.on}
          onClick={() => setLoop(current => ({ ...current, on: !current.on, end: current.end > current.start ? current.end : current.start + 8 }))}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-semibold ${loop.on ? 'border-pink-400 text-pink-600 dark:text-pink-300' : 'border-zinc-200 dark:border-white/10'}`}
        >
          <Repeat size={12} />{t('stemMixLoop')}
        </button>
        <label className="inline-flex items-center gap-1">{t('stemMixFrom')}
          <input type="number" step="0.1" min={0} aria-label={t('stemMixLoopStart')} value={Number((shownLoop?.start ?? loop.start).toFixed(1))}
            onChange={event => setLoop(current => ({ ...current, start: Number(event.target.value) }))}
            className="w-16 rounded border border-zinc-200 bg-transparent px-1 py-0.5 tabular-nums dark:border-white/10" />
        </label>
        <label className="inline-flex items-center gap-1">{t('stemMixTo')}
          <input type="number" step="0.1" min={0} aria-label={t('stemMixLoopEnd')} value={Number((shownLoop?.end ?? loop.end).toFixed(1))}
            onChange={event => setLoop(current => ({ ...current, end: Number(event.target.value) }))}
            className="w-16 rounded border border-zinc-200 bg-transparent px-1 py-0.5 tabular-nums dark:border-white/10" />
        </label>
        <button type="button" className="rounded-md border border-zinc-200 px-2 py-1 dark:border-white/10" onClick={() => setLoop(current => ({ ...current, start: position }))}>{t('stemMixStartHere')}</button>
        <button type="button" className="rounded-md border border-zinc-200 px-2 py-1 dark:border-white/10" onClick={() => setLoop(current => ({ ...current, end: position }))}>{t('stemMixEndHere')}</button>
      </div>

      {stems.map(stem => {
        const channel = channels[stem] ?? freshChannel();
        const name = label(stem);
        const volumeText = volumeDb(channel.volume);
        const panText = panLabel(channel.pan);
        return (
          <div key={stem} className="@container rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-800 dark:border-white/10 dark:text-zinc-100" data-testid={`stem-row-${stem}`}>
            <div className="grid grid-cols-1 items-center gap-y-1 gap-x-4 @min-[36rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
                <div className="flex shrink-0 gap-1">
                  <button type="button" aria-pressed={channel.mute} aria-label={`${t('stemMixMute')}: ${name}`} title={t('stemMixMute')}
                    onClick={() => update(stem, { mute: !channel.mute })}
                    className={`${SMALL_BUTTON} ${channel.mute ? 'bg-amber-400 text-zinc-950' : 'border border-zinc-300 dark:border-white/30'}`}>M</button>
                  <button type="button" aria-pressed={channel.solo} aria-label={`${t('stemMixSolo')}: ${name}`} title={t('stemMixSolo')}
                    onClick={() => update(stem, { solo: !channel.solo })}
                    className={`${SMALL_BUTTON} ${channel.solo ? 'bg-emerald-400 text-zinc-950' : 'border border-zinc-300 dark:border-white/30'}`}>S</button>
                  {onEdit && <button type="button" onClick={() => onEdit(stem)} className={ACTION_BUTTON} title={t('audioEditor')} aria-label={`${t('audioEditor')}: ${name}`}>
                    <SlidersHorizontal size={15} />
                  </button>}
                  <button type="button" onClick={() => onDownload(stem)} className={ACTION_BUTTON} title={t('stemMixSave')} aria-label={`${t('stemMixSave')}: ${name}`}>
                    <Download size={15} />
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-x-4 gap-y-1 whitespace-nowrap text-right tabular-nums @min-[20rem]:grid-cols-2">
                <div className="flex items-center gap-2">
                  <input type="range" min={0} max={2} step={0.01} value={channel.volume} aria-label={`${t('stemMixVolume')}: ${name}`} aria-valuetext={volumeText} title={t('stemMixVolume')}
                    onChange={event => update(stem, { volume: Number(event.target.value) })} onDoubleClick={() => update(stem, { volume: 1 })} className={SLIDER} />
                  <span className="w-16 shrink-0">{volumeText}</span>
                </div>
                <div className="flex items-center gap-2">
                  <input type="range" min={-1} max={1} step={0.01} value={channel.pan} aria-label={`${t('stemMixPan')}: ${name}`} aria-valuetext={panText} title={t('stemMixPan')}
                    onChange={event => update(stem, { pan: Number(event.target.value) })} onDoubleClick={() => update(stem, { pan: 0 })} className={SLIDER} />
                  <span className="w-10 shrink-0">{panText}</span>
                </div>
              </div>
            </div>
          </div>
        );
      })}
      {onSaveMix ? (
        <SaveMix key={sourceKey} stems={stems} channels={channels} onSaveMix={onSaveMix} mixDisabled={mixDisabled} />
      ) : (
        <p className="text-[11px] leading-5 text-zinc-500">{t('stemMixNote')}</p>
      )}
    </div>
  );
};
