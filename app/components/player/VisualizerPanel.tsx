import { studioAdditions } from '../../i18n/studioAdditions';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isDesktop } from '../../services/externalLinks';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Check, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, ListOrdered, Lock, LockOpen, Maximize2, Minimize2, Move, Shuffle, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ensureAudioGraph, onAudioGraph, type AudioGraph } from '../../services/audioGraph';
import { onVisualizer, setVisualizer, visualizer, visualizerCommand, type VisualizerState } from '../../services/visualizerState';
import { useFloatable } from '../../services/useFloatable';
import { VisualizerView, milkdropPresetNames, SPECTRUM_LOOK_IDS } from './VisualizerView';
import { SHADER_LOOKS } from '../../services/visualizerShaders';
import { VisualizerAudioControls, type VisualizerAudioSettings } from './VisualizerAudioControls';
import { FailureNote, failureOf, type Failure } from '../kit/ErrorNote';

/**
 * The visualiser over the studio: a panel that is dragged by its title and
 * resized by its corner, goes fullscreen, or moves out into a window of its
 * own. It listens to the player after the equalizer.
 */

const SIZE_KEY = 'studio:visualizer-size';

function savedSize(): { width: number; height: number } {
  try {
    const size = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as { width: number; height: number } | null;
    if (size && size.width >= 240 && size.height >= 160) return size;
  } catch {
    // the default size
  }
  return { width: 480, height: 300 };
}

/** The panel's size, also for the agent. */
export function visualizerPanelSize(): { width: number; height: number } {
  return savedSize();
}

export function setVisualizerPanelSize(size: { width: number; height: number }): void {
  try {
    localStorage.setItem(SIZE_KEY, JSON.stringify(size));
  } catch {
    // kept for this run only
  }
  window.dispatchEvent(new CustomEvent('studio:visualizer-size'));
}

/** Opens the visualiser in its own window. */
export async function openVisualizerWindow(): Promise<void> {
  // a browser has no second window of the studio: the visualiser stays in the page
  if (!isDesktop()) {
    setVisualizer({ place: 'panel' });
    return;
  }
  const already = await WebviewWindow.getByLabel('visualizer');
  await invoke('open_visualizer_window');
  setVisualizer({ place: 'window' });
  if (already) return;
  // closed by its own frame, the window says nothing on its way out: its end is heard here
  const opened = await WebviewWindow.getByLabel('visualizer');
  if (!opened) throw new Error('The visualiser window did not open.');
  await opened.once('tauri://destroyed', () => {
    if (visualizer().place === 'window') setVisualizer({ place: 'closed', fullscreen: false });
  });
}

/** One catalogue for every rendering engine. A DOM menu works in small
 * WebView windows without relying on native select popup placement. */
