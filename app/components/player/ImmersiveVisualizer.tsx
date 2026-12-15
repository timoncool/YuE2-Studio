import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleStop, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ensureAudioGraph, onAudioGraph, type AudioGraph } from '../../services/audioGraph';
import { setVisualizer, visualizer } from '../../services/visualizerState';
import { VisualizerControls, VisualizerPresetPicker } from './VisualizerPanel';
import { VisualizerView } from './VisualizerView';
import { VisualizerAudioControls, type VisualizerAudioSettings } from './VisualizerAudioControls';

export interface ImmersiveTransport extends VisualizerAudioSettings {
  title: string;
  playing: boolean;
  shuffle: boolean;
  repeat: 'none' | 'all' | 'one' | 'stop';
  onPlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onShuffle: () => void;
  onRepeat: () => void;
}

/** Main-window visualizer: no new media element, stream, window or playback queue. */
export function ImmersiveVisualizer({ transport }: { transport: ImmersiveTransport }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [graph, setGraph] = useState<AudioGraph | null>(null);
  const [controls, setControls] = useState(true);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const close = () => setVisualizer({ place: 'closed', fullscreen: false });
  useEffect(() => { ensureAudioGraph(); return onAudioGraph(setGraph); }, []);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = document.activeElement;
    node.showModal();
    node.focus();
    return () => {
      if (document.fullscreenElement && node.contains(document.fullscreenElement)) void document.exitFullscreen().catch(() => {});
      if (node.open) node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    let timer = window.setTimeout(() => setControls(false), 2500);
    const wake = () => {
      setControls(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setControls(false), 2500);
    };
    const node = dialog.current;
    node?.addEventListener('pointermove', wake);
    node?.addEventListener('pointerdown', wake);
    node?.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      node?.removeEventListener('pointermove', wake);
      node?.removeEventListener('pointerdown', wake);
      node?.removeEventListener('keydown', wake);
    };
  }, []);
  useEffect(() => {
    const changed = () => {
      if (visualizer().fullscreen !== (document.fullscreenElement !== null && document.fullscreenElement === stage.current)) setVisualizer({ fullscreen: document.fullscreenElement !== null && document.fullscreenElement === stage.current });
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  const fullscreen = () => {
    if (document.fullscreenElement !== null && document.fullscreenElement === stage.current) void document.exitFullscreen().catch(() => {});
    else void stage.current?.requestFullscreen?.().catch(() => {});
  };
  const escape = () => {
    if (document.fullscreenElement !== null && document.fullscreenElement === stage.current) void document.exitFullscreen().catch(() => {});
    else close();
  };
  const visible = controls || focused || hovered;
  const base = 'rounded-full p-3 transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-pink-500';
  const button = (label: string, handler: () => void, icon: React.ReactNode, active?: boolean) =>
    <button type="button" aria-label={label} title={label} aria-pressed={active} onClick={handler} className={base + (active ? ' text-pink-400' : ' text-white')}>{icon}</button>;

  return <dialog ref={dialog} tabIndex={-1} aria-label={t('vizTitle')} aria-modal="true"
    onCancel={event => { event.preventDefault(); escape(); }}
    className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-black p-0 text-white outline-hidden">
    <div ref={stage} className="relative h-full w-full bg-black" onPointerDownCapture={() => setFocused(false)} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    }}>
      {graph ? <VisualizerView context={graph.context} source={graph.output} onFullscreen={fullscreen} onEscape={escape} /> :
        <div className="grid h-full place-items-center text-sm text-zinc-400">{t('vizPressPlay')}</div>}
      <div className={`absolute inset-x-0 top-0 z-30 flex flex-wrap items-center gap-2 bg-black/65 p-3 text-white backdrop-blur-sm transition-opacity ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)} onFocus={e => setFocused(e.target.matches(':focus-visible'))} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
        <VisualizerPresetPicker />
        <div className="ml-auto flex items-center gap-2">
          <VisualizerControls onFullscreen={fullscreen} tone="dark" />
          {button(t('close'), close, <X size={20} />)}
        </div>
      </div>
      <div className="absolute inset-x-0 bottom-0 z-30 bg-linear-to-t from-black/90 to-transparent px-4 pb-5 pt-12 text-center">
        <div className={`mb-3 flex flex-wrap items-center justify-center gap-3 transition-opacity ${visible ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
          onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)} onFocus={e => setFocused(e.target.matches(':focus-visible'))} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
          {button(t('shuffle'), transport.onShuffle, <Shuffle size={21} />, transport.shuffle)}
          {button(t('previous'), transport.onPrevious, <SkipBack size={25} fill="currentColor" />)}
          {button(transport.playing ? t('pause') : t('play'), transport.onPlay, transport.playing ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" />)}
          {button(t('next'), transport.onNext, <SkipForward size={25} fill="currentColor" />)}
          {button(t(`repeatMode_${transport.repeat}`), transport.onRepeat, transport.repeat === 'one' ? <Repeat1 size={21} /> : transport.repeat === 'stop' ? <CircleStop size={21} /> : <Repeat size={21} />, transport.repeat !== 'none')}
          <VisualizerAudioControls audio={transport} />
        </div>
        <div className="mx-auto max-w-4xl overflow-hidden text-lg font-semibold text-white" title={transport.title}>
          <span className="block motion-safe:animate-[viz-title-scroll_18s_linear_infinite]">{transport.title}</span>
        </div>
        <style>{'@keyframes viz-title-scroll { 0% { transform: translateX(100%); } 100% { transform: translateX(-100%); } }'}</style>
      </div>
    </div>
  </dialog>;
}
