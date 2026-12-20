import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Move, RotateCcw, Save, Upload, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { ruFixPlayerDj } from '../../i18n/ruFixPlayerDj';
import { EQ_BANDS, EQ_RANGE_DB, equalizer, equalizerHeard, equalizerResponse, onEqualizer, setEqualizer, type EqualizerState } from '../../services/audioGraph';
import { onWebAudioOutput, setWebAudioOutputChoice, webAudioOutputCancelChoice, webAudioOutputReport, type WebAudioOutputChoice } from '../../services/webAudioOutput';
import { webAudioOutputStrings } from '../../i18n/webAudioOutput';
import { BAND_LABELS, OWN_CHANGED, SITUATION_PRESETS, WINAMP_PRESETS, createEqfExport, ownPresets, readEqf, storeOwnPresets, type EqPreset } from '../../services/equalizerPresets';
import { saveFile } from '../../services/saveFile';
import { placePanel, useFloatable } from '../../services/useFloatable';
import { pageZoom } from '../../services/uiScale';
import { NumberField } from '../NumberField';
import Combobox from '../kit/Combobox';
import { SELECT_FIELD } from '../kit/Select';
import { FailureNote, failureOf, type Failure } from '../kit/ErrorNote';

/**
 * The ten-band equalizer, as a panel over the studio: Winamp's bands and
 * preamp, the response curve the filters really play, Winamp's presets, ones
 * for common situations and the user's own, .EQF files in and out, and the
 * balance and mono that apply with the equalizer off too.
 */

const CURVE_W = 300;
const CURVE_H = 72;
const FREQUENCIES = (() => {
  const points = 120;
  const list = new Float32Array(points);
  for (let i = 0; i < points; i += 1) list[i] = 20 * Math.pow(1000, i / (points - 1));
  return list;
})();

const formatGain = (value: number) => {
  const gain = Number(value.toFixed(1));
  return gain > 0 ? `+${gain}` : String(gain);
};

const Slider: React.FC<{ value: number; label: string; title: string; onChange: (value: number) => void; disabled: boolean }> = ({ value, label, title, onChange, disabled }) => (
  <div className="flex flex-col items-center gap-1" title={title}>
    <NumberField value={value} min={-EQ_RANGE_DB} max={EQ_RANGE_DB} step={0.5} label={title} disabled={disabled} format={formatGain} onChange={onChange} className="w-[31px] !px-0 !text-center !text-[10px] tracking-tight" />
    <input
      type="range"
      aria-label={title}
      aria-valuetext={`${formatGain(value)} dB`}
      min={-EQ_RANGE_DB}
      max={EQ_RANGE_DB}
      step={0.5}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
      onDoubleClick={() => onChange(0)}
      disabled={disabled}
      className="h-28 w-4 cursor-pointer accent-pink-500 disabled:opacity-40 [direction:rtl] [writing-mode:vertical-lr]"
    />
    <span className="text-[10px] font-semibold text-zinc-500">{label}</span>
  </div>
);

