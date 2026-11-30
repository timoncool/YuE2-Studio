import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Download, Pause, Play, Repeat, SlidersHorizontal } from 'lucide-react';
import { AudioWaveform } from './AudioWaveform';
import { useI18n } from '../context/I18nContext';
import { keepContextRunning } from '../services/audioGraph';
import { clampLoop, clampPan, freshChannel, heardGain, loopJump, panLabel, volumeDb, type LoopRegion, type StemChannel } from '../services/stemMix';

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
  /** Opens the stem in the audio editor. */
  onEdit?: (stem: string) => void;
}

interface Graph {
  context: AudioContext;
  nodes: Map<string, { gain: GainNode; pan: StereoPannerNode; buffer?: AudioBuffer }>;
  /** Ends the watch that keeps the context running. */
  release: () => void;
}

interface Playback {
  sources: AudioBufferSourceNode[];
  startedAt: number;
  offset: number;
}

const playbackPosition = (context: AudioContext, playback: Playback) =>
  playback.offset + Math.max(0, context.currentTime - playback.startedAt);

const SLIDER = 'h-1 w-20 accent-pink-500';
const SMALL_BUTTON = 'grid h-6 w-6 place-items-center rounded text-[10px] font-bold transition';

export const StemMixer: React.FC<Props> = ({ stems, urlFor, mixUrl, label, onDownload, onEdit }) => {
  const { t } = useI18n();
  const graph = useRef<Graph | null>(null);
  const playback = useRef<Playback | null>(null);
  const loading = useRef<AbortController | null>(null);
  const pausedAt = useRef(0);
  const [channels, setChannels] = useState<Record<string, StemChannel>>(() => Object.fromEntries(stems.map(stem => [stem, freshChannel()])));
  const [transport, setTransport] = useState<'paused' | 'starting' | 'playing'>('paused');
  const [playError, setPlayError] = useState<Failure | null>(null);
  const [stemErrors, setStemErrors] = useState<{ stem: string; failure: Failure }[]>([]);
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

  const pauseAt = useCallback((time: number) => {
    stopSources();
    pausedAt.current = time;
    setPosition(time);
    setTransport('paused');
  }, [stopSources]);

  const startPlayback = useCallback(function start(built: Graph, offset: number, duration: number) {
    stopSources();
    const { context, nodes } = built;
    const sources: AudioBufferSourceNode[] = [];
    let longest: AudioBufferSourceNode | undefined;
    for (const { buffer, gain } of nodes.values()) {
      if (!buffer) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      sources.push(source);
      if (buffer.duration === duration) longest = source;
    }
    if (!longest) throw new Error('No decoded stem matches the playback duration');

    const startedAt = context.currentTime + 0.05;
    const current: Playback = { sources: [], startedAt, offset };
    playback.current = current;
    longest.onended = () => {
      if (playback.current !== current) return;
      const jump = loopJump(duration, clampLoop(loopRef.current, duration));
      if (jump === null) pauseAt(duration);
      else start(built, jump, duration);
    };
    for (const source of sources) {
      source.start(startedAt, offset);
      current.sources.push(source);
    }
    setPosition(offset);
    setTransport('playing');
  }, [pauseAt, stopSources]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const built = graph.current;
      const current = playback.current;
      if (!built || !current) return;
      const time = Math.min(length, playbackPosition(built.context, current));
      const jump = loopJump(time, clampLoop(loopRef.current, length));
      if (jump !== null) startPlayback(built, jump, length);
      else setPosition(time);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [length, playing, startPlayback]);

  useEffect(() => () => {
    loading.current?.abort();
    loading.current = null;
    stopSources();
    const built = graph.current;
    graph.current = null;
    if (!built) return;
    built.nodes.clear();
    built.release();
    void built.context.close();
  }, [stopSources]);

  const toggle = async () => {
    if (loading.current) {
      loading.current.abort();
      loading.current = null;
      setTransport('paused');
      return;
    }
    if (graph.current && playback.current) {
      pauseAt(Math.min(length, playbackPosition(graph.current.context, playback.current)));
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    loading.current = controller;
    setPlayError(null);
    setStemErrors([]);
    setTransport('starting');
    try {
      const built = ensureGraph();
      await built.context.resume();
      if (signal.aborted) return;
      const failures = await Promise.all([...built.nodes].map(async ([stem, node]) => {
        if (node.buffer) return null;
        try {
          const response = await fetch(urlFor(stem), { signal });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const data = await response.arrayBuffer();
          if (signal.aborted) return null;
          const buffer = await built.context.decodeAudioData(data);
          if (!signal.aborted) node.buffer = buffer;
          return null;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return { stem, failure: failureOf('playAudio', `${label(stem)}: ${reason}`) };
        }
      }));
      if (signal.aborted) return;
      setStemErrors(failures.filter(failure => failure !== null));
      let duration = 0;
      for (const { buffer } of built.nodes.values()) {
        if (buffer) duration = Math.max(duration, buffer.duration);
      }
      setLength(duration);
      if (duration === 0) {
        pauseAt(0);
        return;
      }
      const time = pausedAt.current < duration ? pausedAt.current : 0;
      startPlayback(built, loopJump(time, clampLoop(loopRef.current, duration)) ?? time, duration);
    } catch (error) {
      if (signal.aborted) return;
      pauseAt(pausedAt.current);
      setPlayError(failureOf('playAudio', error));
    } finally {
      if (loading.current === controller) loading.current = null;
    }
  };

  const seek = (share: number) => {
    if (!Number.isFinite(share) || length <= 0) return;
    const time = Math.max(0, Math.min(1, share)) * length;
    if (graph.current && playback.current) {
      if (time < length) startPlayback(graph.current, time, length);
      else pauseAt(length);
    } else {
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
          <AudioWaveform url={mixUrl} currentTime={position} duration={length} height={36} onSeek={seek} />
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
          onClick={() => setLoop(current => ({ ...current, on: !current.on, end: current.end > current.start ? current.end : Math.min(length, current.start + 8) }))}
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
        return (
          <div key={stem} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-1.5 dark:border-white/10" data-testid={`stem-row-${stem}`}>
            <span className="w-20 shrink-0 truncate text-xs font-semibold uppercase tracking-wide text-zinc-500">{label(stem)}</span>
            <button type="button" aria-pressed={channel.mute} aria-label={`${t('stemMixMute')}: ${label(stem)}`} title={t('stemMixMute')}
              onClick={() => update(stem, { mute: !channel.mute })}
              className={`${SMALL_BUTTON} ${channel.mute ? 'bg-amber-500 text-white' : 'border border-zinc-200 text-zinc-500 dark:border-white/10'}`}>M</button>
            <button type="button" aria-pressed={channel.solo} aria-label={`${t('stemMixSolo')}: ${label(stem)}`} title={t('stemMixSolo')}
              onClick={() => update(stem, { solo: !channel.solo })}
              className={`${SMALL_BUTTON} ${channel.solo ? 'bg-emerald-500 text-white' : 'border border-zinc-200 text-zinc-500 dark:border-white/10'}`}>S</button>
            <input type="range" min={0} max={2} step={0.01} value={channel.volume} aria-label={`${t('stemMixVolume')}: ${label(stem)}`} title={t('stemMixVolume')}
              onChange={event => update(stem, { volume: Number(event.target.value) })} onDoubleClick={() => update(stem, { volume: 1 })} className={SLIDER} />
            <span className="w-14 shrink-0 text-[10px] tabular-nums text-zinc-500">{volumeDb(channel.volume)}</span>
            <input type="range" min={-1} max={1} step={0.01} value={channel.pan} aria-label={`${t('stemMixPan')}: ${label(stem)}`} title={t('stemMixPan')}
              onChange={event => update(stem, { pan: Number(event.target.value) })} onDoubleClick={() => update(stem, { pan: 0 })} className={SLIDER} />
            <span className="w-9 shrink-0 text-[10px] tabular-nums text-zinc-500">{panLabel(channel.pan)}</span>
            <span className="flex-1" />
            {onEdit && <button type="button" onClick={() => onEdit(stem)} className="shrink-0 text-zinc-400 hover:text-pink-500" title={t('audioEditor')} aria-label={`${t('audioEditor')}: ${label(stem)}`}>
              <SlidersHorizontal size={15} />
            </button>}
            <button type="button" onClick={() => onDownload(stem)} className="shrink-0 text-zinc-400 hover:text-pink-500" title={t('stemMixSave')} aria-label={`${t('stemMixSave')}: ${label(stem)}`}>
              <Download size={15} />
            </button>
          </div>
        );
      })}
      <p className="text-[11px] leading-5 text-zinc-500">{t('stemMixNote')}</p>
    </div>
  );
};
