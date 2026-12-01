import React from 'react';
import { Select, type SelectOption } from './Select';

export function Segments<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: (SelectOption & { value: T; marked?: boolean })[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <>
      <div className="@[480px]:hidden">
        <Select value={value} options={options} onChange={onChange} label={label} />
      </div>
      <div className="hidden gap-1 rounded-lg bg-zinc-100 p-1 @[480px]:flex dark:bg-black/30" role="radiogroup" aria-label={label}>
        {options.map((option, index) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            tabIndex={value === option.value ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={event => {
              const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
                : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
              if (!offset) return;
              event.preventDefault();
              const next = (index + offset + options.length) % options.length;
              onChange(options[next].value);
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
            }}
            className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-[11px] font-semibold transition-colors ${value === option.value ? 'bg-white text-black shadow-xs dark:bg-zinc-700 dark:text-white' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}
          >
            {option.label}
            {option.marked && <span aria-hidden className="ms-1.5 inline-block size-1.5 rounded-full bg-pink-500 align-middle" />}
          </button>
        ))}
      </div>
    </>
  );
}