export const EqualizerPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { language, t } = useI18n();
  const presetLabels = ruFixPlayerDj[language];
  const [eq, setEq] = useState<EqualizerState>(equalizer);
  const [own, setOwn] = useState(ownPresets);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const importer = useRef<HTMLInputElement>(null);
  const zoom = pageZoom();
  const panel = useFloatable('equalizer', { x: Math.max(8, window.innerWidth / zoom / 2 - 190), y: window.innerHeight / zoom - 420 });
  const frame = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ pointer: number; x: number; y: number } | null>(null);
  // where Web Audio output is not heard the controls would change nothing the speakers play
  const heard = equalizerHeard();
  const labels = webAudioOutputStrings[language];
  const [output, setOutput] = useState(webAudioOutputReport);
  const [saveFailed, setSaveFailed] = useState(false);
  const chooseOutput = (choice: WebAudioOutputChoice) => {
    try {
      setWebAudioOutputChoice(choice);
    } catch {
      setSaveFailed(true);
    }
  };

  useEffect(() => onEqualizer(setEq), []);
  useEffect(() => onWebAudioOutput(() => {
    setOutput(webAudioOutputReport());
    setSaveFailed(false);
  }), []);
  useEffect(() => {
    const reread = () => setOwn(ownPresets());
    window.addEventListener(OWN_CHANGED, reread);
    return () => window.removeEventListener(OWN_CHANGED, reread);
  }, []);

  const curve = useMemo(() => {
    const response = equalizerResponse(FREQUENCIES, eq);
    const y = (db: number) => CURVE_H / 2 - (Math.max(-EQ_RANGE_DB * 1.5, Math.min(EQ_RANGE_DB * 1.5, db)) / (EQ_RANGE_DB * 1.5)) * (CURVE_H / 2 - 4);
    return Array.from(response, (db, index) => `${index === 0 ? 'M' : 'L'}${((index / (response.length - 1)) * CURVE_W).toFixed(1)},${y(db).toFixed(1)}`).join(' ');
  }, [eq]);

  const band = (index: number, value: number) => {
    const gains = [...eq.gains];
    gains[index] = value;
    setEqualizer({ gains, preset: null });
  };

  const choose = (name: string) => {
    const preset = [...own, ...WINAMP_PRESETS, ...SITUATION_PRESETS].find((entry) => entry.name === name);
    if (preset) setEqualizer({ preamp: preset.preamp, gains: [...preset.gains], preset: preset.name, enabled: true });
  };

  const current = (name: string): EqPreset => ({ name, preamp: eq.preamp, gains: [...eq.gains] });

  const saveOwn = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const next = [...own.filter((preset) => preset.name !== clean), current(clean)];
    storeOwnPresets(next);
    setOwn(next);
    setEqualizer({ preset: clean });
    setNaming(null);
  };

  const importEqf = async (file: File) => {
    setProblem(null);
    try {
      const presets = readEqf(await file.arrayBuffer());
      if (!presets.length) throw new Error(t('eqFileEmpty'));
      const names = new Set(presets.map((preset) => preset.name));
      const next = [...own.filter((preset) => !names.has(preset.name)), ...presets];
      storeOwnPresets(next);
      setOwn(next);
      setEqualizer({ preamp: presets[0].preamp, gains: [...presets[0].gains], preset: presets[0].name, enabled: true });
    } catch (error) {
      setProblem(failureOf('eqFile', error));
    }
  };

  const exportEqf = () => {
    const { filename, blob } = createEqfExport(eq.preset, presetLabels.eqPresetUntitled, eq);
    void saveFile(filename, { blob });
  };

  return (
    <div ref={frame} className="fixed z-45 w-[380px] max-w-[calc(var(--vw)*100-8px)]" style={{
      left: panel.pos.x, top: panel.pos.y,
      transform: `translate(min(0px, calc(var(--vw) * 100 - ${panel.pos.x + 4}px - 100%)), min(0px, calc(var(--vh) * 100 - ${panel.pos.y + 4}px - 100%)))`,
    }}>
      <div className="flex max-h-[calc(var(--vh)*100-8px)] flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-white/10 dark:bg-suno-card">
        <div
          onPointerDown={(event) => {
            if (event.button !== 0 || drag || !frame.current) return;
            // The saved position can be outside the viewport. Anchor to the visible, zoomed frame.
            const bounds = frame.current.getBoundingClientRect();
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag({ pointer: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top });
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            if (drag?.pointer !== event.pointerId) return;
            const scale = pageZoom();
            placePanel('equalizer', (event.clientX - drag.x) / scale, (event.clientY - drag.y) / scale);
          }}
          onLostPointerCapture={() => setDrag(null)}
          className={`flex shrink-0 touch-none items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-white/10 ${drag ? 'cursor-grabbing' : 'cursor-grab'}`}
        >
          <Move size={12} className="text-zinc-400" />
          <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{t('eqTitle')}</span>
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setEqualizer({ enabled: !eq.enabled })}
            disabled={!heard}
            className={`ml-1 rounded-md px-2 py-0.5 text-[10px] font-bold disabled:opacity-40 ${eq.enabled && heard ? 'bg-pink-500 text-white' : 'bg-zinc-200 text-zinc-500 dark:bg-white/10 dark:text-zinc-400'}`}
          >
            {eq.enabled && heard ? t('eqOn') : t('eqOff')}
          </button>
          <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={onClose} title={t('close')} className="ml-auto text-zinc-400 hover:text-zinc-900 dark:hover:text-white">
            <X size={15} />
          </button>
        </div>

        <div className="space-y-3 overflow-y-auto p-3">
          {(!heard || output.webkitgtk || output.reload_pending || saveFailed) && (
            <div role="status" className="space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] leading-snug text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">
              <p>{heard ? labels.web : labels.direct}</p>
              {output.webkitgtk && <p>{labels.warning}</p>}
              {output.reload_pending ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>{heard ? labels.pendingDirect : labels.pendingWeb}</span>
                  <button type="button" onClick={() => window.location.reload()} className="rounded-md bg-pink-600 px-2 py-1 font-semibold text-white">{labels.reload}</button>
                  <button type="button" onClick={() => chooseOutput(webAudioOutputCancelChoice())} className="underline">{t('cancel')}</button>
                </div>
              ) : (
                <button type="button" onClick={() => chooseOutput(heard || !output.webkitgtk ? 'auto' : 'on')} className="underline">
                  {heard ? labels.auto : labels.enable}
                </button>
              )}
              {saveFailed && <p role="alert">{labels.failed}</p>}
            </div>
          )}
          <svg viewBox={`0 0 ${CURVE_W} ${CURVE_H}`} className="h-[72px] w-full rounded-lg bg-zinc-50 dark:bg-black/30" preserveAspectRatio="none">
            <line x1="0" x2={CURVE_W} y1={CURVE_H / 2} y2={CURVE_H / 2} className="stroke-zinc-300 dark:stroke-white/10" strokeDasharray="3 3" />
            {EQ_BANDS.map((frequency) => {
              const x = (Math.log(frequency / 20) / Math.log(1000)) * CURVE_W;
              return <line key={frequency} x1={x} x2={x} y1="0" y2={CURVE_H} className="stroke-zinc-200 dark:stroke-white/5" />;
            })}
            <path d={curve} fill="none" strokeWidth="2" className={eq.enabled && heard ? 'stroke-pink-500' : 'stroke-zinc-400'} />
          </svg>

          <div className="flex items-end justify-between overflow-x-auto">
            <Slider value={heard ? eq.preamp : 0} label={t('eqPreamp')} title={t('eqPreampHint')} onChange={(value) => setEqualizer({ preamp: value, preset: null })} disabled={!eq.enabled || !heard} />
            <div className="mx-0.5 h-28 w-px shrink-0 self-center bg-zinc-200 dark:bg-white/10" />
            {EQ_BANDS.map((frequency, index) => (
              <Slider key={frequency} value={heard ? eq.gains[index] ?? 0 : 0} label={BAND_LABELS[index]} title={`${frequency} Hz`} onChange={(value) => band(index, value)} disabled={!eq.enabled || !heard} />
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Combobox
              disabled={!heard}
              label={t('eqPresetLabel')}
              value={heard ? eq.preset ?? '' : ''}
              onChange={choose}
              className="min-w-0 flex-1"
              inputClassName={SELECT_FIELD}
              options={[
                { value: '', label: t('eqCustom') },
                ...own.map((preset) => ({ value: preset.name, label: preset.name, group: t('eqOwnPresets') })),
                ...WINAMP_PRESETS.map((preset) => ({ value: preset.name, label: presetLabels[preset.labelKey], group: 'Winamp' })),
                ...SITUATION_PRESETS.map((preset) => ({ value: preset.name, label: presetLabels[preset.labelKey], group: t('eqSituations') })),
              ]}
            />
            <button type="button" disabled={!heard} onClick={() => setEqualizer({ preamp: 0, gains: EQ_BANDS.map(() => 0), preset: null })} title={t('eqReset')} className="disabled:opacity-40 rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">
              <RotateCcw size={14} />
            </button>
            <button type="button" disabled={!heard} onClick={() => setNaming(eq.preset ?? '')} title={t('eqSavePreset')} className="disabled:opacity-40 rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">
              <Save size={14} />
            </button>
            <button type="button" disabled={!heard} onClick={() => importer.current?.click()} title={t('eqImport')} className="disabled:opacity-40 rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">
              <Upload size={14} />
            </button>
            <button type="button" onClick={exportEqf} title={t('eqExport')} className="rounded-lg border border-zinc-200 p-1.5 text-zinc-500 hover:border-pink-400 hover:text-pink-600 dark:border-white/10">
              <Download size={14} />
            </button>
            <input
              ref={importer}
              disabled={!heard}
              type="file"
              accept=".eqf,.EQF,.q1"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void importEqf(file);
              }}
            />
          </div>
          <div className="flex items-center gap-2 text-[10px] font-semibold text-zinc-500">
            <span>{t('eqBalanceLeft')}</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={heard ? eq.balance : 0}
              onChange={(event) => setEqualizer({ balance: Number(event.target.value) })}
              onDoubleClick={() => setEqualizer({ balance: 0 })}
              title={t('eqBalance')}
              disabled={!heard}
              className="h-1 min-w-0 flex-1 cursor-pointer accent-pink-500 disabled:cursor-default disabled:opacity-40"
            />
            <span>{t('eqBalanceRight')}</span>
            <button
              type="button"
              onClick={() => setEqualizer({ mono: !eq.mono })}
              title={t('eqMonoHint')}
              disabled={!heard}
              className={`ml-1 rounded-md px-2 py-0.5 text-[10px] font-bold disabled:opacity-40 ${eq.mono && heard ? 'bg-pink-500 text-white' : 'bg-zinc-200 text-zinc-500 dark:bg-white/10 dark:text-zinc-400'}`}
            >
              {eq.mono && heard ? 'MONO' : 'STEREO'}
            </button>
          </div>
          {naming !== null && (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                saveOwn(naming);
              }}
            >
              <input
                autoFocus
                value={naming}
                onChange={(event) => setNaming(event.target.value)}
                placeholder={t('eqPresetName')}
                className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-xs text-zinc-800 dark:border-white/10 dark:bg-black/30 dark:text-zinc-100"
              />
              <button type="submit" disabled={!naming.trim()} className="rounded-lg bg-pink-500 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40">{t('save')}</button>
              <button type="button" onClick={() => setNaming(null)} className="rounded-lg border border-zinc-200 px-2 py-1.5 text-xs text-zinc-500 dark:border-white/10">{t('cancel')}</button>
            </form>
          )}
          {problem && <FailureNote compact failure={problem} onClose={() => setProblem(null)} />}
        </div>
      </div>
    </div>
  );
};
