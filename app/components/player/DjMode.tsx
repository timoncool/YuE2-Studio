import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Play, Pause, SkipBack, Repeat, RotateCcw, Headphones, Search, X,
  AudioLines, FolderOpen, Circle, Waves, ListMusic,
} from 'lucide-react';
import type { Playlist, Song } from '../../types';
import { apiUrl } from '../../services/apiBase';
import { trackCoverUrl } from '../../services/playerPanels';
import { stemOf } from '../../services/songStems';
import { saveFile } from '../../services/saveFile';
import { DjMixer, type DjDeck, type DjDeckSnapshot } from '../../services/djMixer';
import { onDjLoad, onDjMode, previousDjDeck, rememberDjDecks, takeDjLoad, type DjDeckResume, type DjLoad } from '../../services/djMode';
import { semitonesFromPlaybackRate } from '../../services/playbackTempo';
import { DjStemControls, type DjStemError } from './DjStemControls';
import { DjPitchFader } from './DjPitchFader';
import { djRackGeometry, measureDjRack } from '../../services/djRackLayout';
import { cancelDjSeparation, readDjNativeStems, readDjSeparationStatus, startDjSeparation, installDjSeparationEngine, djEngineReady, type DjSeparationEngine, type DjSeparationStatus } from '../../services/djSeparation';
import { useI18n } from '../../context/I18nContext';
import { djStemName, djStrings } from '../../i18n/dj';
import { PrimaryButton, SecondaryButton } from '../kit/Buttons';
import { Dialog } from '../kit/Dialog';
import { ErrorNote } from '../kit/ErrorNote';

const useDj = () => djStrings[useI18n().language];

type DeckIndex = 0 | 1;
type DjEntry = { load?: DjLoad; A?: DjDeckResume; B?: DjDeckResume };
type StemLoad = {
  refresh?: { failed: boolean };
  applyInitial?: () => void;
};
type StemLoadError = { songId: string; detail: string; retry: () => void };
type BrowserSource = 'all' | 'unassigned' | 'liked' | 'stems' | `collection:${string}`;
type SeparationAction =
  | { kind: 'install'; engine: DjSeparationEngine }
  | { kind: 'separate'; index: DeckIndex; songId: string; engine: DjSeparationEngine; replaceConfirmed?: boolean }
  | { kind: 'cancel'; songId: string };

