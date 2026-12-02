import React from 'react';

/** The tabs of a page: one underlined row, an optional count after each name. Arrow keys move between them. */
export function Tabs<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { value: T; label: string; count?: number }[];
  onChange: (value: T) => void;
  label?: string;
}) {
  const move = (index: number, step: number) => {
    const next = options[(index + step + options.length) % options.length];
    onChange(next.value);
    requestAnimationFrame(() => document.getElementById(tabId(label, next.value))?.focus());
  };
  return (
    <div role="tablist" aria-label={label} className="mb-8 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-zinc-200 pb-1 dark:border-white/10">
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button key={option.value} id={tabId(label, option.value)} type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={event => {
              if (event.key === 'ArrowRight') { event.preventDefault(); move(index, 1); }
              if (event.key === 'ArrowLeft') { event.preventDefault(); move(index, -1); }
            }}
            className={`relative whitespace-nowrap pb-3 text-sm font-bold transition-colors max-md:min-h-11 ${active ? 'text-zinc-900 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'}`}>
            {option.label}
            {option.count !== undefined && <span className="ml-1.5 text-xs font-medium text-zinc-400">{option.count}</span>}
            {active && <div className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-green-500" />}
          </button>
        );
      })}
    </div>
  );
}

const tabId = (label: string | undefined, value: string) => `tab-${label ?? 'tabs'}-${value}`.replace(/\s+/g, '-');
