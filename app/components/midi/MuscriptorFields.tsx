import React, { useId } from 'react';
import { useI18n } from '../../context/I18nContext';
import { muscriptorInstruments, muscriptorStrings, type MuscriptorInstrument } from '../../i18n/muscriptor';
import { SecondaryButton } from '../kit/Buttons';
import { FIELD_CONTROL, FIELD_LABEL_TEXT, FieldError, FieldLabel } from '../kit/FieldLabel';

const numbers = {
  max_tokens: { label: 'maxTokens', initial: 2000, format: 'positive' },
  batch_size: { label: 'batchSize', initial: 1, format: 'positive' },
  num_beams: { label: 'beams', initial: 1, format: 'positive' },
  temperature: { label: 'temperature', initial: 1, format: 'temperature' },
  guidance_scale: { label: 'guidance', initial: 1, format: 'decimal' },
  seed: { label: 'seed', initial: 0, format: 'integer' },
} as const;

type NumericKey = keyof typeof numbers;
const numericKeys = Object.keys(numbers) as NumericKey[];
const formats = {
  positive: '1, 2, 3, … ≤ 2147483647',
  integer: '−9007199254740991 … −1, 0, 1 … 9007199254740991',
  temperature: '0, 0.5, 1, … (≥ 0)',
  decimal: '−∞ < x < +∞ (−1.5, 0, 1.5)',
};

type Settings = {
  instruments?: MuscriptorInstrument[];
  prelude_forcing?: boolean;
  do_sample?: boolean;
};
export type MuscriptorDraft = Settings & Partial<Record<NumericKey, string>>;
type MuscriptorOptions = Settings & Partial<Record<NumericKey, number>>;

function validate(value: MuscriptorDraft) {
  const options: MuscriptorOptions = {};
  const invalid: NumericKey[] = [];
  for (const key of numericKeys) {
    const raw = value[key]?.trim();
    if (!raw) continue;
    const { initial, format } = numbers[key];
    const integer = format === 'positive' || format === 'integer';
    const syntax = integer ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
    const parsed = Number(raw);
    if (!syntax.test(raw) || !Number.isFinite(parsed) ||
        (integer && !Number.isSafeInteger(parsed)) ||
        (format === 'positive' && (parsed < 1 || parsed > 2147483647)) ||
        (!integer && (!Number.isFinite(Math.fround(parsed)) ||
          (Math.fround(parsed) === 0 && /[1-9]/.test(raw.split(/e/i, 1)[0])))) ||
        (format === 'temperature' && parsed < 0)) {
      invalid.push(key);
    } else if (parsed !== initial) {
      options[key] = parsed;
    }
  }

  const instruments = muscriptorInstruments.filter(group => value.instruments?.includes(group));
  if (instruments.length) options.instruments = instruments;
  if (value.prelude_forcing === false) options.prelude_forcing = false;
  if (value.do_sample) options.do_sample = true;

  const batch = (options.batch_size ?? 1) > 1;
  const beams = (options.num_beams ?? 1) > 1;
  const batchConflict = batch && value.prelude_forcing !== false;
  const beamConflict = beams && (batch || value.do_sample === true || options.guidance_scale !== undefined);
  return { options, invalid, batchConflict, beamConflict };
}

export function muscriptorOptions(value: MuscriptorDraft): MuscriptorOptions | null | undefined {
  const { options, invalid, batchConflict, beamConflict } = validate(value);
  if (invalid.length || batchConflict || beamConflict) return null;
  return Object.keys(options).length ? options : undefined;
}

export function MuscriptorFields({ value, onChange, disabled = false }: {
  value: MuscriptorDraft;
  onChange: (value: MuscriptorDraft) => void;
  disabled?: boolean;
}) {
  const { language } = useI18n();
  const strings = muscriptorStrings[language];
  const errorId = useId();
  const { options, invalid, batchConflict, beamConflict } = validate(value);
  const selected = options.instruments;
  const summary = {
    className: `${FIELD_LABEL_TEXT} ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`,
    'aria-disabled': disabled,
    tabIndex: disabled ? -1 : 0,
    onClickCapture: (event: React.MouseEvent) => { if (disabled) event.preventDefault(); },
  };
  const validity = (error: boolean) => ({
    'aria-invalid': error,
    'aria-describedby': error ? errorId : undefined,
  });

  return (
    <div className="min-w-0 wrap-anywhere">
      <details>
        <summary {...summary}>{strings.advanced}</summary>
        <div className="mt-3 grid min-w-0 gap-3 text-sm">
          <details>
            <summary {...summary}>
              {strings.instruments} · {selected ? selected.slice(0, 2).map(group => strings.names[group]).join(', ') : strings.all}
              {selected && selected.length > 2 && ` +${selected.length - 2}`}
            </summary>
            <SecondaryButton className="my-2" disabled={!selected || disabled}
              onClick={() => onChange({ ...value, instruments: [] })}>{strings.all}</SecondaryButton>
            <div className="grid max-h-56 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-2 overflow-y-auto p-1">
              {muscriptorInstruments.map(group => (
                <label key={group} className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" disabled={disabled} checked={selected?.includes(group) === true}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      const instruments = muscriptorInstruments.filter(item =>
                        item === group ? checked : selected?.includes(item));
                      onChange({ ...value, instruments });
                    }} />
                  {strings.names[group]}
                </label>
              ))}
            </div>
          </details>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] items-end gap-3">
            {numericKeys.map(key => {
              const { label, initial, format } = numbers[key];
              const conflict = (key === 'batch_size' && (batchConflict || (beamConflict && options.batch_size !== undefined))) ||
                (key === 'num_beams' && beamConflict) ||
                (key === 'guidance_scale' && beamConflict && options.guidance_scale !== undefined);
              return (
                <label key={key} className="min-w-0">
                  <FieldLabel>{strings[label]}</FieldLabel>
                  <input className={FIELD_CONTROL} disabled={disabled} inputMode={format === 'positive' ? 'numeric' : 'decimal'}
                    placeholder={String(initial)} value={value[key] ?? ''} {...validity(invalid.includes(key) || conflict)}
                    onChange={event => onChange({ ...value, [key]: event.currentTarget.value })} />
                </label>
              );
            })}
          </div>
          <label className="flex items-start gap-2">
            <input className="mt-1 aria-invalid:ring-2 aria-invalid:ring-[var(--color-bad)]" type="checkbox" checked={value.prelude_forcing ?? true}
              disabled={disabled} {...validity(batchConflict)}
              onChange={event => onChange({ ...value, prelude_forcing: event.currentTarget.checked })} />
            {strings.prelude}
          </label>
          <label className="flex items-start gap-2">
            <input className="mt-1 aria-invalid:ring-2 aria-invalid:ring-[var(--color-bad)]" type="checkbox" checked={value.do_sample ?? false}
              disabled={disabled} {...validity(beamConflict && value.do_sample === true)}
              onChange={event => onChange({ ...value, do_sample: event.currentTarget.checked })} />
            {strings.sampling}
          </label>
        </div>
      </details>
      <div id={errorId}>
        {invalid.map(key => (
          <FieldError key={key}>{strings[numbers[key].label]}: {formats[numbers[key].format]}</FieldError>
        ))}
        {batchConflict && <FieldError>{strings.batchHint}</FieldError>}
        {beamConflict && <FieldError>{strings.beamHint}</FieldError>}
      </div>
    </div>
  );
}