const TIME = (seconds: number): string => {
  if (!Number.isFinite(seconds)) return '0:00';
  const whole = Math.floor(Math.max(0, seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};
const pct = (n: number): string => `${Math.round(n * 100)}%`;
const wrapAngle = (angle: number): number => angle > Math.PI ? angle - 2 * Math.PI : angle < -Math.PI ? angle + 2 * Math.PI : angle;
const DJ_MIME = 'application/x-yue2-dj-song';

const button = 'rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-zinc-200 transition hover:border-white/25 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35';
const slider = 'h-1.5 w-full cursor-pointer accent-sky-400';

/** Desktop: the decks are a single fixed control surface, not a scroll pane.
 * The browser flexes independently. Measure the unscaled rack and fit the
 * entire surface to the space remaining above the crossfader and browser. */
function DjDeckRack({ children, libraryOpen }: { children: React.ReactNode; libraryOpen: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState(() => ({
    ...djRackGeometry(window.innerHeight, libraryOpen), width: 1320, preferredHeight: 560, scale: 1,
  }));
  useLayoutEffect(() => {
    const area = host.current, rack = content.current;
    if (!area || !rack) return;
    const measure = () => {
      if (window.innerWidth < 1024) return;
      const geometry = djRackGeometry(window.innerHeight, libraryOpen);
      const measured = measureDjRack(area.clientWidth, area.clientHeight, rack.offsetHeight, geometry.minWidth);
      if (!measured) return;
      setLayout(previous => {
        const scale = measured.scale ?? previous.scale;
        return previous.stemPanelMaxHeight === geometry.stemPanelMaxHeight
          && previous.wheelWidth === geometry.wheelWidth && previous.railHeight === geometry.railHeight
          && previous.width === measured.width && previous.preferredHeight === measured.preferredHeight && Math.abs(previous.scale - scale) < .0001
          ? previous : { ...geometry, ...measured, scale };
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(rack);
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [libraryOpen]);
  return <div ref={host} data-testid="dj-deck-rack"
    className="min-w-0 lg:relative lg:min-h-0 lg:shrink lg:h-[var(--rack-preferred-height)] lg:overflow-hidden"
    style={{
      '--rack-preferred-height': layout.preferredHeight + 'px', '--rack-width': layout.width + 'px', '--rack-scale': layout.scale,
      '--wheel-width': layout.wheelWidth + 'px', '--rail-height': layout.railHeight + 'px',
      '--transport-height': layout.transportHeight + 'px',
      '--stem-panel-max-height': layout.stemPanelMaxHeight + 'px',
    } as React.CSSProperties}>
    <div ref={content}
      className="grid min-w-0 grid-cols-1 items-stretch gap-3 md:grid-cols-2 lg:absolute lg:left-1/2 lg:top-0 lg:flex lg:w-[var(--rack-width)] lg:origin-top lg:overflow-visible lg:[transform:translateX(-50%)_scale(var(--rack-scale))]">
      {children}
    </div>
  </div>;
}

const MixerMeter: React.FC<{ deck: DjDeck; color: string }> = ({ deck, color }) => {
  const s = useDj();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const data = new Uint8Array(deck.meter.frequencyBinCount);
    let frame = 0;
    const draw = () => {
      const w = element.width, h = element.height;
      ctx.clearRect(0, 0, w, h);
      deck.meter.getByteFrequencyData(data);
      const bars = 64;
      const step = w / bars;
      for (let i = 0; i < bars; i++) {
        const amplitude = data[Math.min(data.length - 1, Math.floor(i * data.length / bars))] / 255;
        const height = Math.max(2, amplitude * h);
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.4 + amplitude * 0.6;
        ctx.fillRect(i * step, (h - height) / 2, Math.max(1, step - 2), height);
      }
      ctx.globalAlpha = 1;
      frame = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(frame);
  }, [deck, color]);
  return <canvas ref={canvas} width={500} height={58} className="h-10 w-full rounded-lg bg-black/70 lg:h-8 lg:w-1/3" aria-label={s.spectrum} />;
};


/** 33 1/3 RPM turntable face. The stationary arm is decorative; the record is
 * the actual scratching surface, with motor rotation driven at animation-frame
 * rate instead of waiting for HTMLMediaElement timeupdate events.
 */
const JogWheel: React.FC<{ deck: DjDeck; side: 'A' | 'B'; color: string }> = ({ deck, side, color }) => {
  const s = useDj();
  const previous = useRef<number | null>(null);
  const record = useRef<HTMLDivElement | null>(null);
  const rotation = useRef(0);
  const at = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return Math.atan2(event.clientY - bounds.top - bounds.height / 2, event.clientX - bounds.left - bounds.width / 2);
  };
  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    const spin = (now: number) => {
      const elapsed = Math.min(0.08, (now - last) / 1000);
      last = now;
      if (deck.state.playing && !deck.state.scratching) {
        rotation.current = (rotation.current + elapsed * 200 * deck.state.rate) % 360;
      }
      if (record.current) record.current.style.transform = `rotate(${rotation.current}deg)`;
      frame = requestAnimationFrame(spin);
    };
    frame = requestAnimationFrame(spin);
    return () => cancelAnimationFrame(frame);
  }, [deck]);
  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-1.5">
      <div className="relative aspect-[360/344] w-full max-w-[360px] shrink-0 rounded-xl border border-zinc-600/70 bg-[linear-gradient(145deg,#34363b,#141519_52%,#2b2d33)] p-3 shadow-[inset_0_2px_2px_#ffffff18,0_9px_25px_#000a] lg:max-w-[var(--wheel-width)] [container-type:inline-size]">
        <span className="absolute inset-x-1 top-0 text-[11px] font-bold tracking-tight text-zinc-400">{s.turntable(side)}</span>
        <span className="absolute bottom-3 left-3 h-2 w-2 rounded-full border border-zinc-600 bg-zinc-900 shadow-[0_0_2px_#fff5]" />
        <span className="absolute right-1 top-5 h-2 w-2 rounded-full border border-zinc-600 bg-zinc-900 shadow-[0_0_2px_#fff5]" />
        <div
          role="slider" tabIndex={0} aria-label={s.scratchDeck(side)}
          aria-valuemin={0} aria-valuemax={Math.max(1, deck.state.duration)}
          aria-valuenow={Math.min(deck.state.duration || 1, deck.state.time)}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') { event.preventDefault(); deck.seek(deck.state.time - 0.1); }
            if (event.key === 'ArrowRight') { event.preventDefault(); deck.seek(deck.state.time + 0.1); }
          }}
          onPointerDown={event => {
            if (!deck.state.song) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            previous.current = at(event);
            deck.startScratch();
          }}
          onPointerMove={event => {
            if (previous.current === null) return;
            const angle = at(event);
            const delta = wrapAngle(angle - previous.current);
            previous.current = angle;
            rotation.current += delta * 180 / Math.PI;
            deck.scratch(delta / (Math.PI * 2) * 1.8);
          }}
          onPointerUp={event => {
            if (previous.current !== null) {
              previous.current = null;
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
              deck.endScratch();
            }
          }}
          onPointerCancel={() => { previous.current = null; deck.endScratch(); }}
          onLostPointerCapture={() => { previous.current = null; deck.endScratch(); }}
          className="absolute left-[3.35%] top-[max(20px,8.2%)] grid aspect-square w-[min(85.5%,calc(95%_-_26px))] touch-none cursor-grab select-none place-items-center rounded-full border-[3px] border-zinc-500 bg-zinc-950 shadow-[0_0_0_3px_#0b0c0f,0_0_0_5px_#444650,0_9px_18px_#000c] active:cursor-grabbing"
        >
          <div ref={record} className="pointer-events-none relative aspect-square w-[98%] rounded-full border-[6px] border-[#202125] shadow-[inset_0_0_12px_#000,0_2px_5px_#000]" style={{
            background: 'repeating-radial-gradient(circle at center,#26282c 0px,#141518 2px,#222428 3px,#101114 5px,#191a1d 6px)'
          }}>
            <div className="absolute inset-0 rounded-full" style={{
              background: 'repeating-conic-gradient(from 0deg,#cdd2dc90 0deg 0.85deg,transparent 0.85deg 5deg)',
              WebkitMaskImage: 'radial-gradient(transparent 0 43%,black 46% 49%,transparent 52%)',
              maskImage: 'radial-gradient(transparent 0 43%,black 46% 49%,transparent 52%)'
            }} />
            <div className="absolute inset-[27%] grid place-items-center rounded-full border-[5px] border-zinc-950 shadow-[0_0_0_1px_#9998,0_0_0_4px_#111]" style={{ background: `linear-gradient(145deg,${color},#111827 80%)` }}>
              <div className="text-center text-[min(19px,7cqw)] font-black italic tracking-tight text-white drop-shadow-md">YuE2 DJ</div>
              <span className="absolute bottom-[8%] whitespace-nowrap text-[min(10px,5cqw)] font-bold text-white/70">33⅓ RPM</span>
            </div>
            <span className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-zinc-500 bg-slate-100 shadow-md" />
            <span className="absolute left-1/2 top-1 h-1 w-2 -translate-x-1/2 rounded-sm bg-white/80" />
          </div>
        </div>
        {/* Tonearm and cartridge stay fixed while the record spins. */}
        <svg className="pointer-events-none absolute right-[1.1%] top-[10.5%] h-[73.7%] w-[33%] drop-shadow-[1px_2px_2px_#000]" viewBox="0 0 84 180" aria-hidden="true">
          <circle cx="66" cy="15" r="14" fill="#1b1e23" stroke="#7a7d83" strokeWidth="3"/>
          <circle cx="66" cy="15" r="5" fill="#a1a5ae"/>
          <path d="M66 15 L69 61 Q69 74 62 89 L22 143" fill="none" stroke="#25272e" strokeWidth="10" strokeLinecap="round"/>
          <path d="M66 15 L69 61 Q69 74 62 89 L22 143" fill="none" stroke="#adb3bb" strokeWidth="5" strokeLinecap="round"/>
          <path d="M20 135 L10 154" stroke="#eef2f7" strokeWidth="8" strokeLinecap="round"/>
          <path d="M10 153 L7 164" stroke="#171a1f" strokeWidth="6" strokeLinecap="round"/>
        </svg>
      </div>
      <div className="flex w-full flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-center text-[10px]">
        <span className="pointer-events-none rounded border border-white/10 bg-black/70 px-1.5 py-0.5 font-bold" style={{ color }}>{deck.state.scratching ? s.statusScratch : deck.state.playing ? s.statusOnAir : s.statusStop}</span>
        <span className="text-zinc-400">{deck.state.scratching ? (deck.state.scratchReady ? s.scratching : s.preparingScratch) : s.grabVinyl}</span>
      </div>
    </div>
  );
};

const EqSlider: React.FC<{ label: string; value: number; onChange: (value: number) => void }> = ({ label, value, onChange }) => {
  const s = useDj();
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[10px] font-semibold uppercase text-zinc-400">
      <div className="flex flex-wrap items-center justify-between gap-1"><span>{label}</span>
        <div className="flex items-center gap-1"><span className="tabular-nums text-zinc-200">{value > 0 ? '+' : ''}{value} dB</span>
          <button type="button" onClick={() => onChange(0)} className="size-7 rounded border border-white/10 text-zinc-400 hover:bg-white/10 hover:text-white" title={s.resetEq(label)} aria-label={s.resetEq(label)}>↺</button>
        </div>
      </div>
      <input className={slider} type="range" min="-18" max="12" step="1" value={value} onChange={event => onChange(Number(event.target.value))}
        onDoubleClick={() => onChange(0)} aria-label={s.eq(label)} />
    </div>
  );
};;

