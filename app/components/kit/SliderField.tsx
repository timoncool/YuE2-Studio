import React from 'react';
import { useI18n } from '../../context/I18nContext';
import { createTextStrings } from '../../i18n/ruFixCreateText';
import { NumberField } from '../NumberField';
import { FieldLabel } from './FieldLabel';

/** An empty value displays the engine default until the slider or value field is changed. */
export function SliderField({ label, hint, value, fallback, min, max, step, suffix, onChange, disabled, format }: {
  label: string;
  hint?: string;
  value: string;
  fallback: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  format?: (value: number) => string;
}) {
  const { language } = useI18n();
  const isDefault = value.trim() === '';
  const current = isDefault ? fallback : Number(value);
  const shown = Number.isFinite(current) ? current : fallback;
  const decimals = step < 1 ? String(step).split('.')[1]?.length ?? 1 : 0;
  return (
    <div className={disabled ? 'opacity-50' : undefined}>
      <div className="flex items-baseline justify-between gap-2">
        <FieldLabel hint={hint}>{label}</FieldLabel>
        <span className="flex items-center text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
          <NumberField value={shown} min={min} max={max} step={step} label={label} disabled={disabled}
            format={format ?? (number => `${number.toFixed(decimals)}${suffix ?? ''}`)} onChange={number => onChange(String(number))} />
          {isDefault && <span className="ml-1 text-zinc-400" title={createTextStrings[language].sliderEngineDefault}>·</span>}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        disabled={disabled}
        aria-label={label}
        onChange={event => onChange(event.target.value)}
        className="mt-1.5 h-1 w-full cursor-pointer accent-pink-500"
      />
    </div>
  );
}
