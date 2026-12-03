import React, { useEffect, useRef, useState } from 'react';

/** Decimals a slider's value is typed with: whole steps take whole numbers, finer steps at least two places. */
export const decimalsOf = (step: number): number => (step >= 1 ? 0 : Math.max(2, String(step).split('.')[1]?.length ?? 2));

/** `2:10` as seconds when `clock` reads times, else the number the text starts with (a comma as the decimal point, a
 * unit after it ignored); NaN for anything else. */
const parse = (text: string, clock: boolean): number => {
  const time = /^\s*(\d+):(\d{1,2})\s*$/.exec(text);
  if (time) return clock ? Number(time[1]) * 60 + Number(time[2]) : NaN;
  const number = /^\s*([-+]?\d*[.,]?\d+)/.exec(text);
  return number ? Number(number[1].replace(',', '.')) : NaN;
};

/**
 * A slider's value, typed. Enter or leaving the field keeps the number within
 * the slider's range; Escape, or text that is not a number, puts back the
 * value it had.
 */
export const NumberField: React.FC<{
  value: number;
  min: number;
  max: number;
  step: number;
  label: string;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  disabled?: boolean;
  className?: string;
  /** `2:10` typed means 130; off where the field counts something other than seconds. */
  clock?: boolean;
  /** Places the value is kept with; by default from the step. */
  decimals?: number;
  /** `inline` sits beside a slider; `field` is a field of its own, as tall as the kit's fields. */
  look?: 'inline' | 'field';
}> = ({ value, min, max, step, label, onChange, format, disabled, className, clock = true, decimals: places, look = 'inline' }) => {
  const decimals = places ?? decimalsOf(step);
  const width = /(^|\s)w-/.test(className ?? '') ? '' : 'w-14 ';
  const shown = format ? format(value) : value.toFixed(decimals);
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs the field too; this keeps that blur from saving what was typed
  const cancelled = useRef(false);
  useEffect(() => setDraft(null), [value]);
  const commit = () => {
    if (draft === null || cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    setDraft(null);
    if (draft.trim() === '' || draft.trim() === shown) return;
    const typed = draft.trim() === '∞' ? 0 : parse(draft, clock);
    if (!Number.isFinite(typed)) return;
    const next = Number(Math.min(max, Math.max(min, typed)).toFixed(decimals));
    if (next !== value) onChange(next);
  };
  const nudge = (direction: 1 | -1) => {
    const next = Number(Math.min(max, Math.max(min, value + direction * step)).toFixed(decimals));
    setDraft(null);
    if (next !== value) onChange(next);
  };
  const looks = look === 'field'
    ? 'h-9 rounded-lg px-2 text-sm text-zinc-900 max-md:h-11 dark:text-white'
    : 'rounded px-1 py-px text-[11px] text-zinc-700 dark:text-zinc-200';
  return (
    <input
      type="text"
      inputMode="decimal"
      role="spinbutton"
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={shown}
      value={draft ?? shown}
      disabled={disabled}
      aria-label={label}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          cancelled.current = true;
          event.currentTarget.blur();
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          nudge(event.key === 'ArrowUp' ? 1 : -1);
        }
      }}
      className={`${width}border border-zinc-200 bg-transparent text-right tabular-nums outline-none transition-colors hover:border-zinc-300 focus:border-pink-400 disabled:opacity-50 dark:border-white/10 dark:hover:border-white/20 ${looks} ${className ?? ''}`}
    />
  );
};
