import React from 'react';
import { AudioLines, Download, Loader2, Scissors } from 'lucide-react';
import type { DjDeck } from '../../services/djMixer';
import { djEngineReady, type DjSeparationEngine, type DjSeparationStatus } from '../../services/djSeparation';
import { stemOf } from '../../services/songStems';
import { useI18n } from '../../context/I18nContext';
import { djStemName, djStrings } from '../../i18n/dj';
import { SecondaryButton } from '../kit/Buttons';
import { ErrorNote } from '../kit/ErrorNote';
import { SliderField } from '../kit/SliderField';
import { Switch } from '../kit/Switch';

export type DjStemError = { detail: string; retry: () => void; disabled?: boolean };

export const DjStemControls: React.FC<{
  deck: DjDeck;
  side: 'A' | 'B';
  separation: DjSeparationStatus | null;
  installing: DjSeparationEngine | null;
  actionBusy: boolean;
  error: DjStemError | null;
  onInstall: (engine: DjSeparationEngine) => void;
  onSeparate: (engine: DjSeparationEngine) => void;
  onCancel: (songId: string) => void;
}> = ({ deck, side, separation, installing, actionBusy, error, onInstall, onSeparate, onCancel }) => {
  const s = djStrings[useI18n().language];
  const state = deck.state;
  if (!state.song) return null;
  const engines: DjSeparationEngine[] = ['htdemucs', 'roformer'];
  if (typeof separation?.engines?.bs_roformer_sw?.ready === 'boolean') engines.push('bs_roformer_sw');
  if (typeof separation?.engines?.deformer_s?.ready === 'boolean') engines.push('deformer_s');
  if (typeof separation?.engines?.deformer_m?.ready === 'boolean') engines.push('deformer_m');
  const engineNames: Record<DjSeparationEngine, string> = {
    htdemucs: s.sixStems,
    roformer: s.vocalsInstrumental,
    bs_roformer_sw: 'BS-RoFormer-SW (6)',
    deformer_s: 'DeFormer S (12)',
    deformer_m: 'DeFormer M (12)',
  };
  const busy = actionBusy || Boolean(separation?.run && !separation.run.done) || installing !== null;
  const run = separation?.run?.song_id === state.song.id ? separation.run : null;
  const downloading = installing !== null && separation?.download?.scope === 'separation' ? separation.download : null;
  const progress = downloading && downloading.total_bytes > 0
    ? Math.min(100, Math.round(downloading.downloaded_bytes / downloading.total_bytes * 100)) : null;
  return (
    <div className="mt-3 rounded-lg border border-sky-400/20 bg-black/30 p-3" data-testid={'dj-stems-' + side}>
      <div className="mb-2 flex items-center gap-2 text-xs font-bold tracking-wide text-zinc-200">
        <AudioLines size={15} className="text-sky-400" /> {s.liveStems}
        <span className="ml-auto text-[10px] font-normal text-zinc-400">
          {state.stems.length ? s.separatedChannels(state.stems.length) : s.noSeparated}
        </span>
      </div>
      {state.stems.length > 0 && (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {(['original', 'all', 'vocals', 'instrumental', 'bass', 'drums'] as const).map(preset => {
              const available = preset === 'original' || preset === 'all' ||
                (preset === 'instrumental'
                  ? state.stems.some(stem => stem.label !== 'vocals')
                  : state.stems.some(stem => stem.label === preset));
              const label = s.presets[preset];
              return (
                <SecondaryButton key={preset} disabled={!available} onClick={() => deck.stemPreset(preset)}
                  className={preset === 'original' && !state.stemMode ? 'bg-sky-500/20' : undefined}
                  title={available ? s.mixPreset(label) : s.presetMissing}>
                  {label}
                </SecondaryButton>
              );
            })}
          </div>
          <Switch checked={state.stemMode} label={s.playStems} onChange={checked => deck.setStemMode(checked)} />
          {state.stemMode && <div className="mt-2 grid gap-1.5 lg:grid-cols-2">
            {state.stems.map(stem => (
              <div key={stem.id} role="group" aria-label={djStemName(s, stem.label)} className="flex min-w-0 items-center gap-1">
                <div className="min-w-0 flex-1">
                  <SliderField label={djStemName(s, stem.label)} value={String(Math.round(stem.level * 100))}
                    fallback={100} min={0} max={150} step={1} suffix="%"
                    onChange={value => deck.updateStem(stem.id, { level: Number(value) / 100 })} />
                </div>
                <SecondaryButton className={stem.mute ? 'bg-rose-500/30' : undefined} aria-pressed={stem.mute}
                  onClick={() => deck.updateStem(stem.id, { mute: !stem.mute })} title={s.mute} aria-label={s.mute}>M</SecondaryButton>
                <SecondaryButton className={stem.solo ? 'bg-sky-500/30' : undefined} aria-pressed={stem.solo}
                  onClick={() => deck.updateStem(stem.id, { solo: !stem.solo })} title={s.solo} aria-label={s.solo}>S</SecondaryButton>
                <SecondaryButton title={s.resetStem} aria-label={s.resetStem} onClick={() => deck.updateStem(stem.id, { level: 1 })}>
                  {s.reset}
                </SecondaryButton>
              </div>
            ))}
          </div>}
        </>
      )}
      {stemOf(state.song) === null && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-white/10 pt-2">
          {engines.map(engine => {
            const ready = djEngineReady(separation, engine);
            const name = engineNames[engine];
            const label = ready ? s.separate(name) : s.installEngine(name);
            return (
              <SecondaryButton key={engine} disabled={busy || !separation} onClick={() => ready ? onSeparate(engine) : onInstall(engine)}>
                {installing === engine ? <Loader2 size={14} className="animate-spin" aria-hidden /> : ready ? <Scissors size={14} aria-hidden /> : <Download size={14} aria-hidden />}
                {installing === engine ? s.installing(name) : label}
              </SecondaryButton>
            );
          })}
          {!separation && !error && <span role="status" className="text-[11px] text-zinc-400">{s.checkingEngines}</span>}
          {run && !run.done && <>
            <span role="status" className="flex items-center gap-1 text-[11px] text-sky-300">
              <Loader2 size={13} className="animate-spin" aria-hidden /> {s[run.stage]}
            </span>
            <SecondaryButton disabled={actionBusy} onClick={() => onCancel(run.song_id)}>{s.cancel}</SecondaryButton>
          </>}
        </div>
      )}
      {installing && progress !== null && (
        <div className="mt-2 rounded border border-sky-500/20 bg-sky-500/5 p-2 text-[11px] text-sky-200" role="status">
          <span className="font-mono tabular-nums">{progress}%</span>
        </div>
      )}
      {error && <div className="mt-2">
        <ErrorNote compact text={s.separationFailed} detail={error.detail}
          action={{ label: s.retry, run: error.retry, disabled: error.disabled }} />
      </div>}
    </div>
  );
};