export const VisualizerPresetPicker: React.FC = () => {
  const { t, language } = useI18n();
  const labels = studioAdditions[language];
  const [view, setView] = useState(visualizer);
  const [names, setNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [bounds, setBounds] = useState({ top: true, height: 240, width: 300, left: 0 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => onVisualizer(setView), []);
  useEffect(() => {
    if (!open || names.length || failure) return;
    let active = true;
    setLoading(true);
    milkdropPresetNames().then(list => { if (active) setNames(list); }).catch(() => { if (active) setFailure(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, names.length, failure]);
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const width = Math.min(340, window.innerWidth - 16);
      const left = Math.min(0, window.innerWidth - rect.left - width - 8);
      const top = below >= Math.min(240, above);
      setBounds({ top, height: Math.max(36, Math.min(400, (top ? below : above) - 42)), width, left });
    };
    measure();
    input.current?.focus({ preventScroll: true });
    window.addEventListener('resize', measure);
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => { window.removeEventListener('resize', measure); document.removeEventListener('pointerdown', outside, true); };
  }, [open]);
  const choose = (change: Partial<VisualizerState>) => {
    setVisualizer(change);
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const current = view.engine === 'milkdrop' ? view.preset ?? 'MilkDrop'
    : view.engine === 'spectrum' ? t(`vizLook_${view.look}` as never)
    : view.engine === 'blackhole' ? t('vizBlackHole')
    : view.engine === 'tunnel' ? t('vizTunnel') : view.shaderLook;
  type Entry = { id: string; label: string; active: boolean; change: Partial<VisualizerState> };
  const groups: { title: string; entries: Entry[] }[] = [
    { title: labels.effects, entries: [
      { id: 'blackhole', label: t('vizBlackHole'), active: view.engine === 'blackhole', change: { engine: 'blackhole' } },
      { id: 'tunnel', label: t('vizTunnel'), active: view.engine === 'tunnel', change: { engine: 'tunnel' } },
      ...SHADER_LOOKS.map(name => ({ id: name, label: name, active: view.engine === 'shaders' && view.shaderLook === name, change: { engine: 'shaders' as const, shaderLook: name } })),
    ] },
    { title: t('vizSpectrum'), entries: SPECTRUM_LOOK_IDS.map(id => ({ id, label: t(`vizLook_${id}` as never), active: view.engine === 'spectrum' && view.look === id, change: { engine: 'spectrum' as const, look: id } })) },
    { title: 'MilkDrop', entries: names.map(name => ({ id: name, label: name, active: view.engine === 'milkdrop' && view.preset === name, change: { engine: 'milkdrop' as const, preset: name, locked: true } })) },
  ];
  const query = search.trim().toLowerCase();
  return <div ref={root} className="relative min-w-0" onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => { if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button ref={trigger} type="button" aria-label={labels.visualizerPreset} aria-expanded={open} onClick={() => { setSearch(''); setFailure(false); setOpen(value => !value); }}
      className="flex max-w-[min(220px,50vw)] min-w-0 items-center gap-2 rounded border border-zinc-500/40 bg-zinc-900 px-2 py-1 text-xs text-white">
      <span className="truncate">{current}</span><ChevronDown size={13} className="shrink-0" />
    </button>
    {open && <div className="absolute z-[100] rounded-lg border border-zinc-600 bg-zinc-900 p-1 text-white shadow-2xl"
      style={{ width: bounds.width, left: bounds.left, ...(bounds.top ? { top: 'calc(100% + 4px)' } : { bottom: 'calc(100% + 4px)' }) }}>
      <input ref={input} aria-label={labels.searchPreset} placeholder={labels.searchPreset} value={search} onChange={event => setSearch(event.target.value)}
        className="mb-1 w-full rounded border border-white/10 bg-black/40 px-2 py-1.5 text-xs outline-none focus:border-pink-500" />
      <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: bounds.height }}>
        {groups.map(group => {
          const entries = group.entries.filter(entry => !query || entry.label.toLowerCase().includes(query) || group.title.toLowerCase().includes(query));
          if (!entries.length) return null;
          return <div key={group.title}><div className="sticky top-0 bg-zinc-900 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">{group.title}</div>
            {entries.map(entry => <button key={entry.id} type="button" onClick={() => choose(entry.change)}
              className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-white/10 focus-visible:bg-white/10 ${entry.active ? 'text-pink-400' : 'text-zinc-100'}`}>
              <span className="min-w-0 flex-1 break-words">{entry.label}</span>{entry.active && <Check size={13} className="shrink-0" />}
            </button>)}</div>;
        })}
        {loading && <p className="px-2 py-1 text-xs text-zinc-400">{labels.loadingPresets}</p>}
        {failure && <p className="px-2 py-1 text-xs text-rose-300">{labels.presetError}</p>}
      </div>
    </div>}
  </div>;
};

/**
 * The preset controls both places share: previous, next, hold this one,
 * random or in order, fullscreen. The name of what shows sits between.
 */
export const VisualizerControls: React.FC<{ onFullscreen: () => void; tone?: 'panel' | 'dark' }> = ({ onFullscreen, tone = 'panel' }) => {
  const { t } = useI18n();
  const [view, setView] = useState<VisualizerState>(visualizer);
  useEffect(() => onVisualizer(setView), []);
  const button = tone === 'dark' ? 'rounded-sm p-1 text-zinc-300 hover:bg-white/10 hover:text-white' : 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white';
  const on = tone === 'dark' ? 'rounded-sm p-1 bg-pink-500 text-white' : 'text-pink-600 dark:text-pink-500';
  const milkdrop = view.engine === 'milkdrop';
  const stop = (event: React.PointerEvent) => event.stopPropagation();
  return (
    <>
      <button type="button" onPointerDown={stop} onClick={() => visualizerCommand('previous')} title={t('vizPrevious')} className={button}>
        <ChevronLeft size={15} />
      </button>
      <button type="button" onPointerDown={stop} onClick={() => visualizerCommand('next')} title={t('vizNext')} className={button}>
        <ChevronRight size={15} />
      </button>
      {milkdrop && (
        <button type="button" onPointerDown={stop} onClick={() => setVisualizer({ locked: !view.locked })} title={t('vizLockHint')} className={view.locked ? on : button}>
          {view.locked ? <Lock size={14} /> : <LockOpen size={14} />}
        </button>
      )}
      {milkdrop && (
        <button type="button" onPointerDown={stop} onClick={() => setVisualizer({ random: !view.random })} title={view.random ? t('vizRandomHint') : t('vizInOrderHint')} className={button}>
          {view.random ? <Shuffle size={14} /> : <ListOrdered size={14} />}
        </button>
      )}
      {view.engine === 'tunnel' && (
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={view.jumpAt}
          title={t('vizJumpAt')}
          aria-label={t('vizJumpAt')}
          onPointerDown={stop}
          onChange={(event) => setVisualizer({ jumpAt: Number(event.target.value) })}
          className="w-14 accent-pink-500"
        />
      )}
      <button type="button" onPointerDown={stop} onClick={onFullscreen} title={t('vizFullscreen')} className={button}>
        {view.fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
      </button>
    </>
  );
};

export const VisualizerPanel: React.FC<{ audio: VisualizerAudioSettings }> = ({ audio }) => {
  const { t } = useI18n();
  const panel = useFloatable('visualizer', { x: window.innerWidth - 520, y: 72 });
  const [graph, setGraph] = useState<AudioGraph | null>(null);
  const [view, setView] = useState<VisualizerState>(visualizer);
  const [size, setSize] = useState(savedSize);
  const [problem, setProblem] = useState<Failure | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const resize = useRef<{ x: number; y: number; width: number; height: number } | null>(null);

  useEffect(() => {
    ensureAudioGraph();
    return onAudioGraph(setGraph);
  }, []);
  useEffect(() => onVisualizer(setView), []);
  useEffect(() => {
    const reread = () => setSize(savedSize());
    window.addEventListener('studio:visualizer-size', reread);
    return () => window.removeEventListener('studio:visualizer-size', reread);
  }, []);

  // fullscreen follows the state, so the agent can ask for it too
  useEffect(() => {
    const panel = body.current;
    if (view.fullscreen && !document.fullscreenElement && panel) {
      if (!panel.requestFullscreen) setVisualizer({ fullscreen: false });
      else void panel.requestFullscreen().catch(() => setVisualizer({ fullscreen: false }));
    }
    if (!view.fullscreen && panel && document.fullscreenElement === panel) {
      void document.exitFullscreen?.().catch(() => {});
    }
  }, [view.fullscreen]);
  useEffect(() => {
    const left = () => {
      if (!document.fullscreenElement && visualizer().fullscreen) setVisualizer({ fullscreen: false });
    };
    document.addEventListener('fullscreenchange', left);
    return () => document.removeEventListener('fullscreenchange', left);
  }, []);

  const close = () => setVisualizer({ place: 'closed', fullscreen: false });
  const fullscreen = () => setVisualizer({ fullscreen: !visualizer().fullscreen });

  const popOut = async () => {
    setProblem(null);
    try {
      await openVisualizerWindow();
    } catch (error) {
      setProblem(failureOf('visualizerWindow', error));
    }
  };

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    resize.current = { x: event.clientX, y: event.clientY, ...size };
    const move = (moved: PointerEvent) => {
      if (!resize.current) return;
      setSize({
        width: Math.max(240, Math.min(window.innerWidth - 16, resize.current.width + moved.clientX - resize.current.x)),
        height: Math.max(160, Math.min(window.innerHeight - 16, resize.current.height + moved.clientY - resize.current.y)),
      });
    };
    const up = () => {
      resize.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSize((current) => {
        setVisualizerPanelSize(current);
        return current;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const width = Math.min(size.width, Math.max(240, window.innerWidth - 8));
  const left = Math.max(4, Math.min(panel.pos.x, window.innerWidth - width - 4));
  const top = Math.max(4, Math.min(panel.pos.y, window.innerHeight - 180));
  const height = Math.min(size.height, Math.max(80, window.innerHeight - top - 112));
  const button = 'text-zinc-400 hover:text-zinc-900 dark:hover:text-white';

  return (
    <div className="fixed z-45" style={{ left, top, width }}>
      <div ref={body} className={`relative border border-zinc-200 bg-white shadow-2xl dark:border-white/10 dark:bg-suno-card ${view.fullscreen ? 'flex h-full w-full flex-col' : 'rounded-xl'}`}>
        <div
          className="relative z-30 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-zinc-200 px-2.5 py-1.5 dark:border-white/10"
        >
          <span onPointerDown={panel.onDragStart} className={`shrink-0 p-1 text-zinc-400 ${panel.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}><Move size={14} /></span>
          <VisualizerPresetPicker />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <VisualizerControls onFullscreen={fullscreen} />
            <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={() => void popOut()} title={t('vizPopOut')} className={button}>
              <ExternalLink size={14} />
            </button>
            <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={close} title={t('close')} className={button}>
              <X size={15} />
            </button>
          </div>
        </div>
        <div className="border-b border-zinc-200 px-2 py-1 dark:border-white/10"><VisualizerAudioControls audio={audio} /></div>
        <div className={`relative overflow-hidden bg-black ${view.fullscreen ? 'min-h-0 flex-1' : 'rounded-b-xl'}`} style={view.fullscreen ? undefined : { height }}>
          {graph ? (
            <VisualizerView
              context={graph.context}
              source={graph.output}
              onFullscreen={fullscreen}
              onEscape={() => (document.fullscreenElement ? setVisualizer({ fullscreen: false }) : close())}
            />
          ) : (
            <div className="grid h-full place-items-center px-6 text-center text-xs text-zinc-400">{t('vizPressPlay')}</div>
          )}
          <div onPointerDown={startResize} title={t('vizResize')} className="absolute bottom-0 right-0 z-20 h-4 w-4 cursor-nwse-resize bg-[linear-gradient(135deg,transparent_50%,rgba(255,255,255,0.35)_50%)]" />
        </div>
        {problem && <div className="px-3 py-2"><FailureNote compact failure={problem} onClose={() => setProblem(null)} /></div>}
      </div>
    </div>
  );
};
