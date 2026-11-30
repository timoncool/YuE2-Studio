import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { toolResultStrings } from '../../i18n/toolResult';
import { apiUrl } from '../../services/apiBase';
import { AudioWaveform } from '../AudioWaveform';
import { SecondaryButton } from './Buttons';
import { FailureNote, failureOf, type Failure } from './ErrorNote';

/**
 * A stem, playable.
 *
 * The browser's own `<audio controls>` was used here first and it was the wrong
 * tool: it draws a different widget in every engine, its scrub bar is a few
 * pixels tall, and seeking a WAV served without range support does nothing at
 * all. This is the studio's transport - the recording's waveform, click or drag
 * on it to move - over one hidden audio element.
 */

const clock = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

/** What the browser says about a recording it would not play, in its own words where it gives any. */
export const mediaFailure = (error: MediaError | null): string => {
  if (!error) return 'unknown error';
  const kind = ['', 'aborted', 'network error', 'cannot decode', 'format not supported'][error.code] ?? `code ${error.code}`;
  return error.message ? `${kind} (${error.message})` : kind;
};

export const StemPlayer: React.FC<{ src: string; label?: string; startAt?: number; autoPlay?: boolean }> = ({ src, label, startAt, autoPlay }) => {
  const { language } = useI18n();
  const words = toolResultStrings[language];
  const audio = useRef<HTMLAudioElement | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const initialTransportApplied = useRef(false);
  const wantsPlayback = useRef(autoPlay === true);
  // the same player is handed another recording: what the last one did says nothing about this one
  useEffect(() => setFailure(null), [src]);

  useEffect(() => {
    const element = audio.current;
    if (!element) return;
    const onTime = () => setPosition(element.currentTime);
    const onMeta = () => setLength(element.duration);
    const onEnd = () => setPlaying(false);
    const onError = () => {
      setPlaying(false);
      setFailure(failureOf('playAudio', mediaFailure(element.error)));
    };
    element.addEventListener('error', onError);
    element.addEventListener('timeupdate', onTime);
    element.addEventListener('loadedmetadata', onMeta);
    element.addEventListener('durationchange', onMeta);
    element.addEventListener('ended', onEnd);
    return () => {
      element.removeEventListener('timeupdate', onTime);
      element.removeEventListener('loadedmetadata', onMeta);
      element.removeEventListener('durationchange', onMeta);
      element.removeEventListener('ended', onEnd);
      element.removeEventListener('error', onError);
    };
  }, []);

  const play = useCallback((element: HTMLAudioElement) => {
    wantsPlayback.current = true;
    setFailure(null);
    setPlaying(true);
    element.play().catch((reason: unknown) => {
      if (!wantsPlayback.current) return;
      setPlaying(false);
      setFailure(failureOf('playAudio', element.error ? mediaFailure(element.error) : reason));
    });
  }, []);

  useEffect(() => {
    const element = audio.current;
    if (!element || initialTransportApplied.current || (startAt === undefined && !autoPlay)) return;
    const applyInitialTransport = () => {
      if (initialTransportApplied.current) return;
      initialTransportApplied.current = true;
      if (startAt !== undefined) {
        const end = Number.isFinite(element.duration) ? element.duration : Infinity;
        element.currentTime = Math.max(0, Math.min(startAt, end));
        setPosition(element.currentTime);
      }
      if (autoPlay && wantsPlayback.current) play(element);
    };
    if (element.readyState > 0) applyInitialTransport();
    else element.addEventListener('loadedmetadata', applyInitialTransport);
    return () => element.removeEventListener('loadedmetadata', applyInitialTransport);
  }, [startAt, autoPlay, play]);

  const toggle = useCallback(() => {
    const element = audio.current;
    if (!element) return;
    if (playing) {
      wantsPlayback.current = false;
      element.pause();
      setPlaying(false);
    } else {
      play(element);
    }
  }, [play, playing]);

  // Seeking from a pointer position, used by both the click and the drag.
  const seekTo = useCallback((clientX: number) => {
    const element = audio.current;
    const track = bar.current;
    if (!element || !track || !Number.isFinite(element.duration)) return;
    const box = track.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    element.currentTime = share * element.duration;
    setPosition(element.currentTime);
  }, []);

  const playLabel = playing ? words.pause : words.play;

  return (
    <div>
    <div className="flex items-center gap-3 rounded-lg border border-zinc-200 px-3 py-2 dark:border-white/10">
      {label && <span className="w-24 shrink-0 truncate text-xs font-semibold uppercase tracking-wide text-zinc-500">{label}</span>}
      <SecondaryButton
        onClick={toggle}
        className="shrink-0"
        aria-label={label ? `${playLabel}: ${label}` : playLabel}
      >
        {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
      </SecondaryButton>
      <span className="w-11 shrink-0 text-right text-[11px] tabular-nums text-zinc-500">{clock(position)}</span>
      <div
        ref={bar}
        role="slider"
        aria-label={label ?? words.result}
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(position)}
        tabIndex={0}
        onPointerMove={(event) => {
          if (event.buttons === 1) seekTo(event.clientX);
        }}
        onKeyDown={(event) => {
          const element = audio.current;
          if (!element) return;
          if (event.key === 'ArrowRight') element.currentTime = Math.min(element.duration, element.currentTime + 5);
          if (event.key === 'ArrowLeft') element.currentTime = Math.max(0, element.currentTime - 5);
        }}
        className="min-w-0 flex-1"
      >
        <AudioWaveform
          url={apiUrl(src)}
          currentTime={position}
          duration={length}
          height={32}
          onSeek={(share) => {
            const element = audio.current;
            if (!element || !Number.isFinite(element.duration)) return;
            element.currentTime = share * element.duration;
            setPosition(element.currentTime);
          }}
        />
      </div>
      <span className="w-11 shrink-0 text-[11px] tabular-nums text-zinc-500">{clock(length)}</span>
      <audio ref={audio} src={apiUrl(src)} preload="metadata" className="hidden" />
    </div>
    {failure && <div className="mt-1"><FailureNote compact failure={failure} onClose={() => setFailure(null)} /></div>}
    </div>
  );
};
