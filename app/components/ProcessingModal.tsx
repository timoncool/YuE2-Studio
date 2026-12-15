import { Select } from './kit/Select';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PrimaryButton } from './kit/Buttons';
import { Dialog } from './kit/Dialog';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { Hint } from './kit/Hint';
import { ErrorNote } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { failureStrings } from '../i18n/failures';
import { AudioWaveform } from './AudioWaveform';
import { AudioCompare } from './kit/AudioCompare';
import { AlertTriangle, Check, Loader2, Plus, RefreshCw, Search, SlidersHorizontal, Trash2, Wand2 } from 'lucide-react';
import { Song } from '../types';
import { processingUnitStrings } from '../i18n/processing';
import { useI18n } from '../context/I18nContext';
import { apiUrl } from '../services/apiBase';
import { SELF_READ } from '../services/studioQueries';
import { activeVersionLabel } from '../services/songDownload';
import { NumberField } from './NumberField';
import Combobox from './kit/Combobox';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import { SoundSource, type SoundPick } from './kit/SoundSource';

/**
 * Processing a finished track: noise reduction, the Spectral Lifter, vocal
 * naturalising and mastering to a reference. The result is a preview heard
 * against the original. The preview can be saved as a separate library take.
 */

interface ProcessingModalProps {
  song: Song;
  onClose: () => void;
  onKept: (take: Song) => void;
}

interface Run {
  song_id: string;
  stages: string[];
  stage: string | null;
  done: boolean;
  error: string | null;
  preview_ready: boolean;
}

/** A VST3 plugin the host found installed. */
interface VstPlugin {
  name: string;
  vendor: string;
  path: string;
}

function vstModuleKey(path: string): string {
  // The system scan may return the binary inside a bundle previously picked as a folder.
  return path.replace(/\\/g, '/').toLowerCase().replace(/\/([^/]+\.vst3)\/contents\/[^/]+-win\/\1$/, '/$1');
}

/** One plugin of the chain, with the settings its window saved. */
interface VstSlot {
  path: string;
  name: string;
  state_id?: string | null;
  enabled: boolean;
}

const CARD = 'rounded-xl border border-zinc-200 p-3 dark:border-white/10';
const CONTROL = FIELD_CONTROL;

const Toggle: React.FC<{ checked: boolean; onChange: (value: boolean) => void; label: string; hint: string; hintMore?: string }> = ({ checked, onChange, label, hint, hintMore }) => (
  <div className="flex items-start justify-between gap-3">
    <div className="min-w-0">
      <p className="text-sm font-semibold text-zinc-900 dark:text-white">{label}{hintMore && <>{' '}<Hint text={hintMore} /></>}</p>
      <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">{hint}</p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative mt-0.5 h-5 w-10 shrink-0 rounded-full transition-colors ${checked ? 'bg-pink-500' : 'bg-zinc-300 dark:bg-zinc-600'}`}
    >
      <span className={`absolute top-[2px] h-4 w-4 rounded-full bg-white shadow-xs transition-all ${checked ? 'left-[22px]' : 'left-[2px]'}`} />
    </button>
  </div>
);

const Slider: React.FC<{ label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void; format?: (value: number) => string }> = ({ label, value, min, max, step, onChange, format }) => (
  <div className="mt-2">
    <div className="flex items-baseline justify-between text-[11px] text-zinc-600 dark:text-zinc-300">
      <span>{label}</span>
      <NumberField value={value} min={min} max={max} step={step} label={label} format={format ?? (number => number.toFixed(2))} onChange={onChange} />
    </div>
    <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={event => onChange(Number(event.target.value))} className="mt-1 h-1 w-full cursor-pointer accent-pink-500" />
  </div>
);

