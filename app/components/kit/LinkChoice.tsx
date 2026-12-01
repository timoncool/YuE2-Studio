import React from 'react';
import { ExternalLink } from 'lucide-react';

/** Ссылка-выбор из двух–трёх внешних путей: заголовок и строка пояснения */
export function LinkChoice({ href, title, detail }: { href: string; title: string; detail: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group flex items-start gap-2.5 px-3 py-2.5 text-left h-full rounded-lg max-sm:min-h-11 border border-zinc-300 dark:border-zinc-600 text-zinc-700 dark:text-zinc-200 hover:border-pink-500 outline-none focus-visible:ring-2 focus-visible:ring-pink-500"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold group-hover:text-pink-500">{title}</span>
        <span className="block text-xs text-zinc-500 dark:text-zinc-400">{detail}</span>
      </span>
      <ExternalLink size={14} className="shrink-0" aria-hidden="true" />
    </a>
  );
}
