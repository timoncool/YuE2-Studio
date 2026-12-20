import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { toolResultStrings } from '../../i18n/toolResult';
import { apiUrl } from '../../services/apiBase';
import { AudioWaveform } from '../AudioWaveform';
import { SecondaryButton } from './Buttons';
import { FailureNote, failureOf, type Failure } from './ErrorNote';
import { PreviewVolume, usePreviewVolume } from './PreviewVolume';
import { mediaFailure } from './StemPlayer';

type Side = 'before' | 'after';

export const AudioCompare: React.FC<{
  original: string;
  processed: string;
  labels?: [string, string];
  action?: (side: Side) => React.ReactNode;
  onSideError?: (side: Side, transport: { position: number; playing: boolean }) => void;
  /** Told which side is heard, at once and at every switch. */
  onSideChange?: (side: Side) => void;
  /** Replaces the usual hint under the player. */
  note?: React.ReactNode;
  /** The side heard first; the processed one unless said. */
  initialSide?: Side;
}> = ({ original, processed, labels, action, onSideError, onSideChange, note, initialSide = 'after' }) => {
  const { language, t } = useI18n();
  const words = toolResultStrings[language];
  const sideLabels = { before: labels?.[0] ?? t('processBefore'), after: labels?.[1] ?? t('processAfter') };
  const before = useRef<HTMLAudioElement | null>(null);
  const after = useRef<HTMLAudioElement | null>(null);
  // Each subscription updates its audio element synchronously, even while muted.
  const [previewVolume, setPreviewVolume] = usePreviewVolume(before);
  usePreviewVolume(after);
  const [volumeLoaded, setVolumeLoaded] = useState(false);
  const [side, setSide] = useState<Side>(initialSide);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [durations, setDurations] = useState<Record<Side, number>>({ before: 0, after: 0 });
  const [beforeFailure, setBeforeFailure] = useState<Failure | null>(null);
  const [afterFailure, setAfterFailure] = useState<Failure | null>(null);
  const failures = { before: beforeFailure, after: afterFailure };
  const duration = durations[side];

  // The hooks read storage in their mount effects. Apply that render's value before enabling playback.
  useEffect(() => setVolumeLoaded(true), []);
  useLayoutEffect(() => {
    if (!volumeLoaded) return;
    if (before.current) before.current.volume = previewVolume;
    if (after.current) after.current.volume = previewVolume;
  }, [volumeLoaded, previewVolume, original, processed]);

  useEffect(() => setBeforeFailure(null), [original]);
  useEffect(() => setAfterFailure(null), [processed]);

  const notifySide = useRef(onSideChange);
  useEffect(() => { notifySide.current = onSideChange; }, [onSideChange]);
  useEffect(() => notifySide.current?.(side), [side]);

  const clockNow = useRef(time);
  useEffect(() => { clockNow.current = time; }, [time]);
  const heard = useRef({ before: original, after: processed });
  const pendingPosition = useRef<Record<Side, number | null>>({ before: null, after: null });
  useEffect(() => {
    if (heard.current.before !== original) pendingPosition.current.before = clockNow.current;
    if (heard.current.after !== processed) pendingPosition.current.after = clockNow.current;
    heard.current = { before: original, after: processed };
  }, [original, processed]);

  useEffect(() => {
    if (before.current) before.current.muted = side !== 'before';
    if (after.current) after.current.muted = side !== 'after';
  }, [side]);

  useEffect(() => {
    const tracks = [before.current, after.current];
    return () => tracks.forEach(track => track?.pause());
  }, []);

  // keep the silent one aligned with the heard one
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      if (pendingPosition.current[side] !== null) return;
      const a = before.current;
      const b = after.current;
      if (!a || !b) return;
      const [lead, follow] = side === 'after' ? [b, a] : [a, b];
      setTime(lead.currentTime);
      if (!follow.error && follow.readyState > 0 && lead.currentTime < follow.duration) {
        if (Math.abs(follow.currentTime - lead.currentTime) > 0.05) follow.currentTime = lead.currentTime;
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, [playing, side]);

  const both = () => [before.current, after.current].filter((element): element is HTMLAudioElement => Boolean(element));
  const stop = () => {
    both().forEach(element => element.pause());
    setPlaying(false);
  };
  const playTrack = (element: HTMLAudioElement) => {
    void element.play().catch((reason: unknown) => {
      if (element.error || (reason instanceof DOMException && reason.name === 'AbortError')) return;
      if (!element.muted) stop();
      console.error('[ERROR] comparison playback failed:', reason);
    });
  };
  const toggle = () => {
    if (playing) {
      stop();
    } else {
      const audible = side === 'before' ? before.current : after.current;
      if (!audible || audible.error || failures[side]) return;
      if (audible.ended || (duration > 0 && audible.currentTime >= duration)) seek(0);
      setPlaying(true);
      const silent = side === 'before' ? after.current : before.current;
      const other = side === 'before' ? 'after' : 'before';
      if (silent && !silent.error && !failures[other] && (!Number.isFinite(silent.duration) || silent.currentTime < silent.duration)) {
        playTrack(silent);
      }
      playTrack(audible);
    }
  };
  const switchSide = (value: Side) => {
    if (value === side || failures[value]) return;
    const a = before.current;
    const b = after.current;
    if (a && b) {
      const [lead, follow] = value === 'after' ? [a, b] : [b, a];
      lead.muted = true;
      const end = durations[value];
      const leadPosition = pendingPosition.current[side] ?? lead.currentTime;
      const position = end > 0 ? Math.min(leadPosition, end) : leadPosition;
      if (pendingPosition.current[value] !== null) pendingPosition.current[value] = position;
      if (follow.readyState > 0) follow.currentTime = position;
      follow.muted = false;
      setTime(position);
      if (end > 0 && position >= end) {
        stop();
      } else if (playing && follow.paused) {
        playTrack(follow);
      }
    }
    setSide(value);
  };
  const seek = (value: number) => {
    if (pendingPosition.current.before !== null) pendingPosition.current.before = value;
    if (pendingPosition.current.after !== null) pendingPosition.current.after = value;
    both().forEach(element => {
      if (element.error) return;
      element.currentTime = Number.isFinite(element.duration) ? Math.min(value, element.duration) : value;
    });
    setTime(value);
  };
  const mediaEvents = (value: Side) => ({
    onError: (event: React.SyntheticEvent<HTMLAudioElement>) => {
      const failed = event.currentTarget;
      const failure = failureOf('playAudio', mediaFailure(failed.error));
      if (value === 'before') setBeforeFailure(failure);
      else setAfterFailure(failure);

      const other = value === 'before' ? 'after' : 'before';
      const survivor = other === 'before' ? before.current : after.current;
      const canPlay = survivor && !survivor.error && !failures[other];
      const position = survivor?.currentTime ?? 0;
      const atEnd = survivor && (survivor.ended || position >= survivor.duration);
      const continuePlaying = Boolean(playing && canPlay && !atEnd);

      if (side === value) {
        if (survivor && canPlay) {
          failed.muted = true;
          survivor.muted = false;
          setSide(other);
          setTime(position);
          if (atEnd) stop();
          else if (continuePlaying && survivor.paused) playTrack(survivor);
        } else {
          stop();
        }
      }
      onSideError?.(value, { position, playing: continuePlaying });
    },
    onLoadedMetadata: (event: React.SyntheticEvent<HTMLAudioElement>) => {
      const element = event.currentTarget;
      const length = element.duration;
      setDurations(previous => ({ ...previous, [value]: Number.isFinite(length) ? length : 0 }));
      const pending = pendingPosition.current[value];
      if (pending !== null) {
        pendingPosition.current[value] = null;
        const position = Number.isFinite(length) ? Math.min(pending, length) : pending;
        element.currentTime = position;
        if (side === value) setTime(position);
        if (playing) playTrack(element);
      }
    },
    onEnded: (event: React.SyntheticEvent<HTMLAudioElement>) => {
      if (side !== value) return;
      setTime(event.currentTarget.currentTime);
      stop();
    },
  });
  const clock = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;

  return (
    <section className="rounded-xl border border-[var(--color-line)] p-3">
      <audio ref={before} src={apiUrl(original)} preload="auto" muted={side !== 'before'} {...mediaEvents('before')} />
      <audio ref={after} src={apiUrl(processed)} preload="auto" muted={side !== 'after'} {...mediaEvents('after')} />
      <div className="flex items-center gap-3">
        <SecondaryButton onClick={toggle} className="shrink-0" aria-label={playing ? words.pause : words.play} disabled={!volumeLoaded || Boolean(failures[side])}>
          {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
        </SecondaryButton>
        <div role="tablist" className="flex flex-1 rounded-lg bg-zinc-100 p-1 dark:bg-white/5">
          {(['before', 'after'] as const).map(value => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={side === value}
              disabled={Boolean(failures[value])}
              onClick={() => switchSide(value)}
              className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${side === value ? 'bg-white text-black shadow-xs dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'}`}
            >
              {sideLabels[value]}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[11px] tabular-nums text-zinc-500">
        <span>{clock(time)}</span>
        <div className="min-w-0 flex-1">
          <AudioWaveform url={apiUrl(side === 'before' ? original : processed)} currentTime={time} duration={duration} height={36} onSeek={share => seek(share * duration)} />
        </div>
        <span>{clock(duration)}</span>
      </div>
      <div className="mt-2 min-w-0">
        <PreviewVolume value={previewVolume} onChange={setPreviewVolume} />
      </div>
      {note ?? <p className="mt-2 text-[11px] text-zinc-500">{t('processCompareHint')}</p>}
      {(['before', 'after'] as const).map(value => {
        const failure = failures[value];
        return failure && (
          <div key={value} className="mt-2">
            <FailureNote compact failure={failure} hint={sideLabels[value]} />
          </div>
        );
      })}
      {action?.(side)}
    </section>
  );
};
