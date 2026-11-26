import React from 'react';
import { CircleAlert } from 'lucide-react';

export const FIELD_LABEL_TEXT = 'text-[13px] leading-[18px] font-semibold text-zinc-900 dark:text-zinc-100';
export const FIELD_HINT_TEXT = 'text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400';
export const FIELD_LABEL = `mb-1.5 block ${FIELD_LABEL_TEXT}`;
/** A text field, select or area of a form; `aria-invalid` turns its border red while its `FieldError` is shown. */
export const FIELD_CONTROL =
  'w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 outline-hidden transition-colors focus:border-pink-500 aria-invalid:border-rose-500 disabled:opacity-50 dark:border-white/10 dark:bg-black/25 dark:text-white dark:aria-invalid:border-rose-400';
export const FIELD_HINT = `mb-1.5 -mt-1 block ${FIELD_HINT_TEXT}`;

/** The caption over one field: sentence case, a step above the field's hint and a step below its text. */
export function FieldLabel({ children, hidden }: { children: React.ReactNode; hidden?: boolean }) {
  return <span aria-hidden={hidden} className={FIELD_LABEL}>{children}</span>;
}

/** What a field takes, between its caption and the field. */
export function FieldHint({ children }: { children: React.ReactNode }) {
  return <span className={FIELD_HINT}>{children}</span>;
}

/** What is wrong with the field and how to fix it, right under the field; gone as soon as the field is fixed. */
export function FieldError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="mt-1.5 flex items-start gap-1.5 text-[13px] leading-[18px] font-medium text-rose-600 dark:text-rose-400">
      <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}
