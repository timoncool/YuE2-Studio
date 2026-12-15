import React, { useEffect, useRef, useState } from 'react';
import { Gauge, Volume2, VolumeX } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE } from '../../services/playbackTempo';

export interface VisualizerAudioSettings {
  volume: number;
  rate: number;
  onVolume: (value: number) => void;
  onRate: (value: number) => void;
}
type Snapshot = Pick<VisualizerAudioSettings, 'volume' | 'rate'>;
type Message = { kind: 'ask' } | { kind: 'state'; value: Snapshot } | { kind: 'volume' | 'rate'; value: number };
const CHANNEL = 'studio:visualizer-transport';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** The main window is authoritative. The detached visualizer never plays its
 * audio feed through the speakers or changes only the feed's volume/speed. */
export function useServeVisualizerAudio(settings: VisualizerAudioSettings) {
  const latest = useRef(settings);
  latest.current = settings;
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const connection = new BroadcastChannel(CHANNEL);
    channel.current = connection;
    const send = () => connection.postMessage({ kind: 'state', value: { volume: latest.current.volume, rate: latest.current.rate } } satisfies Message);
    connection.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data;
      if (!message) return;
      if (message.kind === 'ask') send();
      else if (message.kind === 'volume' && Number.isFinite(message.value)) latest.current.onVolume(clamp(message.value, 0, 1));
      else if (message.kind === 'rate' && Number.isFinite(message.value)) latest.current.onRate(clamp(message.value, MIN_PLAYBACK_RATE, MAX_PLAYBACK_RATE));
    };
    send();
    return () => { channel.current = null; connection.close(); };
  }, []);
  useEffect(() => {
    channel.current?.postMessage({ kind: 'state', value: { volume: settings.volume, rate: settings.rate } } satisfies Message);
  }, [settings.volume, settings.rate]);
}

export function useRemoteVisualizerAudio(): VisualizerAudioSettings | null {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const connection = new BroadcastChannel(CHANNEL);
    channel.current = connection;
    connection.onmessage = (event: MessageEvent<Message>) => {
      if (event.data?.kind === 'state' && Number.isFinite(event.data.value?.volume)
        && Number.isFinite(event.data.value?.rate)) setSnapshot(event.data.value);
    };
    connection.postMessage({ kind: 'ask' } satisfies Message);
    const retry = window.setInterval(() => connection.postMessage({ kind: 'ask' } satisfies Message), 2000);
    return () => { window.clearInterval(retry); channel.current = null; connection.close(); };
  }, []);
  if (!snapshot) return null;
  return {
    ...snapshot,
    onVolume: value => { setSnapshot(previous => previous && ({ ...previous, volume: value })); channel.current?.postMessage({ kind: 'volume', value } satisfies Message); },
    onRate: value => { setSnapshot(previous => previous && ({ ...previous, rate: value })); channel.current?.postMessage({ kind: 'rate', value } satisfies Message); },
  };
}

export function VisualizerAudioControls({ audio }: { audio: VisualizerAudioSettings | null }) {
  const { t } = useI18n();
  if (!audio) return null;
  return <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs" onPointerDown={event => event.stopPropagation()}>
    <label className="flex items-center gap-1.5" title={t('stemMixVolume')}>
      {audio.volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
      <input aria-label={t('stemMixVolume')} type="range" min={0} max={1} step={0.01} value={audio.volume} onChange={event => audio.onVolume(Number(event.target.value))} className="w-20 accent-pink-500" />
      <span className="w-9 tabular-nums">{Math.round(audio.volume * 100)}%</span>
    </label>
    <label className="flex items-center gap-1.5" title={t('speedPitchTitle')}>
      <Gauge size={15} />
      <input aria-label={t('speedPitchTitle')} type="range" min={MIN_PLAYBACK_RATE} max={MAX_PLAYBACK_RATE} step={0.01} value={audio.rate} onChange={event => audio.onRate(Number(event.target.value))} className="w-20 accent-pink-500" />
      <button type="button" onClick={() => audio.onRate(1)} title={t('speedPitchReset')} className="min-w-10 rounded px-1 py-0.5 tabular-nums hover:bg-white/10">{audio.rate.toFixed(2)}×</button>
    </label>
  </div>;
}