const DjDeckPanel: React.FC<{
  mixer: DjMixer; index: DeckIndex; library: Song[]; onSelect: (song: Song) => void;
  onLoad: (index: DeckIndex, song: Song) => void; onTap: (index: DeckIndex) => void;
  separation: DjSeparationStatus | null;
  installingEngine: DjSeparationEngine | null;
  actionBusy: boolean;
  requestedTrackUnavailable?: boolean;
  libraryOpen: boolean;
  stemError: DjStemError | null;
  onInstall: (engine: DjSeparationEngine) => void;
  onSeparate: (index: DeckIndex, engine: DjSeparationEngine) => void;
  onCancel: (songId: string) => void;
}> = ({ mixer, index, library, onSelect, onLoad, onTap, separation, installingEngine, actionBusy, requestedTrackUnavailable, libraryOpen, stemError, onInstall, onSeparate, onCancel }) => {
  const s = useDj();
  const { t } = useI18n();
  const deck = mixer.decks[index];
  const state: DjDeckSnapshot = deck.state;
  const side = index === 0 ? 'A' : 'B';
  const color = index === 0 ? '#2a9cff' : '#ff416d';
  const [dropHover, setDropHover] = useState(false);
  const drag = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDropHover(false);
    const id = event.dataTransfer.getData(DJ_MIME) || event.dataTransfer.getData('text/plain');
    const song = library.find(candidate => candidate.id === id);
    if (song) onLoad(index, song);
  };
  const jumpToPercent = (event: React.MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (state.duration) deck.seek((event.clientX - box.left) / box.width * state.duration);
  };
  return (
    <section
      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropHover(true); }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropHover(false); }}
      onDrop={drag}
      className={`min-w-0 flex-1 rounded-xl border p-3 transition-colors [overflow-wrap:anywhere] lg:p-1.5 ${dropHover ? 'border-fuchsia-500 bg-fuchsia-500/10' : 'border-white/10 bg-zinc-900/80'}`}
      aria-label={s.deck(side)}
    >
      <div className="mb-3 flex flex-wrap items-center gap-3 lg:mb-1 lg:flex-nowrap">
        <span className="rounded px-2 py-1 text-sm font-black text-white" style={{ background: color }}>{side}</span>
        <div className="min-w-0 flex-1">
          <div className={`text-sm font-bold text-white ${state.song ? 'lg:truncate' : 'whitespace-normal'}`} title={state.song?.title}>
            {state.song ? state.song.title : s.dragSong(side)}
          </div>
          <div className={`text-[11px] text-zinc-400 ${state.song ? 'lg:truncate' : 'whitespace-normal'}`} title={state.song?.style}>
            {state.song ? state.song.style : libraryOpen ? s.dropHint : s.myLibrary}
          </div>
        </div>
        <span className="font-mono text-xs tabular-nums text-zinc-300">{TIME(state.time)} / {TIME(state.duration)}</span>
        <MixerMeter deck={deck} color={color} />
      </div>
      {requestedTrackUnavailable && <div className="mb-3">
        <ErrorNote compact text={`${s.deck(side)}: ${t('songNotAvailable')}`} />
      </div>}
      <div onClick={jumpToPercent} role="slider" tabIndex={0} aria-label={s.seekDeck(side)}
        aria-valuemin={0} aria-valuemax={Math.max(1, state.duration)} aria-valuenow={Math.min(state.time, state.duration || 1)}
        onKeyDown={event => {
          if (event.key === 'ArrowRight') deck.seek(state.time + 5);
          if (event.key === 'ArrowLeft') deck.seek(state.time - 5);
        }}
        className="mt-2 h-2 w-full cursor-pointer overflow-hidden rounded-full bg-zinc-700 lg:mt-1">
        <div className="h-full rounded-full" style={{ width: pct(state.duration ? state.time / state.duration : 0), background: color }} />
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-2 lg:mt-1 lg:[&>button]:min-h-[var(--transport-height)]">
        <button type="button" disabled={!state.song} onClick={() => deck.toggle()} className={`${button} flex items-center gap-1.5 bg-white/10 px-4`}>
          {state.playing ? <Pause size={16} /> : <Play size={16} />} {state.playing ? s.pause : s.play}
        </button>
        <button type="button" disabled={!state.song} onClick={() => deck.cue()} className={button}><SkipBack size={14} className="inline" /> {s.cue}</button>
        <button type="button" disabled={!state.song} onClick={() => deck.setCue()} className={button}>{s.setCue}</button>
        <button type="button" disabled={!state.song} onClick={() => { if (!mixer.sync(index)) onTap(index); }} className={button} title={s.syncHint}>{s.sync}</button>
        <button type="button" disabled={!state.song} onClick={() => deck.seek(0)} className={button} title={s.backToStart} aria-label={s.backToStart}><RotateCcw size={14} /></button>
      </div>
      <div className="mt-2 grid min-w-0 grid-cols-1 gap-2 lg:mt-1 lg:grid-cols-[minmax(0,1fr)_minmax(128px,23%)] lg:gap-1">
      <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-white/5 bg-black/20 p-2 lg:grid lg:grid-cols-[minmax(0,1fr)_158px_minmax(122px,25%)] lg:gap-1 lg:p-1">
        <JogWheel deck={deck} side={side} color={color} />
        <DjPitchFader deck={deck} side={side} color={color} />
        <div className="flex min-w-[118px] max-w-[160px] flex-1 flex-col justify-center gap-4 lg:max-w-none lg:gap-1">
          <div className="flex flex-col gap-2 rounded-md border border-white/10 bg-black/25 p-2 lg:gap-1 lg:p-1">
            <span className="text-[10px] font-bold tracking-wider text-zinc-400">{s.beatControl}</span>
            <span className="font-mono text-xs tabular-nums text-zinc-200">{s.originalBpm(state.bpm?.toFixed(1) ?? '—')}</span>
            <button className={`${button} lg:px-1`} type="button" onClick={() => onTap(index)}>{s.tapBpm}</button>
            <span className="text-[10px] leading-4 text-zinc-500">{s.semitones(semitonesFromPlaybackRate(state.rate).toFixed(1))}</span>
          </div>
          <div className="rounded-md border border-white/10 bg-black/25 p-2 lg:p-1">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px] font-semibold text-zinc-400">
              <span>{s.deckGain}</span>
              <button type="button" className="min-h-7 px-1 text-sky-300 hover:text-white" onClick={() => mixer.gain(index, 1)}>{s.reset}</button>
            </div>
            <input className={slider} type="range" min="0" max="1.5" step="0.01" value={state.level}
              onChange={event => mixer.gain(index, Number(event.target.value))} aria-label={s.gainOf(side)} />
          </div>
        </div>
      </div>
      <div className="grid min-w-0 grid-cols-1 content-center gap-2 rounded-lg bg-black/30 p-2 lg:gap-1 lg:p-1 [&>label>span]:flex-wrap [&>label_button]:min-h-7">
        <EqSlider label={s.low} value={state.eq[0]} onChange={value => deck.equalizer(0, value)} />
        <EqSlider label={s.mid} value={state.eq[1]} onChange={value => deck.equalizer(1, value)} />
        <EqSlider label={s.high} value={state.eq[2]} onChange={value => deck.equalizer(2, value)} />
        <label className="text-[10px] text-zinc-400"><span className="flex justify-between">{s.filter} · {Math.round(state.filter * 100)} <button type="button" className="text-sky-300 hover:text-white" onClick={() => deck.filter(0)}>{s.reset}</button></span>
          <input className={slider} type="range" min="-1" max="1" step="0.01" value={state.filter}
            onChange={event => deck.filter(Number(event.target.value))} onDoubleClick={() => deck.filter(0)} aria-label={s.filterOf(side)} />
        </label>
        <label className="text-[10px] text-zinc-400"><span className="flex justify-between">{s.echo} · {pct(state.echo)} <button type="button" className="text-sky-300 hover:text-white" onClick={() => deck.echo(0)}>{s.reset}</button></span>
          <input className={slider} type="range" min="0" max="1" step="0.01" value={state.echo}
            onChange={event => deck.echo(Number(event.target.value))} onDoubleClick={() => deck.echo(0)} aria-label={s.echoOf(side)} />
        </label>
      </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 lg:mt-1 lg:[&>button]:min-h-[var(--transport-height)]">
        <span className="mr-1 text-[10px] font-semibold text-zinc-500">{s.hotCues}</span>
        {state.hotCues.map((time, cue) => (
          <button key={cue} type="button" disabled={!state.song}
            onClick={event => event.shiftKey || time === null ? deck.setHotCue(cue) : deck.hotCue(cue)}
            onContextMenu={event => { event.preventDefault(); deck.setHotCue(cue); }}
            title={s.hotCueHint}
            className={`${button} ${time !== null ? 'border-fuchsia-500/40 bg-fuchsia-500/20' : ''}`}>
            {cue + 1}
          </button>
        ))}
        <span className="ml-auto text-[10px] text-zinc-500">{s.shiftToSet}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 lg:mt-1 lg:[&>button]:min-h-[var(--transport-height)]">
        <span className="text-[10px] font-semibold text-zinc-500">{s.loop}</span>
        <button className={button} type="button" disabled={!state.song} onClick={() => deck.setLoopIn()}>{s.loopIn} {TIME(state.loopIn)}</button>
        <button className={button} type="button" disabled={!state.song} onClick={() => deck.setLoopOut()}>{s.loopOut} {TIME(state.loopOut)}</button>
        <button className={`${button} ${state.looping ? 'border-fuchsia-500 bg-fuchsia-500/20' : ''}`} type="button"
          disabled={!state.song} onClick={() => deck.toggleLoop()}><Repeat size={13} className="inline" /> {state.looping ? s.on : s.off}</button>
        {state.song && <button className="ml-auto text-xs text-zinc-400 underline hover:text-white" type="button" onClick={() => onSelect(state.song!)}>{s.trackDetails}</button>}
      </div>
      <div className={`[&>div]:mt-1 [&>div]:p-1 [&_button]:px-1.5 [&_[role=group]]:flex-wrap [&_[role=group]>div]:min-w-[120px]
        lg:[&>div>div:first-child]:mb-1 lg:[&>div>.border-t]:mt-1 lg:[&>div>.border-t]:gap-1 lg:[&>div>.border-t]:pt-1
        ${state.stems.length > 0 ? 'lg:max-h-[var(--stem-panel-max-height)] lg:overflow-y-auto lg:overscroll-contain lg:[&>div>.grid]:gap-1' : ''}`}>
        <DjStemControls deck={deck} side={side} separation={separation} installing={installingEngine}
          actionBusy={actionBusy} error={stemError} onInstall={onInstall} onSeparate={engine => onSeparate(index, engine)} onCancel={onCancel} />
      </div>
      {state.error && <p role="alert" className="mt-2 rounded-md bg-rose-500/10 p-2 text-xs text-rose-300">{state.error}</p>}
    </section>
  );
};

