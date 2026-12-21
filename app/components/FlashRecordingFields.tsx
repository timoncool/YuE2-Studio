import { useId } from 'react';
import { flashRecordingPauseWords, flashRecordingWords } from '../i18n/flashRecordingWords';
import type { Language } from '../i18n/translations';
import { applyFlashRecordingPreset, flashRecordingSettings, type FlashRecordingDraft } from '../services/flashRecordingSettings';
import { flashPassesForSteps, flashPresetEdits, type FlashPresetId } from '../services/flashTrainingPresets';
import { Select } from './kit/Select';

type NumericField = {
  [K in keyof FlashRecordingDraft]-?: FlashRecordingDraft[K] extends number | undefined ? K : never
}[keyof FlashRecordingDraft];

const grid = 'grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3';

export function FlashRecordingFields({ draft, onChange, tracks, tokens, disabled, language, labels, control }: {
  draft: FlashRecordingDraft;
  onChange: (next: FlashRecordingDraft) => void;
  tracks: number;
  tokens: number;
  disabled: boolean;
  language: Language;
  labels: Record<'steps' | 'rank' | 'alpha' | 'lr' | 'seed', string>;
  control: string;
}) {
  const words = flashRecordingWords[language];
  const pause = flashRecordingPauseWords[language];
  const pauseHintId = useId();
  const lm = draft.target === 'lm';
  const validation = flashRecordingSettings(draft, tracks);
  const errors = validation.ok ? [] : validation.fields.filter(key => key !== 'tracks');
  const passes = lm ? flashPassesForSteps(tokens, draft.window, draft.steps, draft.score_every) : null;
  const presets: [FlashPresetId, string][] = [
    ['base', words.base], ['hot-approved', words.approved], ['fast', words.fast],
    ['balanced', words.balanced], ['thorough', words.thorough],
  ];
  const inputClass = control + ' min-w-0 w-full aria-invalid:border-red-500';
  const { plan_lm = false, plan_depth = 2, no_bass_patch = false, pause_at = 0 } = draft;
  const values = { ...draft, plan_depth, pause_at };
  const checkbox = (key: 'plan_lm' | 'no_bass_patch' | 'soft', label: string, checked: boolean) =>
    <label className="flex min-w-0 items-center gap-2 break-words text-xs">
      <input name={key} type="checkbox" checked={checked} disabled={disabled}
        aria-invalid={errors.includes(key) || undefined}
        onChange={event => onChange({ ...draft, [key]: event.currentTarget.checked })} />
      {label}
    </label>;
  const field = (key: NumericField, label: string, min = 1, step: number | 'any' = 1, max?: number) =>
    <label className="block min-w-0 break-words text-xs">{label}
      <input name={key} type="number" required disabled={disabled} className={inputClass}
        min={min} step={step} max={max} aria-invalid={errors.includes(key) || undefined}
        aria-describedby={key === 'pause_at' ? pauseHintId : undefined}
        value={Number.isNaN(values[key]) ? '' : values[key]}
        onChange={event => onChange({ ...draft, [key]: event.currentTarget.valueAsNumber })} />
    </label>;

  return <div className="min-w-0 space-y-3">
    <Select<FlashRecordingDraft['adapter_type']> key={String(disabled)} label={words.adapter}
      value={draft.adapter_type} disabled={disabled} inputClassName={inputClass}
      options={[{ value: 'lora', label: 'LoRA' }, { value: 'dora', label: 'DoRA' }, { value: 'lokr', label: 'LoKr' }]}
      onChange={adapter_type => onChange({ ...draft, adapter_type })} />
    {lm && <div role="group" aria-label={words.preset} className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
      <span>{words.preset}</span>
      {presets.map(([id, label]) => <button key={id} type="button"
        disabled={disabled || flashPresetEdits(id, tokens, draft.window, draft.score_every).steps === undefined}
        className="min-w-0 break-words rounded-md border border-[var(--color-border)] px-2 py-1 hover:bg-[var(--color-overlay)] disabled:opacity-50"
        onClick={() => onChange(applyFlashRecordingPreset(draft, id, tokens))}>{label}</button>)}
      {passes !== null && <span>{words.passes}: ≈ {passes.toLocaleString(language, { maximumFractionDigits: 2 })}</span>}
    </div>}
    <div className={grid}>
      {field('steps', labels.steps, 1, 1, pause_at > 0 ? 2147483646 : undefined)}
      {field('rank', labels.rank)}
      {field('alpha', labels.alpha, 0, 'any')}
      {field('lr', labels.lr, 0, 'any')}
      {field('seed', labels.seed, 0)}
      {lm ? field('holdout', words.holdout, 0, 1, tracks > 0 ? tracks - 1 : undefined) : field('accum', words.accum)}
      {draft.adapter_type === 'lokr' && <>
        {field('lokr_dim', words.dimension, 0, 1, 65536)}
        {field('lokr_factor', words.factor, -1, 1, 65536)}
      </>}
    </div>
    <details>
      <summary className="cursor-pointer text-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        aria-disabled={disabled} tabIndex={disabled ? -1 : undefined}
        onClickCapture={event => {
          if (!disabled) return;
          event.preventDefault();
          event.stopPropagation();
        }}>{words.advanced}</summary>
      <div className={grid + ' mt-2'}>
        {field('save_every', words.saveEvery)}
        {field('pause_at', pause.label, 0, 1, draft.steps > 0 ? draft.steps - 1 : undefined)}
        <p id={pauseHintId} className="min-w-0 break-words text-xs">{pause.hint}</p>
        {field('warmup', words.warmup, 0)}
        {field('wd', words.decay, 0, 'any')}
        {field('window', words.window, lm ? 2 : 8)}
        <label className="block min-w-0 break-words text-xs">{words.filter}
          <input name="caption_filter" className={inputClass} disabled={disabled} value={draft.caption_filter}
            aria-invalid={errors.includes('caption_filter') || undefined}
            onChange={event => onChange({ ...draft, caption_filter: event.currentTarget.value })} />
        </label>
        {field('stats_every', words.stats, 0)}
        {checkbox('plan_lm', words.planLm, plan_lm)}
        {plan_lm && field('plan_depth', words.planDepth, 1, 1, 3)}
        {!lm && checkbox('no_bass_patch', words.noBassPatch, no_bass_patch)}
        {lm && <>
          {field('chunk', words.chunk)}
          {field('depth', words.depth, 1, 1, 3)}
          {checkbox('soft', words.soft, draft.soft)}
          {field('abc_dropout', words.dropout, 0, 'any', 1)}
          {field('score_every', words.scoreEvery, 0)}
          {field('score_window', words.scoreWindow, 2)}
        </>}
      </div>
    </details>
    {errors.length > 0 && <p role="alert" className="text-xs">{words.invalid}</p>}
  </div>;
}
