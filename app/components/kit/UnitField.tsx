import React from 'react';
import { NumberField } from '../NumberField';
import { useI18n } from '../../context/I18nContext';
import { FIELD_HINT_TEXT } from './FieldLabel';

/** A number with its unit after the field: minutes of a pause, seconds of a fade. Typed with a comma or a point,
 * nudged with the arrow keys, kept within `min..max` and to `decimals` places. */
export function UnitField({ label, unit, value, min, max, step, decimals = 1, onChange, disabled }: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const { language } = useI18n();
  const format = (number: number) => new Intl.NumberFormat(language, { maximumFractionDigits: decimals }).format(number);
  return (
    <span className="inline-flex items-center gap-1.5">
      <NumberField look="field" clock={false} decimals={decimals} value={value} min={min} max={max} step={step}
        label={`${label}, ${unit}`} format={format} onChange={onChange} disabled={disabled} className="w-16" />
      <span aria-hidden className={FIELD_HINT_TEXT}>{unit}</span>
    </span>
  );
}
