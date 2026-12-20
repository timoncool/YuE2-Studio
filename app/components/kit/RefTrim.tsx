import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { FailureNote, failureOf, type Failure } from './ErrorNote';
import { Loader2, Pause, Play, Scissors } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { soundSourceStrings } from '../../i18n/soundSource';
import { SecondaryButton } from './Buttons';
import { PreviewVolume, usePreviewVolume } from './PreviewVolume';

const BARS = 160;
type Range = [number, number];

function withinRecording([start, end]: Range, duration: number) {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end && end <= duration;
}

function waveformTick(event: PointerEvent<SVGSVGElement>, duration: number, ticks: number) {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  if (!(width > 0)) return null;
  const fraction = (event.clientX - left) / width;
  if (!Number.isFinite(fraction)) return null;
  return Math.min(Math.floor(duration * ticks), Math.max(0, Math.round(fraction * duration * ticks)));
}

function releasePreview(player: { current: AudioBufferSourceNode | null }) {
  const source = player.current;
  player.current = null;
  if (!source) return;
  source.onended = null;
  source.stop();
  source.disconnect();
}

/** Speech Studio's RefTrim: a recording's waveform with a start and an end to keep; listen to the piece, then keep it.
 * `limit` is the longest piece the place takes and `min` the shortest; `initial` is the piece kept now. */
