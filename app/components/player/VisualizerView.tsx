import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ButterchurnVisualizer } from 'butterchurn';
import type AudioMotionAnalyzer from 'audiomotion-analyzer';
import type { ConstructorOptions } from 'audiomotion-analyzer';
import { useI18n } from '../../context/I18nContext';
import { ruFixPlayerDj } from '../../i18n/ruFixPlayerDj';
import { onVisualizer, onVisualizerCommand, setVisualizer, visualizer, type VisualizerEngine, type VisualizerState } from '../../services/visualizerState';
import { loadButterchurn } from '../../services/butterchurn';
import { blackHoleDrive, createBlackHoleVisualizer, VisualizerWebGLError, type BlackHoleDrive, type BlackHoleVisualizer } from '../../services/blackHole';
import { createTunnelVisualizer, tunnelDrive, type TunnelDrive, type TunnelVisualizer } from '../../services/tunnel';
import { ErrorNote } from '../kit/ErrorNote';
import { createShaderVisualizer, SHADER_LOOKS } from '../../services/visualizerShaders';

/**
 * One picture of the music, from a Web Audio source: MilkDrop through
 * Butterchurn, with its preset packs, a spectrum analyser through
 * audioMotion-analyzer, a Schwarzschild black-hole geodesic, or a feedback
 * tunnel. The same view runs in the panel over the studio, fullscreen and in
 * a window of its own.
 *
 * Keys, as in spotifast: N / right - next, P / left - previous, L - keep this
 * one, R - random or in order, T - show the name, F - fullscreen, Esc - back.
 */

export type { VisualizerEngine };

const SPECTRUM_LOOKS: { id: string; options: ConstructorOptions }[] = [
  { id: 'winamp', options: { mode: 6, gradient: 'classic', barSpace: 0.2, showPeaks: true, ledBars: false, reflexRatio: 0 } },
  { id: 'led', options: { mode: 3, gradient: 'classic', ledBars: true, trueLeds: true, showPeaks: true, reflexRatio: 0 } },
  { id: 'hifi', options: { mode: 8, gradient: 'classic', ledBars: true, trueLeds: true, barSpace: 0.3, showScaleX: true, maxFreq: 22000, reflexRatio: 0 } },
  { id: 'rainbow', options: { mode: 5, gradient: 'rainbow', barSpace: 0.1, reflexRatio: 0.3, reflexAlpha: 0.25 } },
  { id: 'radial', options: { mode: 4, gradient: 'prism', radial: true, spinSpeed: 1, reflexRatio: 0 } },
  { id: 'mirror', options: { mode: 6, gradient: 'orangered', mirror: -1, reflexRatio: 0.5, reflexAlpha: 0.3 } },
  { id: 'wave', options: { mode: 10, gradient: 'steelblue', lineWidth: 2, fillAlpha: 0.3, channelLayout: 'dual-combined', reflexRatio: 0 } },
  { id: 'stereo', options: { mode: 5, gradient: 'prism', channelLayout: 'dual-vertical', barSpace: 0.15, reflexRatio: 0 } },
  { id: 'lumi', options: { mode: 4, gradient: 'rainbow', lumiBars: true, reflexRatio: 0 } },
  { id: 'discrete', options: { mode: 0, gradient: 'prism', frequencyScale: 'log', reflexRatio: 0 } },
  {
    id: 'analyzer',
    options: {
      mode: 10, gradient: 'steelblue', lineWidth: 1.5, fillAlpha: 0.15, minFreq: 20, maxFreq: 22000, fftSize: 16384, smoothing: 0.5,
      showScaleX: true, showScaleY: true, minDecibels: -100, maxDecibels: -10, showPeaks: true, peakLine: true, reflexRatio: 0,
    },
  },
];

const BASE: ConstructorOptions = {
  connectSpeakers: false,
  showBgColor: true,
  bgAlpha: 1,
  overlay: false,
  showScaleX: false,
  showScaleY: false,
  smoothing: 0.7,
  maxFPS: 60,
  minFreq: 30,
  maxFreq: 16000,
  radial: false,
  mirror: 0,
  ledBars: false,
  lumiBars: false,
  channelLayout: 'single',
  frequencyScale: 'log',
  fftSize: 8192,
  minDecibels: -85,
  maxDecibels: -25,
  peakLine: false,
};

let milkdropPresets: Promise<[string, object][]> | null = null;