/**
 * The library browser intentionally uses YuE2's own playlists, albums and stem
 * records. No separate file database, third-party DJ installer or song cap.
 */
export const DjMode: React.FC<{
  library: Song[];
  playlists: Playlist[];
  initialSong: Song | null;
  onClose: () => void;
}> = ({ library, playlists, initialSong, onClose }) => {
  const s = useDj();
  const [revision, setRevision] = useState(0);
  const [mixer, setMixer] = useState<DjMixer | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const workspace = useRef<HTMLDivElement>(null);
  const libraryScrollTop = useRef<number | null>(null);
  const [source, setSource] = useState<BrowserSource>('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Song | null>(initialSong);
  const selectionRevision = useRef(0);
  const [unavailableDecks, setUnavailableDecks] = useState<Partial<Record<DeckIndex, boolean>>>({});
  const [expandedStems, setExpandedStems] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [exitPrompt, setExitPrompt] = useState(false);
  const [taps, setTaps] = useState<Record<number, number[]>>({});
  const [separation, setSeparation] = useState<DjSeparationStatus | null>(null);
  const [separationBusy, setSeparationBusy] = useState(false);
  const [installingEngine, setInstallingEngine] = useState<DjSeparationEngine | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ action: SeparationAction; detail: string } | null>(null);
  const [replaceAsk, setReplaceAsk] = useState<Extract<SeparationAction, { kind: 'separate' }> | null>(null);
  const [stemLoadErrors, setStemLoadErrors] = useState<Partial<Record<DeckIndex, StemLoadError | null>>>({});
  const pendingMix = useRef<Blob | null>(null);
  const finishing = useRef(false);
  const separationBusyRef = useRef(false);
  const installingRef = useRef<DjSeparationEngine | null>(null);
  const observedRun = useRef('');
  const startedHere = useRef<{ songId: string; engine: DjSeparationEngine } | null>(null);
  const statusRequest = useRef(0);
  const stemLoads = useRef<Partial<Record<DeckIndex, StemLoad>>>({});
  const nativeStemChecks = useRef<Partial<Record<DeckIndex, AbortController>>>({});
  const entry = useRef<DjEntry | null>(null);
  const temporaryStems = useRef([false, false]);
  const tick = useRef<() => void>(() => {});
  const leaveFromKeyboard = useRef<() => void>(() => {});
  tick.current = () => setRevision(value => value + 1);

  const libraryPlayable = useMemo(() => library.filter(song => song.audioUrl && !song.isGenerating && song.stage !== 'failed' && song.stage !== 'cancelled'), [library]);
  const latestLibrary = useRef({ library, libraryPlayable });
  useLayoutEffect(() => {
    latestLibrary.current = { library, libraryPlayable };
  }, [library, libraryPlayable]);

  const toggleLibrary = () => {
    if (libraryOpen && window.innerWidth < 1024 && workspace.current) {
      libraryScrollTop.current = workspace.current.scrollTop;
    }
    setLibraryOpen(open => !open);
  };

  useLayoutEffect(() => {
    if (!libraryOpen || libraryScrollTop.current === null) return;
    if (window.innerWidth < 1024 && workspace.current) {
      workspace.current.scrollTop = libraryScrollTop.current;
    }
    libraryScrollTop.current = null;
  }, [libraryOpen]);

  const selectSong = (song: Song) => {
    ++selectionRevision.current;
    setSelected(song);
  };

  const attachStems = useCallback(async function lookup(deck: DjDeck, index: DeckIndex, songId: string) {
    const load: StemLoad = {};
    stemLoads.current[index] = load;
    const current = () => stemLoads.current[index] === load && deck.state.song?.id === songId;
    setStemLoadErrors(errors => errors[index] ? { ...errors, [index]: null } : errors);
    try {
      const names = await readDjNativeStems(songId);
      load.applyInitial = () => {
        delete load.applyInitial;
        void deck.attachNativeStems(songId, names);
      };
    } catch (problem) {
      const detail = problem instanceof Error ? problem.message : String(problem);
      const retry = () => { if (current() && !load.refresh) void lookup(deck, index, songId); };
      load.applyInitial = () => {
        if (!load.refresh) setStemLoadErrors(errors => ({ ...errors, [index]: { songId, detail, retry } }));
      };
    }
    // A completed run has priority only if its files actually validate.
    if (current() && (!load.refresh || load.refresh.failed)) load.applyInitial();
  }, []);

  const refreshDeckStems = useCallback(async function verify(
    deck: DjDeck, index: DeckIndex, load: StemLoad, run: NonNullable<DjSeparationStatus['run']>,
    activate: boolean,
  ) {
    const songId = run.song_id;
    const request = { failed: false };
    load.refresh = request;
    const current = () => stemLoads.current[index] === load && load.refresh === request && deck.state.song?.id === songId;
    setStemLoadErrors(errors => errors[index] ? { ...errors, [index]: null } : errors);
    try {
      const pending = deck.attachNativeStems(songId, run.stems, true, run.started_ms);
      if (activate) deck.stemPreset('all', 'automatic');
      const outcome = await pending;
      if (!current()) return;
      if (outcome === 'attached') {
        stemLoads.current[index] = {};
      } else if (outcome === 'stale') {
        delete load.refresh;
        load.applyInitial?.();
      }
    } catch (problem) {
      if (!current()) return;
      request.failed = true;
      load.applyInitial?.();
      const detail = problem instanceof Error ? problem.message : String(problem);
      const retry = () => { if (current()) void verify(deck, index, load, run, false); };
      setStemLoadErrors(errors => ({ ...errors, [index]: { songId, detail, retry } }));
    }
  }, []);

  const loadDeck = (target: DjMixer, index: DeckIndex, song: Song, tracks: Song[],
    { updateSelection = true, seconds = 0, nativeStem = false }: { updateSelection?: boolean; seconds?: number; nativeStem?: boolean } = {},
  ) => {
    nativeStemChecks.current[index]?.abort();
    delete nativeStemChecks.current[index];
    const deck = target.decks[index];
    deck.load(song, tracks);
    if (deck.state.song === song) {
      temporaryStems.current[index] = nativeStem;
      if (seconds > 0) {
        try { deck.seek(seconds); } catch { /* some media cannot seek before metadata is available */ }
      }
    }
    setUnavailableDecks(decks => decks[index] ? { ...decks, [index]: false } : decks);
    if (updateSelection) selectSong(song);
    if (stemOf(song) === null) void attachStems(deck, index, song.id);
    else delete stemLoads.current[index];
  };

  const identifyTrack = (songId: string) => {
    const inLibrary = library.some(candidate => candidate.id === songId);
    // The player identifies its temporary native stems as sourceId#stem.
    const separator = songId.lastIndexOf('#');
    const isNativeStem = !inLibrary && separator > 0 && separator < songId.length - 1;
    return { inLibrary, separator, isNativeStem };
  };

  const requestDeckLoad = (target: DjMixer, index: DeckIndex, songId: string,
    { directSong, resume }: { directSong?: Song; resume?: DjDeckResume } = {},
  ) => {
    const { inLibrary, separator, isNativeStem } = identifyTrack(songId);
    const song = libraryPlayable.find(candidate => candidate.id === songId)
      ?? (!inLibrary && !isNativeStem ? directSong : undefined);
    if (song) {
      loadDeck(target, index, song, libraryPlayable, { updateSelection: !resume, seconds: resume?.seconds });
      return;
    }
    nativeStemChecks.current[index]?.abort();
    delete nativeStemChecks.current[index];
    const sourceId = songId.slice(0, separator);
    const sources = resume ? libraryPlayable : library;
    // A deleted library stem must not come back as a temporary stem with the same ID.
    if (!isNativeStem || (resume && !resume.nativeStem) || !sources.some(candidate => candidate.id === sourceId)) {
      if (!resume) setUnavailableDecks(decks => ({ ...decks, [index]: true }));
      return;
    }
    const stem = songId.slice(separator + 1);
    const audioUrl = apiUrl(`/v1/library/songs/${encodeURIComponent(sourceId)}/stems/${encodeURIComponent(stem)}`);
    const check = new AbortController();
    const selectionAtRequest = selectionRevision.current;
    nativeStemChecks.current[index] = check;
    void fetch(audioUrl, { method: 'HEAD', cache: 'no-store', signal: check.signal })
      .then(response => response.ok, () => false)
      .then(available => {
        if (check.signal.aborted || nativeStemChecks.current[index] !== check) return;
        delete nativeStemChecks.current[index];
        const latest = latestLibrary.current;
        const currentSources = resume ? latest.libraryPlayable : latest.library;
        const source = currentSources.find(candidate => candidate.id === sourceId);
        if (resume) {
          const savedStem = latest.library.find(candidate => candidate.id === songId);
          if (savedStem) {
            if (latest.libraryPlayable.includes(savedStem)) {
              loadDeck(target, index, savedStem, latest.libraryPlayable, { updateSelection: false, seconds: resume.seconds });
            }
            return;
          }
        }
        if (!available || !source) {
          if (!resume) setUnavailableDecks(decks => ({ ...decks, [index]: true }));
          return;
        }
        const nativeStem: Song = {
          ...source,
          id: songId,
          title: `${source.title} · ${stem}`,
          audioUrl,
          derived: { from: sourceId, fromTitle: source.title, tool: 'stems', settings: { stem } },
        };
        loadDeck(target, index, nativeStem, latest.libraryPlayable, {
          updateSelection: !resume && selectionRevision.current === selectionAtRequest,
          seconds: resume?.seconds,
          nativeStem: true,
        });
      });
  };

  const applyDjLoad = useEffectEvent((target: DjMixer, { load, A, B }: DjEntry) => {
    if (!load && !A && !B) {
      if (initialSong?.audioUrl) {
        loadDeck(target, 0, initialSong, library, { nativeStem: identifyTrack(initialSong.id).isNativeStem });
      }
      return;
    }
    if (load) requestDeckLoad(target, load.deck === 'A' ? 0 : 1, load.songId);
    if (A && load?.deck !== 'A') requestDeckLoad(target, 0, A.songId, { resume: A });
    if (B && load?.deck !== 'B') requestDeckLoad(target, 1, B.songId, { resume: B });
  });

  useEffect(() => {
    const created = new DjMixer(() => tick.current());
    setMixer(created);
    // StrictMode replays setup: both mixers must see the same menu request and
    // the same snapshot, including an ordinary entry with no menu request.
    if (!entry.current) {
      entry.current = { load: takeDjLoad(), A: previousDjDeck('A'), B: previousDjDeck('B') };
    }
    applyDjLoad(created, entry.current);
    const unsubscribeLoad = onDjLoad(() => {
      const load = takeDjLoad();
      if (load) applyDjLoad(created, { load });
    });
    const unsubscribeMode = onDjMode(active => {
      if (active) return;
      const snapshot = (index: DeckIndex): DjDeckResume | undefined => {
        const { song, time, error } = created.decks[index].state;
        if (!song?.audioUrl || error) return undefined;
        return { songId: song.id, seconds: Number.isFinite(time) ? Math.max(time, 0) : 0, nativeStem: temporaryStems.current[index] };
      };
      // Capture on a real exit, not the setup/cleanup replay in StrictMode.
      rememberDjDecks({ A: snapshot(0), B: snapshot(1) });
    });
    return () => {
      unsubscribeLoad();
      unsubscribeMode();
      nativeStemChecks.current[0]?.abort();
      nativeStemChecks.current[1]?.abort();
      stemLoads.current = {};
      created.dispose();
    };
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        void leaveFromKeyboard.current();
      }
      if (!(event.altKey && (event.key === '1' || event.key === '2'))) return;
      event.preventDefault();
      mixer?.decks[event.key === '1' ? 0 : 1].toggle();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [mixer, onClose]);

  const refreshSeparation = useCallback(async () => {
    if (!mixer) return;
    const request = ++statusRequest.current;
    try {
      const status = await readDjSeparationStatus();
      if (statusRequest.current !== request) return;
      setSeparation(status);
      const installing = installingRef.current;
      if (installing && djEngineReady(status, installing)) {
        installingRef.current = null;
        setInstallingEngine(null);
      } else if (installing && status.download?.scope === 'separation' && status.download.done && status.download.error) {
        installingRef.current = null;
        setInstallingEngine(null);
        setActionError({ action: { kind: 'install', engine: installing }, detail: s.engineDownloadFailed(status.download.error) });
      }
      const run = status.run;
      if (run?.done && !run.error && !run.code && run.stems?.length) {
        const signature = run.song_id + ':' + run.started_ms;
        if (observedRun.current !== signature) {
          observedRun.current = signature;
          const activate = startedHere.current?.songId === run.song_id;
          startedHere.current = null;
          for (const index of [0, 1] as const) {
            const deck = mixer.decks[index];
            const load = stemLoads.current[index];
            if (!load || deck.state.song?.id !== run.song_id) continue;
            void refreshDeckStems(deck, index, load, run, activate);
          }
          window.dispatchEvent(new Event('yue:library-changed'));
        }
      }
      setStatusError(null);
    } catch (problem) {
      if (statusRequest.current === request) {
        setStatusError(problem instanceof Error ? problem.message : String(problem));
      }
    }
  }, [mixer, refreshDeckStems, s.engineDownloadFailed]);

  useEffect(() => {
    if (!mixer) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      await refreshSeparation();
      if (active) timer = window.setTimeout(() => { void poll(); }, 1500);
    };
    void poll();
    return () => {
      active = false;
      ++statusRequest.current;
      window.clearTimeout(timer);
    };
  }, [mixer, refreshSeparation]);

  const idsInCollections = useMemo(() => new Set(playlists.flatMap(list => list.songIds || [])), [playlists]);
  const visibleSongs = useMemo(() => {
    const collection = source.startsWith('collection:') ? playlists.find(list => list.id === source.slice('collection:'.length)) : null;
    const ordered = collection ? new Map((collection.songIds || []).map((id, index) => [id, index])) : null;
    const text = search.trim().toLowerCase();
    return libraryPlayable.filter(song => {
      if (source === 'all' && stemOf(song) !== null) return false;
      if (source === 'unassigned' && (idsInCollections.has(song.id) || stemOf(song) !== null)) return false;
      if (source === 'liked' && !song.liked) return false;
      if (source === 'stems' && stemOf(song) === null) return false;
      if (collection && !collection.songIds?.includes(song.id)) return false;
      return !text || `${song.title} ${song.style}`.toLowerCase().includes(text);
    }).sort((a, b) => ordered
      ? (ordered.get(a.id) ?? 0) - (ordered.get(b.id) ?? 0)
      : b.createdAt.getTime() - a.createdAt.getTime());
  }, [libraryPlayable, source, idsInCollections, playlists, search]);

  const stemsOf = useMemo(() => {
    const map = new Map<string, Song[]>();
    for (const song of libraryPlayable) {
      if (!song.derived?.from || stemOf(song) === null) continue;
      map.set(song.derived.from, [...(map.get(song.derived.from) ?? []), song]);
    }
    return map;
  }, [libraryPlayable]);

  const load = (index: DeckIndex, song: Song) => {
    if (mixer) requestDeckLoad(mixer, index, song.id, { directSong: song });
  };

  const loadFromRow = (event: React.KeyboardEvent<HTMLDivElement>, song: Song) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) load(event.altKey ? 1 : 0, song);
  };

  const runSeparationAction = async (action: SeparationAction) => {
    if (!mixer || separationBusyRef.current || installingRef.current) return;
    separationBusyRef.current = true;
    setSeparationBusy(true);
    setActionError(null);
    try {
      if (action.kind === 'install') {
        installingRef.current = action.engine;
        setInstallingEngine(action.engine);
        await installDjSeparationEngine(action.engine);
      } else if (action.kind === 'separate') {
        const { index, songId, engine } = action;
        const deck = mixer.decks[index];
        if (deck.state.song?.id !== songId) return;
        if (!djEngineReady(separation, engine)) throw new Error(s.engineNotInstalled);
        const existing = await readDjNativeStems(songId);
        if (deck.state.song?.id !== songId) return;
        if ((existing.length || deck.state.stems.length) && !action.replaceConfirmed) {
          setReplaceAsk(action);
          return;
        }
        await startDjSeparation(songId, engine);
        startedHere.current = { songId, engine };
      } else {
        await cancelDjSeparation(action.songId);
        if (startedHere.current?.songId === action.songId) startedHere.current = null;
      }
      await refreshSeparation();
    } catch (problem) {
      if (action.kind === 'install') {
        installingRef.current = null;
        setInstallingEngine(null);
      }
      setActionError({ action, detail: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      separationBusyRef.current = false;
      setSeparationBusy(false);
    }
  };

  const separate = (index: DeckIndex, engine: DjSeparationEngine) => {
    const song = mixer?.decks[index].state.song;
    if (!song || stemOf(song) !== null) return;
    void runSeparationAction({ kind: 'separate', index, songId: song.id, engine });
  };
  const install = (engine: DjSeparationEngine) => { void runSeparationAction({ kind: 'install', engine }); };
  const cancel = (songId: string) => { void runSeparationAction({ kind: 'cancel', songId }); };

  const firstLoaded = mixer?.decks[0].state.song ? 0 : 1;
  const stemErrorFor = (index: DeckIndex): DjStemError | null => {
    const deck = mixer?.decks[index];
    const songId = deck?.state.song?.id;
    if (!deck || !songId) return null;
    if (actionError) {
      const { action, detail } = actionError;
      if (action.kind === 'install' ? index === firstLoaded : action.songId === songId) {
        return {
          detail,
          retry: () => { void runSeparationAction(action.kind === 'separate' ? { ...action, index } : action); },
          disabled: separationBusy || installingEngine !== null,
        };
      }
    }
    const loadError = stemLoadErrors[index];
    if (loadError?.songId === songId) {
      return loadError;
    }
    if (statusError && index === firstLoaded) {
      return { detail: statusError, retry: () => { void refreshSeparation(); } };
    }
    const run = separation?.run;
    if (separation && run?.done && run.song_id === songId && run.code !== 'cancelled' && (run.error || run.code)) {
      const engine = startedHere.current?.songId === songId ? startedHere.current.engine : separation.engine;
      const detail = run.code && run.error ? `[${run.code}] ${run.error}` : String(run.error || run.code);
      return { detail, retry: () => separate(index, engine), disabled: separationBusy || installingEngine !== null };
    }
    return null;
  };
  const tap = (index: DeckIndex) => {
    if (!mixer) return;
    const now = performance.now();
    const times = (taps[index] ?? []).filter(time => now - time < 3000).concat(now).slice(-8);
    setTaps(old => ({ ...old, [index]: times }));
    if (times.length >= 2) {
      const intervals = times.slice(1).map((time, i) => time - times[i]);
      const average = intervals.reduce((total, ms) => total + ms, 0) / intervals.length;
      mixer.decks[index].state.bpm = Math.round(60000 / average * 10) / 10;
      tick.current();
    }
  };
  const toggleStems = (id: string) => setExpandedStems(old => {
    const next = new Set(old);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const saveMix = async () => {
    if (!mixer || finishing.current) return false;
    finishing.current = true;
    setError(null);
    try {
      if (mixer.recording) pendingMix.current = await mixer.stopRecording();
      const blob = pendingMix.current;
      if (blob) {
        const extension = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
        const outcome = await saveFile(`YuE2-DJ-mix-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`, { blob });
        if (outcome === 'cancelled') return false;
        if (outcome === 'failed') {
          setError(s.mixNotSaved);
          return false;
        }
        pendingMix.current = null;
      }
      return true;
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      return false;
    } finally {
      finishing.current = false;
      tick.current();
    }
  };
  const leave = () => {
    if (finishing.current) return;
    if (mixer?.recording || pendingMix.current) setExitPrompt(true);
    else onClose();
  };
  const closeExitPrompt = () => {
    if (!finishing.current) setExitPrompt(false);
  };
  leaveFromKeyboard.current = exitPrompt ? closeExitPrompt : leave;
  const record = async () => {
    if (!mixer || finishing.current) return;
    setError(null);
    if (mixer.recording || pendingMix.current) {
      await saveMix();
      return;
    }
    try {
      await mixer.startRecording();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };
  const navigateButton = (key: BrowserSource, label: string, count?: number) => (
    <button type="button" key={key} onClick={() => setSource(key)}
      className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs transition ${source === key ? 'bg-fuchsia-500/20 text-white' : 'text-zinc-400 hover:bg-white/10 hover:text-white'}`}>
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="text-[10px] tabular-nums opacity-70">{count}</span>}
    </button>
  );
  // revision drives React re-renders from Web Audio and HTMLMediaElement events.
  void revision;
  return (
    <div className="dark fixed inset-0 z-80 flex flex-col overflow-hidden bg-[#0b0c10] text-zinc-200" data-testid="dj-mode">
      <div className="contents" inert={exitPrompt}>
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#17181d] px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3 [overflow-wrap:anywhere]"><div className="rounded bg-red-600 px-2 py-1 text-base font-black italic text-white">YuE2 DJ</div>
          <span className="text-xs text-zinc-400">{s.subtitle}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          <button type="button" className={`${button} flex items-center gap-2`}
            aria-expanded={libraryOpen} aria-controls="dj-library" onClick={toggleLibrary}>
            <FolderOpen size={15} aria-hidden /> {s.myLibrary}
          </button>
          <button type="button" className={`${button} flex items-center gap-2 ${mixer?.recording ? 'border-red-400 bg-red-500/20 text-red-300' : ''}`}
            onClick={() => void record()} disabled={!mixer}><Circle size={13} fill={mixer?.recording ? 'currentColor' : 'none'} />{mixer?.recording ? s.stopAndSave : pendingMix.current ? s.saveRecording : s.recordMix}</button>
          <button className={`${button} flex items-center gap-1.5`} type="button" onClick={leave}><X size={16} /> {s.backToStudio}</button>
        </div>
      </header>
      {replaceAsk && (
        <Dialog title={s.stems} closeLabel={s.cancel} onClose={() => setReplaceAsk(null)}>
          <p className="px-5 py-4 text-sm text-zinc-700 dark:text-zinc-200">{s.replaceStems}</p>
          <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-3 dark:border-white/10">
            <SecondaryButton onClick={() => setReplaceAsk(null)}>{s.cancel}</SecondaryButton>
            <PrimaryButton onClick={() => {
              const confirmed = { ...replaceAsk, replaceConfirmed: true };
              setReplaceAsk(null);
              void runSeparationAction(confirmed);
            }}>{s.replace}</PrimaryButton>
          </div>
        </Dialog>
      )}
      {error && <p role="alert" className="bg-rose-900/30 px-4 py-1.5 text-xs text-rose-200">{error}</p>}
      <div ref={workspace} className="min-h-0 flex-1 overflow-y-auto lg:overflow-hidden">
        {mixer ? (
          <div className="mx-auto flex max-w-[2200px] flex-col gap-2 px-3 py-2 lg:h-full lg:min-h-0 lg:gap-1 lg:py-1">
            <DjDeckRack libraryOpen={libraryOpen}>
              <DjDeckPanel mixer={mixer} index={0} library={libraryPlayable} onSelect={selectSong} onLoad={load} onTap={tap}
                separation={separation} installingEngine={installingEngine} actionBusy={separationBusy} stemError={stemErrorFor(0)}
                libraryOpen={libraryOpen} requestedTrackUnavailable={unavailableDecks[0]}
                onInstall={install} onSeparate={separate} onCancel={cancel} />
              <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-center gap-5 rounded-xl border border-white/10 bg-zinc-900 p-2 md:max-lg:order-last md:max-lg:col-span-2 lg:w-20 lg:flex-col lg:flex-nowrap lg:px-1 lg:py-0 lg:[&>button]:px-1">
                <Headphones className="text-zinc-400" size={24} aria-hidden />
                <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-400">{s.mix}</span>
                <div className="h-1 w-24 rounded-full bg-linear-to-r from-blue-500 via-fuchsia-500 to-rose-500 lg:h-32 lg:w-1 lg:bg-linear-to-b" aria-hidden />
                <button type="button" className={button} onClick={() => mixer.setCrossfade(0.5)}>{s.center}</button>
              </div>
              <DjDeckPanel mixer={mixer} index={1} library={libraryPlayable} onSelect={selectSong} onLoad={load} onTap={tap}
                separation={separation} installingEngine={installingEngine} actionBusy={separationBusy} stemError={stemErrorFor(1)}
                libraryOpen={libraryOpen} requestedTrackUnavailable={unavailableDecks[1]}
                onInstall={install} onSeparate={separate} onCancel={cancel} />
            </DjDeckRack>
            <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 rounded-lg border border-white/10 bg-[#202126] px-3 py-1.5">
              <span className="font-black text-blue-400">A</span>
              <button type="button" className={button} onClick={() => mixer.setCrossfade(0)}>{s.cutA}</button>
              <input className="h-2 min-w-[170px] max-w-[650px] flex-1 cursor-pointer accent-fuchsia-500" type="range" min="0" max="1" step="0.001"
                value={mixer.getCrossfade()} onChange={event => mixer.setCrossfade(Number(event.target.value))}
                aria-label={s.crossfader} onDoubleClick={() => mixer.setCrossfade(0.5)} />
              <button type="button" className={button} onClick={() => mixer.setCrossfade(1)}>{s.cutB}</button>
              <span className="font-black text-rose-400">B</span>
              <span className="text-xs text-zinc-400">{Math.round((1 - mixer.getCrossfade()) * 100)}% / {Math.round(mixer.getCrossfade() * 100)}%</span>
            </div>
            <div id="dj-library" hidden={!libraryOpen} inert={!libraryOpen}
              className={libraryOpen ? 'grid min-h-[300px] grid-cols-1 gap-2 lg:min-h-[min(180px,20vh)] lg:flex-1 lg:grid-cols-[185px_minmax(0,1fr)_245px] [&>*]:lg:min-h-0' : 'hidden'}>
              <nav className="min-h-0 overflow-y-auto rounded-xl border border-white/10 bg-[#17181d] p-2" aria-label={s.folders}>
                <div className="mb-2 flex items-center gap-2 px-2 text-xs font-bold text-white"><FolderOpen size={14} /> {s.myLibrary}</div>
                {navigateButton('all', s.allSongs, libraryPlayable.filter(song => stemOf(song) === null).length)}
                {navigateButton('unassigned', s.notInCollection)}
                {navigateButton('liked', s.liked)}
                {navigateButton('stems', s.allStems)}
                <div className="my-2 border-t border-white/10" />
                <div className="px-2 py-1 text-[10px] font-bold uppercase text-zinc-500">{s.playlists}</div>
                {playlists.filter(list => list.kind !== 'album').map(list => navigateButton(`collection:${list.id}`, list.name, list.songIds?.length))}
                <div className="my-2 border-t border-white/10" />
                <div className="px-2 py-1 text-[10px] font-bold uppercase text-zinc-500">{s.albums}</div>
                {playlists.filter(list => list.kind === 'album').map(list => navigateButton(`collection:${list.id}`, list.name, list.songIds?.length))}
              </nav>
              <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-white/10 bg-[#17181d]" aria-label={s.browser}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 p-2.5">
                  <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-zinc-400">
                    <Search size={14} />
                    <input className="w-full bg-transparent text-xs text-white outline-none placeholder:text-zinc-500"
                      value={search} onChange={event => setSearch(event.target.value)} placeholder={s.search} aria-label={s.searchLabel} />
                  </label>
                  <span className="text-xs text-zinc-400">{s.tracks(visibleSongs.length)}</span>
                </div>
                <div className="max-h-[390px] min-h-0 flex-1 overflow-y-auto lg:max-h-none">
                  {visibleSongs.length === 0 && <p className="p-6 text-center text-sm text-zinc-400">{s.noTracks}</p>}
                  {visibleSongs.map(song => {
                    const stems = stemsOf.get(song.id) ?? [];
                    const active = selected?.id === song.id;
                    return (
                      <React.Fragment key={song.id}>
                        <div draggable tabIndex={0} role="group" aria-label={song.title} aria-keyshortcuts="Enter Alt+Enter"
                          onDragStart={event => {
                            event.dataTransfer.setData(DJ_MIME, song.id);
                            event.dataTransfer.setData('text/plain', song.id);
                            event.dataTransfer.effectAllowed = 'copy';
                          }}
                          onClick={() => selectSong(song)}
                          onDoubleClick={() => load(0, song)}
                          onKeyDown={event => loadFromRow(event, song)}
                          className={`group flex cursor-grab items-center gap-2 border-b border-white/5 px-2 py-1.5 transition hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pink-400 ${active ? 'bg-fuchsia-500/10' : ''}`}>
                          <img className="h-10 w-10 shrink-0 rounded object-cover" src={trackCoverUrl(song)} alt="" loading="lazy" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-bold text-white">{song.title}</div>
                            <div className="truncate text-[10px] text-zinc-400">{song.style || 'Ultimate Music Studio'}</div>
                          </div>
                          <span className="hidden w-14 shrink-0 text-right font-mono text-[11px] text-zinc-400 sm:block">{song.bpm ? `${song.bpm} BPM` : ''}</span>
                          <span className="hidden w-12 shrink-0 text-right font-mono text-[11px] text-zinc-400 sm:block">{song.duration}</span>
                          {stems.length > 0 && <SecondaryButton onClick={event => { event.stopPropagation(); toggleStems(song.id); }}
                            title={s.showStems} aria-label={s.showStems} aria-expanded={expandedStems.has(song.id)}>
                            <AudioLines size={14} aria-hidden />
                          </SecondaryButton>}
                          <SecondaryButton tabIndex={-1} className="shrink-0" aria-label={s.loadA} onClick={event => { event.stopPropagation(); load(0, song); }}>A</SecondaryButton>
                          <SecondaryButton tabIndex={-1} className="shrink-0" aria-label={s.loadB} onClick={event => { event.stopPropagation(); load(1, song); }}>B</SecondaryButton>
                        </div>
                        {expandedStems.has(song.id) && stems.map(stem => (
                          <div key={stem.id} draggable tabIndex={0} role="group" aria-label={stem.title} aria-keyshortcuts="Enter Alt+Enter"
                            onKeyDown={event => loadFromRow(event, stem)}
                            onDragStart={event => {
                              event.dataTransfer.setData(DJ_MIME, stem.id);
                              event.dataTransfer.setData('text/plain', stem.id);
                              event.dataTransfer.effectAllowed = 'copy';
                            }}
                            className="flex items-center gap-2 border-b border-white/5 bg-black/30 py-1 pl-12 pr-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-pink-400">
                            <Waves size={13} className="text-fuchsia-400" />
                            <span className="min-w-0 flex-1 truncate">{djStemName(s, stemOf(stem)!)} · {stem.title}</span>
                            <SecondaryButton tabIndex={-1} aria-label={s.loadA} onClick={() => load(0, stem)}>A</SecondaryButton>
                            <SecondaryButton tabIndex={-1} aria-label={s.loadB} onClick={() => load(1, stem)}>B</SecondaryButton>
                          </div>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </div>
              </section>
              <aside className="min-h-0 min-w-0 overflow-y-auto rounded-xl border border-white/10 bg-[#17181d] p-3" aria-label={s.sideviewLabel}>
                <div className="mb-3 flex items-center gap-2 text-xs font-bold text-white"><ListMusic size={15} /> {s.sideview}</div>
                {selected ? <>
                  <img className="mx-auto aspect-square w-full max-w-[165px] rounded-lg object-cover" src={trackCoverUrl(selected)} alt="" />
                  <div className="mt-3 truncate text-sm font-bold text-white">{selected.title}</div>
                  <div className="mt-1 text-xs text-zinc-400">{selected.creator || 'Ultimate Music Studio'}</div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                    <dt className="text-zinc-500">{s.duration}</dt><dd className="text-right">{selected.duration}</dd>
                    <dt className="text-zinc-500">{s.bpm}</dt><dd className="text-right">{selected.bpm || '—'}</dd>
                    <dt className="text-zinc-500">{s.key}</dt><dd className="text-right">{selected.keyScale || '—'}</dd>
                    <dt className="text-zinc-500">{s.stems}</dt><dd className="text-right">{stemsOf.get(selected.id)?.length || (stemOf(selected) ? 1 : 0)}</dd>
                  </dl>
                  <div className="mt-3 max-h-24 overflow-y-auto text-[11px] leading-5 text-zinc-500">{selected.style}</div>
                  <div className="mt-3 flex gap-2">
                    <button type="button" className={`${button} flex-1`} onClick={() => load(0, selected)}>{s.loadA}</button>
                    <button type="button" className={`${button} flex-1`} onClick={() => load(1, selected)}>{s.loadB}</button>
                  </div>
                </> : <p className="text-xs text-zinc-500">{s.selectHint}</p>}
              </aside>
            </div>
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-2 py-1 text-[11px] text-zinc-500">
              <span>{s.footerFeatures}</span>
              <span>{s.footerKeys}</span>
            </footer>
          </div>
        ) : <div className="p-12 text-center text-zinc-400">{s.preparing}</div>}
      </div>
      </div>
      {exitPrompt && (
        <div className="absolute inset-0 z-10 grid place-items-center bg-black/60 p-4">
          <section role="alertdialog" aria-modal="true" aria-label={s.unsaved}
            className="w-full max-w-sm rounded-xl border border-white/15 bg-zinc-900 p-5 shadow-xl">
            <h2 className="text-base font-semibold text-white">{s.unsaved}</h2>
            {error && <p role="alert" className="mt-2 text-sm text-rose-200">{error}</p>}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus className={button} onClick={closeExitPrompt}>{s.keepMixing}</button>
              <button type="button" className={`${button} text-rose-300`} onClick={() => {
                if (finishing.current) return;
                pendingMix.current = null;
                onClose();
              }}>{s.discardExit}</button>
              <button type="button" className={button} onClick={async () => {
                if (await saveMix()) onClose();
              }}>{s.saveExit}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