export function RefTrim({ url, limit, min = 3, initial, busy, onApply, wholeSeconds = false, maxStart, maxEnd }: {
  wholeSeconds?: boolean; maxStart?: number; maxEnd?: number;
  url: string; limit?: number; min?: number; initial?: [number, number] | null; busy: boolean; onApply: (start: number, end: number) => void;
}) {
  const { language } = useI18n();
  const text = soundSourceStrings[language];
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [decoded, setDecoded] = useState<{ url: string; buffer: AudioBuffer } | null>(null);
  const buffer = decoded?.url === url ? decoded.buffer : null;
  const duration = buffer?.duration ?? 0;
  const ticks = wholeSeconds ? 1 : 10;
  const lastTick = Math.floor(duration * ticks);
  const gap = Math.min(wholeSeconds ? 1 : 5, lastTick);
  const digits = wholeSeconds ? 0 : 1;
  const [range, setRange] = useState<Range>([0, 0]);
  const [draft, setDraft] = useState<Range | null>(null);
  const drag = useRef<{ id: number; anchor: number; x: number } | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [playing, setPlaying] = useState(false);
  const player = useRef<AudioBufferSourceNode | null>(null);
  const output = useRef<{ context: AudioContext; gain: GainNode } | null>(null);
  const [previewVolume, setPreviewVolume] = usePreviewVolume(useRef(null));
  useEffect(() => {
    if (output.current) output.current.gain.gain.value = previewVolume;
  }, [previewVolume]);
  const [from, to] = initial ?? [null, null];
  useEffect(() => {
    if (busy) {
      drag.current = null;
      setDraft(null);
    }
  }, [busy]);
  useEffect(() => {
    let alive = true;
    setDraft(null);
    setPlaying(false);
    setPeaks(null);
    setDecoded(null);
    setRange([0, 0]);
    setError(null);
    const ctx = new AudioContext();
    fetch(url)
      .then(response => { if (!response.ok) throw new Error(`${response.status} ${response.statusText}`); return response.arrayBuffer(); })
      .then(bytes => ctx.decodeAudioData(bytes))
      .then(audio => {
        if (!alive) return;
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) throw new Error('Invalid audio duration');
        const data = audio.getChannelData(0);
        const step = Math.max(1, Math.floor(data.length / BARS));
        const out: number[] = [];
        for (let i = 0; i < BARS; i++) {
          let top = 0;
          for (let k = i * step; k < Math.min(data.length, (i + 1) * step); k++) top = Math.max(top, Math.abs(data[k]));
          out.push(top);
        }
        const loudest = Math.max(...out, 1e-6);
        setPeaks(out.map(peak => peak / loudest));
        setDecoded({ url, buffer: audio });
      })
      .catch((failure: unknown) => { if (alive) setError(failureOf('referenceRead', failure)); })
      .finally(() => { void ctx.close(); });
    return () => {
      alive = false;
      drag.current = null;
      releasePreview(player);
      if (output.current) void output.current.context.close();
      output.current = null;
    };
  }, [url]);
  useEffect(() => {
    if (!buffer) return;
    const fits = (seconds: number) => seconds > 0 && seconds + 1e-9 >= min && (limit == null || seconds <= limit + 1e-9);
    const first = from == null ? 0 : Math.min(lastTick - gap, Math.round(from * ticks));
    const last = to == null ? 0 : Math.min(lastTick, Math.max(first + gap, Math.round(to * ticks)));
    if (from == null || to == null || !withinRecording([from, to], duration) || to - from + 1e-9 < Math.min(0.5, duration)
      || (wholeSeconds && (!Number.isInteger(from) || !Number.isInteger(to)))
      || !fits(to - from) || !fits((last - first) / ticks)) {
      const defaultEnd = Math.floor(Math.min(limit ?? duration, maxEnd ?? duration) * ticks);
      setRange(current => withinRecording(current, duration) ? current : [0, Math.min(lastTick, Math.max(gap, defaultEnd)) / ticks]);
      return;
    }
    drag.current = null;
    setDraft(null);
    releasePreview(player);
    setPlaying(false);
    setRange([first / ticks, last / ticks]);
  }, [buffer, duration, from, to, min, limit, gap, lastTick, ticks, wholeSeconds, maxEnd]);
  const [start, end] = draft ?? range;
  const length = end - start;
  const long = limit != null && length > limit + 1e-9;
  const short = length <= 0 || length + 1e-9 < min;
  const outside = (maxStart != null && start > maxStart) || (maxEnd != null && end > maxEnd);
  const invalid = outside || long || short || (wholeSeconds && (!Number.isInteger(start) || !Number.isInteger(end)));
  const cannotListen = length <= 0 || outside || (wholeSeconds && (invalid || draft != null));
  const stop = () => {
    releasePreview(player);
    setPlaying(false);
  };
  const changeRange = (next: Range) => {
    if (busy || drag.current || !withinRecording(next, duration)) return;
    stop();
    setRange(next);
  };
  const beginDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (busy || drag.current || event.button !== 0 || event.isPrimary === false) return;
    const anchor = waveformTick(event, duration, ticks);
    if (anchor == null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, anchor, x: event.clientX };
  };
  const cancelDrag = (event: PointerEvent<SVGSVGElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDraft(null);
  };
  const updateDrag = (event: PointerEvent<SVGSVGElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId || busy) return;
    const at = waveformTick(event, duration, ticks);
    const { anchor, x } = gesture;
    let next: Range | null = null;
    if (at != null && at !== anchor && event.clientX !== x) {
      const low = Math.min(anchor, at);
      const high = Math.max(anchor, at);
      if (high >= low + gap) next = [low / ticks, high / ticks];
      else if (at > anchor) next = [Math.min(anchor, lastTick - gap) / ticks, Math.min(lastTick, anchor + gap) / ticks];
      else next = [Math.max(0, anchor - gap) / ticks, Math.max(gap, anchor) / ticks];
      stop();
    }
    if (event.type === 'pointerup') {
      cancelDrag(event);
      if (next) setRange(next);
    } else setDraft(next);
  };
  const listen = async () => {
    if (drag.current || !buffer || cannotListen) return;
    releasePreview(player);
    if (playing) { setPlaying(false); return; }
    let scheduled: AudioBufferSourceNode | null = null;
    try {
      if (!output.current) {
        const context = new AudioContext();
        const gain = context.createGain();
        gain.connect(context.destination);
        output.current = { context, gain };
      }
      const { context, gain } = output.current;
      gain.gain.value = previewVolume;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => { if (player.current === source) stop(); };
      source.start(0, start, length);
      scheduled = source;
      player.current = source;
      setPlaying(true);
      await context.resume();
    } catch (failure) {
      if (scheduled && player.current !== scheduled) return;
      stop();
      setError(failureOf('playAudio', failure));
    }
  };
  const bars = useMemo(() => peaks?.map((peak, index) => {
    const at = (index / BARS) * duration;
    const inside = at >= start && at <= end;
    return <rect key={index} x={index * 3} y={20 - peak * 18} width={2} height={Math.max(1, peak * 36)} className={inside ? 'fill-pink-500' : 'fill-zinc-400 opacity-40'} />;
  }), [peaks, duration, start, end]);
  if (error) return <FailureNote compact failure={error} />;
  if (!buffer || !peaks || (lastTick > 0 && !withinRecording([start, end], duration))) {
    return <Loader2 size={14} className="animate-spin text-zinc-500" />;
  }
  const field = 'w-full accent-pink-500';
  const left = start / duration * BARS * 3;
  const right = end / duration * BARS * 3;
  return (
    <div className="grid gap-1.5 text-[13px]">
      <svg viewBox={`0 0 ${BARS * 3} 40`} preserveAspectRatio="none" className="h-12 w-full touch-none select-none cursor-crosshair rounded-md bg-zinc-100 dark:bg-white/5" aria-hidden
        onPointerDown={beginDrag} onPointerMove={updateDrag} onPointerUp={updateDrag}
        onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}>
        <rect x={left} width={right - left} height={40} className="fill-pink-500/15" />
        {bars}
        <path d={`M${left} 0v40 M${right} 0v40`} strokeWidth={2} className="stroke-pink-500" />
      </svg>
      <label className="grid text-zinc-600 dark:text-zinc-400">{text.trimStart(start.toFixed(digits))}
        <input type="range" min={0} max={lastTick / ticks} step={1 / ticks} value={start} disabled={busy}
          aria-invalid={outside}
          onChange={event => changeRange([Math.min(event.target.valueAsNumber * ticks, end * ticks - gap) / ticks, end])} className={field} />
      </label>
      <label className="grid text-zinc-600 dark:text-zinc-400">{text.trimEnd(end.toFixed(digits))}
        <input type="range" min={0} max={lastTick / ticks} step={1 / ticks} value={end} disabled={busy}
          onChange={event => changeRange([start, Math.max(event.target.valueAsNumber * ticks, start * ticks + gap) / ticks])} className={field} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <SecondaryButton onClick={listen} disabled={cannotListen} aria-label={playing ? text.trimStop : text.trimListen}>{playing ? <Pause size={13} /> : <Play size={13} />}{playing ? text.trimStop : text.trimListen}</SecondaryButton>
        <PreviewVolume value={previewVolume} onChange={setPreviewVolume} />
        <span className={`tabular-nums ${invalid ? 'text-rose-700 dark:text-rose-300' : 'text-zinc-600 dark:text-zinc-400'}`}>
          {text.trimLength(length.toFixed(digits))}{long ? ` · ${text.trimTooLong(String(limit))}` : short ? ` · ${text.trimTooShort}` : ''}
        </span>
        <span className="ml-auto">
          <SecondaryButton onClick={() => { stop(); onApply(start, end); }}
            disabled={busy || draft != null || invalid || (initial != null && start === initial[0] && end === initial[1])}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Scissors size={12} />}{text.trimApply}
          </SecondaryButton>
        </span>
      </div>
    </div>
  );
}