/** The four Butterchurn packs, loaded the first time MilkDrop is shown. */
export function loadMilkdropPresets(): Promise<[string, object][]> {
  milkdropPresets ??= Promise.all([
    import('butterchurn-presets'),
    import('butterchurn-presets/lib/butterchurnPresetsExtra.min.js'),
    import('butterchurn-presets/lib/butterchurnPresetsExtra2.min.js'),
    import('butterchurn-presets/lib/butterchurnPresetsMD1.min.js'),
  ]).then((packs) => {
    const all = new Map<string, object>();
    packs.forEach((pack) => Object.entries(pack.default.getPresets()).forEach(([name, preset]) => all.set(name, preset)));
    return [...all.entries()].sort(([a], [b]) => a.localeCompare(b));
  });
  return milkdropPresets;
}

const BLEND = 2.7;

const WEBGL_FAILURE_HEADLINES = {
  shader: 'vizShaderFailed',
  program: 'vizProgramFailed',
} as const;

type VisualizerProblem = { id: number; stage: VisualizerWebGLError['stage'] | null; detail: string };

/** The MilkDrop presets by name, for the agent and the lists. */
export async function milkdropPresetNames(): Promise<string[]> {
  return (await loadMilkdropPresets()).map(([name]) => name);
}

export const VisualizerView: React.FC<{
  context: AudioContext;
  source: AudioNode;
  onFullscreen?: () => void;
  onEscape?: () => void;
}> = ({ context, source, onFullscreen, onEscape }) => {
  const { t, language } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const milkdrop = useRef<ButterchurnVisualizer | null>(null);
  const analyser = useRef<AudioMotionAnalyzer | null>(null);
  const hole = useRef<BlackHoleVisualizer | null>(null);
  const tunnel = useRef<TunnelVisualizer | null>(null);
  const shader = useRef<ReturnType<typeof createShaderVisualizer> | null>(null);
  const blended = useRef(false);
  const failureId = useRef(0);
  const [view, setView] = useState<VisualizerState>(visualizer);
  const [presets, setPresets] = useState<[string, object][]>([]);
  const [ready, setReady] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [problem, setProblem] = useState<VisualizerProblem | null>(null);
  const { engine, preset, look, locked, random, showName, cycleSeconds } = view;

  useEffect(() => onVisualizer(setView), []);

  const lookIndex = Math.max(0, SPECTRUM_LOOKS.findIndex((entry) => entry.id === look));
  const name = engine === 'milkdrop'
    ? preset ?? ''
    : engine === 'blackhole'
      ? t('vizBlackHole')
      : engine === 'tunnel'
        ? t('vizTunnel')
        : engine === 'shaders' ? view.shaderLook : t(`vizLook_${SPECTRUM_LOOKS[lookIndex].id}` as never);

  const step = useCallback((direction: 1 | -1) => {
    if (engine === 'blackhole' || engine === 'tunnel') return;
    if (engine === 'shaders') {
      const index = SHADER_LOOKS.indexOf(visualizer().shaderLook);
      setVisualizer({ shaderLook: SHADER_LOOKS[(index + direction + SHADER_LOOKS.length) % SHADER_LOOKS.length] });
      return;
    }
    if (engine === 'spectrum') {
      setVisualizer({ look: SPECTRUM_LOOKS[(lookIndex + direction + SPECTRUM_LOOKS.length) % SPECTRUM_LOOKS.length].id });
      return;
    }
    if (!presets.length) return;
    const current = presets.findIndex(([entry]) => entry === preset);
    let next = (current + direction + presets.length) % presets.length;
    if (random && direction === 1) {
      next = Math.floor(Math.random() * presets.length);
      if (next === current && presets.length > 1) next = (next + 1) % presets.length;
    }
    setVisualizer({ preset: presets[next][0] });
  }, [engine, lookIndex, presets, preset, random]);

  useEffect(() => onVisualizerCommand((command) => step(command === 'next' ? 1 : -1)), [step]);

  // the engines
  useEffect(() => {
    setProblem(null);
    setReady(false);
    const recordProblem = (error: unknown) => setProblem({
      id: ++failureId.current,
      stage: error instanceof VisualizerWebGLError ? error.stage : null,
      detail: error instanceof Error ? error.message : String(error),
    });
    if (engine === 'milkdrop') {
      let cancelled = false;
      let frame = 0;
      void Promise.all([loadButterchurn(), loadMilkdropPresets()]).then(([butterchurn, list]) => {
        if (cancelled || !canvas.current || !box.current) return;
        const width = box.current.clientWidth || 640;
        const height = box.current.clientHeight || 360;
        // the canvas holds as many pixels as it shows before MilkDrop draws its first frame into it
        // butterchurn draws its output over width x height of the canvas, so both are the canvas's own pixels
        const ratio = window.devicePixelRatio || 1;
        canvas.current.width = Math.round(width * ratio);
        canvas.current.height = Math.round(height * ratio);
        const drawer = butterchurn.createVisualizer(context, canvas.current, {
          width: canvas.current.width, height: canvas.current.height, pixelRatio: 1, textureRatio: 1,
        });
        drawer.connectAudio(source);
        milkdrop.current = drawer;
        blended.current = false;
        setPresets(list);
        setReady(true);
        const draw = () => {
          drawer.render();
          frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
      }).catch((error) => {
        if (!cancelled) recordProblem(error);
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(frame);
        if (milkdrop.current) milkdrop.current.disconnectAudio(source);
        milkdrop.current = null;
      };
    }
    if (engine === 'shaders') {
      let frame = 0;
      let tap: AnalyserNode | null = null;
      const bins = new Uint8Array(1024);
      const started = performance.now();
      try {
        if (!canvas.current || !box.current) return undefined;
        shader.current = createShaderVisualizer(canvas.current);
        shader.current.resize(box.current.clientWidth || 640, box.current.clientHeight || 360);
        tap = context.createAnalyser();
        tap.fftSize = 2048;
        tap.smoothingTimeConstant = 0.65;
        source.connect(tap);
        setReady(true);
        const draw = () => {
          if (!shader.current || !tap) return;
          tap.getByteFrequencyData(bins);
          shader.current.render((performance.now() - started) / 1000, bins, context.sampleRate, visualizer().shaderLook);
          frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
      } catch (error) { recordProblem(error); }
      return () => {
        cancelAnimationFrame(frame);
        if (tap) { try { source.disconnect(tap); } catch { /* already gone */ } }
        shader.current?.destroy();
        shader.current = null;
      };
    }
    if (engine === 'blackhole') {
      let frame = 0;
      let tap: AnalyserNode | null = null;
      let drive: BlackHoleDrive | undefined;
      const bins = new Uint8Array(1024);
      const started = performance.now();
      try {
        if (!canvas.current || !box.current) return undefined;
        const drawer = createBlackHoleVisualizer(canvas.current);
        drawer.resize(box.current.clientWidth || 640, box.current.clientHeight || 360);
        hole.current = drawer;
        tap = context.createAnalyser();
        tap.fftSize = 2048;
        tap.smoothingTimeConstant = 0.75;
        source.connect(tap);
        setReady(true);
        const draw = () => {
          if (!hole.current || !tap) return;
          tap.getByteFrequencyData(bins);
          drive = blackHoleDrive({
            spectrum: bins,
            sampleRate: context.sampleRate,
            fftSize: tap.fftSize,
            time: (performance.now() - started) / 1000,
            prev: drive,
          });
          hole.current.render(drive);
          frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
      } catch (error) {
        recordProblem(error);
      }
      return () => {
        cancelAnimationFrame(frame);
        if (tap) {
          try { source.disconnect(tap); } catch { /* already gone */ }
        }
        hole.current?.destroy();
        hole.current = null;
      };
    }
    if (engine === 'tunnel') {
      let frame = 0;
      let tap: AnalyserNode | null = null;
      let drive: TunnelDrive | undefined;
      const bins = new Uint8Array(1024);
      const prevBins = new Uint8Array(1024);
      let heard = false;
      const started = performance.now();
      try {
        if (!canvas.current || !box.current) return undefined;
        const drawer = createTunnelVisualizer(canvas.current);
        drawer.resize(box.current.clientWidth || 640, box.current.clientHeight || 360);
        tunnel.current = drawer;
        tap = context.createAnalyser();
        tap.fftSize = 2048;
        tap.smoothingTimeConstant = 0;
        source.connect(tap);
        setReady(true);
        const draw = () => {
          if (!tunnel.current || !tap) return;
          tap.getByteFrequencyData(bins);
          drive = tunnelDrive({
            spectrum: bins,
            prevSpectrum: heard ? prevBins : null,
            sampleRate: context.sampleRate,
            fftSize: tap.fftSize,
            time: (performance.now() - started) / 1000,
            prev: drive,
          });
          prevBins.set(bins);
          heard = true;
          tunnel.current.render(drive, visualizer().jumpAt);
          frame = requestAnimationFrame(draw);
        };
        frame = requestAnimationFrame(draw);
      } catch (error) {
        recordProblem(error);
      }
      return () => {
        cancelAnimationFrame(frame);
        if (tap) {
          try { source.disconnect(tap); } catch { /* already gone */ }
        }
        tunnel.current?.destroy();
        tunnel.current = null;
      };
    }
    let cancelled = false;
    void import('audiomotion-analyzer').then((module) => {
      if (cancelled || !box.current) return;
      analyser.current = new module.default(box.current, { ...BASE, ...SPECTRUM_LOOKS[lookIndex].options, source });
      setReady(true);
    }).catch((error) => {
      if (!cancelled) recordProblem(error);
    });
    return () => {
      cancelled = true;
      analyser.current?.destroy();
      analyser.current = null;
    };
  }, [engine, context, source]); // eslint-disable-line react-hooks/exhaustive-deps

  // the chosen preset or look; a name MilkDrop does not have gets a random one
  useEffect(() => {
    if (!ready) return undefined;
    if (engine === 'milkdrop') {
      const found = presets.find(([entry]) => entry === preset);
      if (!found) {
        if (presets.length) setVisualizer({ preset: presets[Math.floor(Math.random() * presets.length)][0] });
        return undefined;
      }
      // the first preset of a new drawing comes in at once: a blend from nothing washes out white
      milkdrop.current?.loadPreset(found[1], blended.current ? BLEND : 0);
      blended.current = true;
    } else if (engine === 'spectrum') {
      analyser.current?.setOptions({ ...BASE, ...SPECTRUM_LOOKS[lookIndex].options });
    }
    if (!name) return undefined;
    setFlash(name);
    const hide = window.setTimeout(() => setFlash(null), 2500);
    return () => window.clearTimeout(hide);
  }, [ready, engine, preset, lookIndex, presets, view.shaderLook]); // eslint-disable-line react-hooks/exhaustive-deps

  // MilkDrop moves on by itself unless held
  useEffect(() => {
    if (engine !== 'milkdrop' || locked || !presets.length) return undefined;
    const timer = window.setInterval(() => step(1), Math.max(3, cycleSeconds) * 1000);
    return () => window.clearInterval(timer);
  }, [engine, locked, presets.length, step, cycleSeconds]);

  // the drawing follows the size of its box
  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => {
      if (milkdrop.current && canvas.current) {
        const ratio = window.devicePixelRatio || 1;
        canvas.current.width = Math.round(node.clientWidth * ratio);
        canvas.current.height = Math.round(node.clientHeight * ratio);
        milkdrop.current.setRendererSize(canvas.current.width, canvas.current.height);
      }
      hole.current?.resize(node.clientWidth, node.clientHeight);
      tunnel.current?.resize(node.clientWidth, node.clientHeight);
      shader.current?.resize(node.clientWidth, node.clientHeight);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [engine]);

  const onKey = (event: React.KeyboardEvent) => {
    const key = event.key.toLowerCase();
    if (key === 'n' || event.key === 'ArrowRight') step(1);
    else if (key === 'p' || event.key === 'ArrowLeft') step(-1);
    else if (key === 'l') setVisualizer({ locked: !locked });
    else if (key === 'r') setVisualizer({ random: !random });
    else if (key === 't') setVisualizer({ showName: !showName });
    else if (key === 'f') onFullscreen?.();
    else if (event.key === 'Escape') onEscape?.();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      ref={box}
      tabIndex={0}
      onKeyDown={onKey}
      onDoubleClick={onFullscreen}
      className="relative h-full w-full overflow-hidden bg-black outline-hidden"
    >
      {(engine === 'milkdrop' || engine === 'blackhole' || engine === 'tunnel' || engine === 'shaders') && (
        <canvas key={engine} ref={canvas} data-webgl className="absolute inset-0 h-full w-full" />
      )}
      {showName && flash && (
        <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[80%] truncate rounded-md bg-black/60 px-2 py-1 text-[11px] text-white">{flash}</div>
      )}
      {(locked || !random) && engine === 'milkdrop' && (
        <div className="pointer-events-none absolute right-3 top-3 z-10 rounded-md bg-black/60 px-2 py-1 text-[10px] font-semibold uppercase text-white">
          {[locked ? t('vizLocked') : null, !random ? t('vizInOrder') : null].filter(Boolean).join(' · ')}
        </div>
      )}
      {!ready && !problem && (
        <div className="absolute inset-0 grid place-items-center text-xs text-zinc-400">{t('vizLoading')}</div>
      )}
      {problem && (
        <div className="absolute inset-0 z-10 grid place-items-center overflow-auto p-4">
          <div
            className="w-full min-w-0 max-w-lg rounded-lg bg-[var(--color-surface)]"
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <ErrorNote
              key={problem.id}
              compact
              text={problem.stage ? ruFixPlayerDj[language][WEBGL_FAILURE_HEADLINES[problem.stage]] : t('vizFailed')}
              detail={problem.detail}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export const SPECTRUM_LOOK_IDS = SPECTRUM_LOOKS.map((look) => look.id);
