import React, { type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { FIELD_HINT_TEXT } from './FieldLabel';

export const LINK_CHOICE_TITLE = 'text-sm font-semibold';

/** Ссылка-выбор из двух–трёх внешних путей: заголовок и строка пояснения */
export function LinkChoice({ href, title, detail, meta, variant = 'default' }: {
  href: string;
  title: string;
  detail: ReactNode;
  meta?: ReactNode;
  variant?: 'default' | 'neutral';
}) {
  const neutral = variant === 'neutral';
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={neutral
        ? 'group flex h-full min-w-0 items-start gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-4 text-left text-zinc-900 hover:border-zinc-400 hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-800 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-100 dark:hover:border-zinc-500 dark:hover:bg-zinc-800 dark:focus-visible:outline-zinc-200'
        : 'group flex items-start gap-2.5 px-3 py-2.5 text-left h-full rounded-lg max-sm:min-h-11 border border-zinc-300 dark:border-zinc-600 text-zinc-700 dark:text-zinc-200 hover:border-pink-500 outline-none focus-visible:ring-2 focus-visible:ring-pink-500'}
    >
      <span className="min-w-0 flex-1">
        <span className={'block ' + LINK_CHOICE_TITLE + (neutral ? '' : ' group-hover:text-pink-500')}>{title}</span>
        {meta}
        <span className={neutral ? 'mt-1 block ' + FIELD_HINT_TEXT : 'block text-xs text-zinc-500 dark:text-zinc-400'}>{detail}</span>
      </span>
      <ExternalLink size={14} className={neutral ? "mt-0.5 shrink-0 text-zinc-500 group-hover:text-zinc-900 dark:text-zinc-400 dark:group-hover:text-white" : "shrink-0"} aria-hidden="true" />
    </a>
  );
}