export const ProcessingModal: React.FC<ProcessingModalProps> = ({ song, onClose, onKept }) => {
  const { t, language } = useI18n();
  const tt = t as unknown as (key: string) => string;

  const [denoiseOn, setDenoiseOn] = useState(false);
  const [denoiseStrength, setDenoiseStrength] = useState(0.4);
  const [lifterOn, setLifterOn] = useState(false);
  const [lifterGate, setLifterGate] = useState(0.3);
  const [shimmer, setShimmer] = useState(6);
  const [highBand, setHighBand] = useState(0);
  const [punch, setPunch] = useState(0);
  const [naturalizeOn, setNaturalizeOn] = useState(false);
  const [naturalizeAmount, setNaturalizeAmount] = useState(0.5);
  const [harmonizeOn, setHarmonizeOn] = useState(false);
  const [harmonizePreset, setHarmonizePreset] = useState('mixture');
  const [harmonizeLead, setHarmonizeLead] = useState(1);
  const [stems, setStems] = useState<string[]>([]);
  const [stemSource, setStemSource] = useState('');
  const [remixOn, setRemixOn] = useState(true);
  const [stemLevels, setStemLevels] = useState<Record<string, number>>({});
  const [vstOn, setVstOn] = useState(false);
  const [vstAvailable, setVstAvailable] = useState(false);
  const [vstPlugins, setVstPlugins] = useState<VstPlugin[] | null>(null);
  const [vstChain, setVstChain] = useState<VstSlot[]>([]);
  const [vstPick, setVstPick] = useState('');
  const [customVst, setCustomVst] = useState(false);
  const [scanning, setScanning] = useState(false);
  const vstScan = useRef<AbortController | null>(null);
  const [masterOn, setMasterOn] = useState(false);
  const [regionOn, setRegionOn] = useState(false);
  const [regionStart, setRegionStart] = useState('0');
  const [regionEnd, setRegionEnd] = useState('');
  const [sourceDuration, setSourceDuration] = useState(0);
  const [normalizeOn, setNormalizeOn] = useState(false);
  const [peakClip, setPeakClip] = useState(10);
  const [referencePick, setReferencePick] = useState<SoundPick | null>(null);

  const [run, setRun] = useState<Run | null>(null);
  // what the running preview was made with, fixed when it starts
  const [runLabel, setRunLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [keeping, setKeeping] = useState(false);
  const kept = useRef(false);

  // Which stems this track already has: the choice of what the stages read
  // only exists once a split has been made.
  useEffect(() => {
    const controller = new AbortController();
    setStems([]);
    setStemSource('');
    setStemLevels({});
    setRemixOn(true);
    void fetch(`/v1/library/songs/${encodeURIComponent(song.id)}/stems`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        return response.json() as Promise<{ stems: string[] }>;
      })
      .then(body => { if (!controller.signal.aborted) setStems(body.stems || []); })
      .catch(() => { /* no selectable stems */ });
    return () => controller.abort();
  }, [song.id]);

  useEffect(() => {
    void fetch('/v1/processing/vst')
      .then(async response => {
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        return response.json() as Promise<{ available: boolean; custom?: boolean; plugins: VstPlugin[] | null }>;
      })
      .then(body => {
        setVstAvailable(body.available);
        setCustomVst(!!body.custom);
        setVstPlugins(body.plugins);
      })
      .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem)));
  }, []);

  useEffect(() => () => vstScan.current?.abort(), []);

  const cancelVstScan = () => {
    vstScan.current?.abort();
    vstScan.current = null;
    setScanning(false);
  };

  const scanVst = async (action: 'scan' | 'add' | 'clear' = 'scan') => {
    if (scanning || vstScan.current) return;
    const controller = action === 'scan' ? new AbortController() : null;
    vstScan.current = controller;
    setScanning(true);
    setError(null);
    try {
      const response = controller
        ? await fetch('/v1/processing/vst/scan', { method: 'POST', signal: controller.signal })
        : await fetch('/v1/processing/vst/folders', { method: action === 'clear' ? 'DELETE' : 'POST' });
      const body = await response.json().catch(() => ({}));
      if (controller?.signal.aborted) return;
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      if (body.plugins !== null && !Array.isArray(body.plugins)) throw new Error('The VST3 response did not contain a plugin list.');
      const plugins: VstPlugin[] | null = body.plugins;
      setVstPlugins(plugins);
      setVstPick(pick => {
        if (!pick || !plugins) return '';
        const exact = plugins.find(plugin => plugin.path === pick);
        if (exact) return exact.path;
        const module = vstModuleKey(pick);
        return plugins.find(plugin => vstModuleKey(plugin.path) === module)?.path ?? '';
      });
      if (action !== 'scan') {
        setCustomVst(!!body.custom);
      }
    } catch (problem) {
      if (!controller?.signal.aborted) {
        setError(problem instanceof Error ? problem.message : String(problem));
      }
    } finally {
      if (!controller?.signal.aborted) {
        vstScan.current = null;
        setScanning(false);
      }
    }
  };

  const addVst = () => {
    const plugin = vstPlugins?.find(entry => entry.path === vstPick);
    if (!plugin) return;
    setVstChain(chain => [...chain, { path: plugin.path, name: plugin.name, state_id: null, enabled: true }]);
    setVstPick('');
  };

  // the plugin's own window; its settings are saved into the slot when it closes
  const configureVst = async (index: number) => {
    const slot = vstChain[index];
    setError(null);
    try {
      const response = await fetch('/v1/processing/vst/editor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: slot.path, state_id: slot.state_id ?? null }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setVstChain(chain => chain.map((entry, position) => (position === index ? { ...entry, state_id: body.state_id } : entry)));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  // polling while a run works
  const running = Boolean(run && !run.done);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      void fetch('/v1/processing', { headers: SELF_READ })
        .then(async response => {
          if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
          return response.json() as Promise<{ run: Run | null }>;
        })
        .then(body => setRun(body.run))
        .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem)));
    }, 500);
    return () => window.clearInterval(timer);
  }, [running]);

  // a preview nobody kept goes when the window closes
  useEffect(() => () => {
    if (!kept.current) void fetch('/v1/processing/discard', { method: 'POST' }).catch(() => undefined);
  }, []);

  const reference = referencePick && { type: 'song', song_id: referencePick.songId };
  const referenceTitle = referencePick?.title;
  const vstReady = vstChain.some(slot => slot.enabled);
  const nothing = !denoiseOn && !lifterOn && !naturalizeOn && !(vstOn && vstReady) && !masterOn && !normalizeOn && !harmonizeOn && !(remixOn && stemSource && !regionOn);
  const startSeconds = Number(regionStart);
  const endSeconds = Number(regionEnd);
  const regionValid = regionStart !== '' && regionEnd !== '' && Number.isFinite(startSeconds) &&
    Number.isFinite(endSeconds) && startSeconds >= 0 && endSeconds > startSeconds &&
    (!sourceDuration || endSeconds <= sourceDuration);
  const ready = !nothing && (!masterOn || Boolean(reference)) && (!regionOn || regionValid);

  const start = async () => {
    if (!ready || running) return;
    setError(null);
    setRunLabel(label());
    const request: Record<string, unknown> = {};
    // a stem chosen is the source; a remix is only ever sent with one, which
    // is the arrangement the stages above are meant for
    if (stemSource) request.source = { stem: stemSource };
    if (denoiseOn) request.denoise = { strength: denoiseStrength };
    if (lifterOn) request.lifter = { denoise_strength: lifterGate, shimmer_reduction_db: shimmer, hf_mix: highBand, transient_boost: punch };
    if (naturalizeOn) request.naturalize = { amount: naturalizeAmount };
    if (harmonizeOn) request.harmonize = { preset: harmonizePreset, lead_gain: harmonizeLead, limit: true };
    if (vstOn && vstReady) request.vst = vstChain;
    if (remixOn && stemSource && !regionOn) {
      // only the stems that were actually moved are sent, so a level left
      // alone keeps the level the separator gave it
      const levels: Record<string, number> = {};
      for (const [stem, level] of Object.entries(stemLevels)) if (level !== 1) levels[stem] = level;
      request.remix = { levels, limit: true };
    }
    if (masterOn && reference) request.master = reference;
    if (regionOn) request.region = { start_seconds: startSeconds, end_seconds: endSeconds };
    if (normalizeOn) request.normalize = { peak_clip: peakClip };
    try {
      const response = await fetch(`/v1/library/songs/${encodeURIComponent(song.id)}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setRun({ song_id: song.id, stages: [], stage: null, done: false, error: null, preview_ready: false });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  // names the version, its downloaded file and the line above the comparison
  const label = () => {
    const parts: string[] = [];
    if (stemSource) parts.push(`${t('processStems')}: ${t(`stem_${stemSource}` as never) || stemSource}`);
    if (denoiseOn) parts.push(`${t('processDenoise')} ${denoiseStrength.toFixed(2)}`);
    if (lifterOn) {
      const values = [lifterGate.toFixed(2), `${shimmer.toFixed(1)} dB`];
      if (highBand > 0) values.push(`${t('processHighBand')} ${highBand.toFixed(2)}`);
      if (punch > 0) values.push(`${t('processPunch')} ${punch.toFixed(2)}`);
      parts.push(`${t('processLifter')} (${values.join(', ')})`);
    }
    if (naturalizeOn) parts.push(`${t('processNaturalize')} ${naturalizeAmount.toFixed(2)}`);
    if (harmonizeOn) parts.push(`${t('processHarmonize')} ${t(harmonizePreset === 'satb' ? 'processPresetSatb' : harmonizePreset === 'thirds' ? 'processPresetThirds' : 'processPresetMixture')}`);
    if (vstOn && vstReady) parts.push(`VST (${vstChain.filter(slot => slot.enabled).map(slot => slot.name).join(', ')})`);
    if (masterOn) parts.push(referenceTitle ? `${t('processStage_master')} · ${referenceTitle}` : t('processStage_master'));
    if (normalizeOn) parts.push(`${t('processStage_normalize')} (${t('peakClipLabel').toLowerCase()} ${peakClip} ${processingUnitStrings[language].perMillion})`);
    // a processed version processed again carries its whole chain
    const earlier = activeVersionLabel(song);
    return [earlier, parts.join(' + ')].filter(Boolean).join(' → ');
  };

  const keep = async () => {
    setKeeping(true);
    try {
      const response = await fetch('/v1/processing/keep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: runLabel }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      kept.current = true;
      onKept(mapNativeLibrarySong(body));
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setKeeping(false);
    }
  };

  const preview = Boolean(run?.done && run.preview_ready);
  const failed = run?.done && run.error;
  // one address per preview, fixed when it arrives, so re-renders do not reload it
  const previewUrl = useMemo(() => (preview ? apiUrl(`/v1/processing/preview?t=${Date.now()}`) : ''), [preview]);

  return (
    <Dialog title={<><Wand2 size={17} className="text-pink-500" aria-hidden="true" /> {t('processTitle')}</>}
      closeLabel={t('cancel')} onClose={onClose}>
        <div className="space-y-3 overflow-y-auto p-5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{song.title}</p>
            {activeVersionLabel(song) && <p className="truncate text-[11px] text-zinc-500" title={activeVersionLabel(song) ?? ''}>{activeVersionLabel(song)}</p>}
          </div>
          <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('processHint')}</p>

          {!preview && (
            <fieldset disabled={running} className="space-y-3 disabled:opacity-60">
              {stems.length > 0 && (
                <section className={CARD}>
                  <p className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">{t('processStems')}</p>
                  <p className="mt-1 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{t('processStemsHint')}</p>
                  <label className="mt-3 block text-xs font-medium text-zinc-700 dark:text-zinc-200">
                    {t('processProcessWhat')}
                    <Select className="mt-1 w-full" value={stemSource} label={t('processProcessWhat')} onChange={setStemSource}
                      options={[{ value: '', label: t('processWholeMix') },
                        ...stems.map(stem => ({ value: stem, label: t(`stem_${stem}` as never) || stem }))]} />
                  </label>
                  {stemSource && !regionOn && (
                    <div className="mt-3 space-y-2">
                      <Toggle
                        checked={remixOn}
                        onChange={setRemixOn}
                        label={t('processRemix')}
                        hint={t('processRemixHint')}
                      />
                      {remixOn && stems.map(stem => (
                        <Slider
                          key={stem}
                          label={`${t('processStemLevel')} · ${t(`stem_${stem}` as never) || stem}`}
                          value={stemLevels[stem] ?? 1}
                          min={0}
                          max={1.5}
                          step={0.05}
                          onChange={level => setStemLevels(levels => ({ ...levels, [stem]: level }))}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )}
              <section className={CARD}>
                <Toggle checked={regionOn} onChange={setRegionOn} label={t('processRegion')} hint={t('processRegionHint')} />
                {regionOn && <>
                  <audio src={song.audioUrl} preload="metadata" onLoadedMetadata={event => {
                    const seconds = event.currentTarget.duration;
                    if (Number.isFinite(seconds) && seconds > 0) setSourceDuration(seconds);
                  }} />
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <label className="text-xs">{t('processRegionStart')}
                      <input className={CONTROL} type="number" min={0} max={sourceDuration || undefined} step="any" value={regionStart}
                        onChange={event => setRegionStart(event.currentTarget.value)} />
                    </label>
                    <label className="text-xs">{t('processRegionEnd')}
                      <input className={CONTROL} type="number" min={0} max={sourceDuration || undefined} step="any" value={regionEnd}
                        onChange={event => setRegionEnd(event.currentTarget.value)} />
                    </label>
                  </div>
                  {song.audioUrl && sourceDuration > 0 && <div className="relative mt-2">
                    <AudioWaveform url={song.audioUrl} duration={sourceDuration} currentTime={0} />
                    {regionValid && <div className="pointer-events-none absolute inset-y-0 border-x border-pink-600 bg-pink-500/20"
                      style={{ left: `${100 * startSeconds / sourceDuration}%`, width: `${100 * (endSeconds - startSeconds) / sourceDuration}%` }} />}
                  </div>}
                </>}
              </section>
              <section className={CARD}>
                <Toggle checked={denoiseOn} onChange={setDenoiseOn} label={t('processDenoise')} hint={t('processDenoiseHint')} />
                {denoiseOn && <Slider label={t('processStrength')} value={denoiseStrength} min={0.05} max={1} step={0.05} onChange={setDenoiseStrength} />}
              </section>

              <section className={CARD}>
                <Toggle checked={lifterOn} onChange={setLifterOn} label={t('processLifter')} hint={t('processLifterHint')} />
                {lifterOn && (
                  <>
                    <Slider label={t('processLifterGate')} value={lifterGate} min={0} max={1} step={0.05} onChange={setLifterGate} />
                    <Slider label={t('processShimmer')} value={shimmer} min={0} max={12} step={0.5} onChange={setShimmer} format={value => `${value.toFixed(1)} dB`} />
                    <Slider label={t('processHighBand')} value={highBand} min={0} max={0.5} step={0.05} onChange={setHighBand} />
                    <Slider label={t('processPunch')} value={punch} min={0} max={1} step={0.05} onChange={setPunch} />
                  </>
                )}
              </section>

              <section className={CARD}>
                <Toggle checked={naturalizeOn} onChange={setNaturalizeOn} label={t('processNaturalize')} hint={t('processNaturalizeHint')} />
                {naturalizeOn && <Slider label={t('processAmount')} value={naturalizeAmount} min={0.05} max={1} step={0.05} onChange={setNaturalizeAmount} />}
              </section>

              <section className={CARD}>
                <Toggle checked={harmonizeOn} onChange={setHarmonizeOn} label={t('processHarmonize')} hint={t('processHarmonizeHint')} />
                {harmonizeOn && (
                  <div className="mt-3 space-y-2">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-200">
                      {t('processRegistration')}
                      <Select className="mt-1 w-full" value={harmonizePreset} onChange={setHarmonizePreset}
                        label={t('processRegistration')} options={[
                          { value: 'mixture', label: t('processPresetMixture') },
                          { value: 'satb', label: t('processPresetSatb') },
                          { value: 'thirds', label: t('processPresetThirds') },
                        ]} />
                    </label>
                    <Slider label={t('processLeadLevel')} value={harmonizeLead} min={0.2} max={1} step={0.05} onChange={setHarmonizeLead} />
                  </div>
                )}
              </section>

              <section className={CARD}>
                <Toggle checked={vstOn} onChange={setVstOn} label={t('processVst')} hint={t('processVstHint')} />
                {vstOn && (
                  <div className="mt-3 space-y-2">
                    {vstAvailable && <div className="flex flex-wrap gap-3 text-xs">
                      <button type="button" className="font-semibold hover:text-pink-500" onClick={() => void scanVst('add')} disabled={scanning}>
                        + {t('processVstFolder')}
                      </button>
                      {customVst && <button type="button" className="text-zinc-500 hover:text-pink-500" onClick={() => void scanVst('clear')} disabled={scanning}>
                        {t('processVstForget')}
                      </button>}
                    </div>}
                    {!vstAvailable ? (
                      <Notice variant="plain" role={null} text={t('processVstMissing')} />
                    ) : vstPlugins === null ? (
                      <button type="button" onClick={() => vstScan.current ? cancelVstScan() : void scanVst()} disabled={scanning && !vstScan.current} className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 dark:border-white/10 dark:text-zinc-200">
                        {scanning ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                        {vstScan.current ? t('processVstCancelScan') : scanning ? t('processVstScanning') : t('processVstScan')}
                      </button>
                    ) : (
                      <>
                        {vstChain.map((slot, index) => (
                          <div key={`${slot.path}-${index}`} className="flex items-center gap-2 rounded-lg border border-zinc-200 px-2 py-1.5 dark:border-white/10">
                            <input type="checkbox" checked={slot.enabled} onChange={event => setVstChain(chain => chain.map((entry, position) => (position === index ? { ...entry, enabled: event.target.checked } : entry)))} className="accent-pink-500" aria-label={slot.name} />
                            <span className="min-w-0 flex-1 truncate text-xs text-zinc-800 dark:text-zinc-200" title={slot.path}>{index + 1}. {slot.name}</span>
                            {slot.state_id && <Check size={12} className="shrink-0 text-emerald-500" aria-label={t('processVstConfigured')} />}
                            <button type="button" onClick={() => void configureVst(index)} className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-pink-500">
                              <SlidersHorizontal size={12} />{t('processVstConfigure')}
                            </button>
                            <button type="button" onClick={() => setVstChain(chain => chain.filter((_, position) => position !== index))} className="shrink-0 text-zinc-400 hover:text-rose-500" aria-label={t('processVstRemove')}>
                              <Trash2 size={12} />
                            </button>
                          </div>
                        ))}
                        {vstPlugins.length === 0 ? (
                          <p className="text-[11px] text-zinc-500">{t('processVstNone')}</p>
                        ) : (
                          <div className="flex items-center gap-2">
                            <Combobox value={vstPick} onChange={setVstPick} className="min-w-0 flex-1" inputClassName={CONTROL} label={t('processVstChoose')}
                              options={[{ value: '', label: t('processVstChoose') }, ...vstPlugins.map(plugin => ({ value: plugin.path, label: plugin.vendor ? `${plugin.name} · ${plugin.vendor}` : plugin.name }))]} />
                            <button type="button" onClick={addVst} disabled={!vstPick} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-200 px-3 py-2 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200">
                              <Plus size={13} />{t('processVstAdd')}
                            </button>
                          </div>
                        )}
                        <button type="button" onClick={() => vstScan.current ? cancelVstScan() : void scanVst()} disabled={scanning && !vstScan.current} className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-pink-500">
                          {scanning ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}{vstScan.current ? t('processVstCancelScan') : scanning ? t('processVstScanning') : t('processVstRescan')}
                        </button>
                        {!vstReady && <Notice variant="plain" text={t('processVstEmpty')} />}
                      </>
                    )}
                  </div>
                )}
              </section>

              <section className={CARD}>
                <Toggle checked={masterOn} onChange={setMasterOn} label={t('processMaster')} hint={t('processMasterHint')} />
                {masterOn && (
                  <div className="mt-3 space-y-2">
                    <SoundSource place="master-reference" label={t('processMaster')} showLabel={false}
                      sources={['library', 'file']} none={t('processReferenceNone')} value={referencePick}
                      onChange={setReferencePick} disabled={running} exclude={[song.id]} />
                  </div>
                )}
              </section>
              <section className={CARD}>
                <Toggle checked={normalizeOn} onChange={setNormalizeOn} label={t('processNormalize')} hint={t('processNormalizeHint')} hintMore={t('processNormalizeHintMore')} />
                {normalizeOn && <Slider label={t('peakClipLabel')} value={peakClip} min={0} max={30} step={1} onChange={setPeakClip} />}
              </section>
            </fieldset>
          )}

          {running && (
            <p className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-200">
              <Loader2 size={15} className="animate-spin text-pink-500" />
              {run?.stage === 'harmonize' ? t('processHarmonize') : run?.stage === 'remix' ? t('processRemix') : run?.stage ? tt(`processStage_${run.stage}`) : t('processTitle')}
            </p>
          )}

          {preview && (
            <>
              <p className="text-xs leading-5 text-zinc-700 dark:text-zinc-200">
                <span className="font-semibold">{t('processApplied')}:</span> {runLabel}
              </p>
              <AudioCompare original={song.audioUrl ?? ''} processed={previewUrl} />
            </>
          )}

          {(error || failed) && (
            <ErrorNote text={failureStrings[language].process} detail={error || run?.error} />
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-4 dark:border-white/10">
          {preview ? (
            <>
              <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
                {t('processDiscard')}
              </button>
              <PrimaryButton type="button" onClick={() => void keep()} disabled={keeping}>
                {keeping ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} {t('processKeep')}
              </PrimaryButton>
            </>
          ) : (
            <>
              {nothing && <span className="mr-auto self-center text-[11px] text-zinc-500">{t('processNothing')}</span>}
              <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
                {t('cancel')}
              </button>
              <PrimaryButton type="button" onClick={() => void start()} disabled={!ready || running}>
                {running ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />} {t('processStart')}
              </PrimaryButton>
            </>
          )}
        </div>
    </Dialog>
  );
};

/**
 * Before and after, playing together with one of them heard: switching keeps
 * the position, so the difference is the only thing that changes.
 */
