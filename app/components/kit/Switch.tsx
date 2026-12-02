import React from 'react';
import { FIELD_HINT_TEXT, FIELD_LABEL_TEXT } from './FieldLabel';

/** An on/off setting: the caption as every field's, the switch at the end of its row, the hint under the whole row. */
import { Hint } from './Hint';

export function Switch({ checked, onChange, label, hint, hintMore, disabled }: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  hint?: string;
  hintMore?: string;
  disabled?: boolean;
}) {
  return (
    <div className={disabled ? 'opacity-50' : undefined}>
      <div className="flex items-center justify-between gap-3">
        <span className={`min-w-0 ${FIELD_LABEL_TEXT}`}>{label}{hintMore && <>{' '}<Hint text={hintMore} /></>}</span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          disabled={disabled}
          onClick={() => onChange(!checked)}
          className={`relative h-5 w-10 shrink-0 rounded-full transition-colors after:absolute after:inset-x-0 after:-inset-y-3 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-pink-500 disabled:cursor-not-allowed ${checked ? 'bg-pink-500' : 'bg-zinc-300 dark:bg-zinc-600'}`}
        >
          <span className={`absolute top-[2px] h-4 w-4 rounded-full bg-white shadow-xs transition-all motion-reduce:transition-none ${checked ? 'left-[22px]' : 'left-[2px]'}`} />
        </button>
      </div>
      {hint && <p className={`mt-1 ${FIELD_HINT_TEXT}`}>{hint}</p>}
    </div>
  );
}
