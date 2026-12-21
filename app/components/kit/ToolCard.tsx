import React, { useId, type ReactNode } from 'react';
import { Hint } from './Hint';

const TONES = {
  ready: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  missing: 'bg-zinc-200/70 text-zinc-700 dark:bg-white/10 dark:text-zinc-200',
  busy: 'bg-pink-500/10 text-pink-700 dark:text-pink-300',
  blocked: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
};

/** The model's state in a tool's header, in words: «Готов», «Нужно скачать · 3,7 ГБ», «Скачивается · 42 %». */
export function ToolState({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return <span className={`max-w-full rounded-full px-2 py-0.5 text-xs font-medium [overflow-wrap:anywhere] ${TONES[tone]}`}>{children}</span>;
}

/** Why the main action waits, to the left of it in an ActionRow: «Выберите трек», «Опишите звук». */
export function ActionReason({ children }: { children: ReactNode }) {
  return <p className="mr-auto min-w-0 flex-1 basis-48 text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">{children}</p>;
}

/** The row of a tool's actions: the reason or state on the left, the buttons on the right, the main one last. */
export function ActionRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">{children}</div>;
}

/**
 * One tool on the Tools page, the same frame for each: header with the model's state, what it makes, its inputs in
 * one column, one action slot under a divider (download first, then the action, then its progress), the result and
 * the error of this tool.
 */
export function ToolCard({ icon, title, state, description, descriptionMore, children, action, result, error }: {
  icon: ReactNode;
  title: string;
  state?: ReactNode;
  description?: ReactNode;
  descriptionMore?: string;
  children?: ReactNode;
  action?: ReactNode;
  result?: ReactNode;
  error?: ReactNode;
}) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 dark:border-white/10 dark:bg-white/3">
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
        <div className="flex min-w-0 flex-auto items-center gap-2.5">
          <span className="shrink-0 text-pink-500" aria-hidden>{icon}</span>
          <h2 id={heading} className="min-w-0 text-xl leading-7 font-semibold text-zinc-950 [overflow-wrap:anywhere] dark:text-white">{title}{descriptionMore && <>{' '}<Hint text={descriptionMore} /></>}</h2>
        </div>
        {state}
      </header>
      {description && <p className="mt-1 text-sm leading-[22px] text-zinc-700 dark:text-zinc-300">{description}</p>}
      {children && <div className="mt-4 grid gap-4">{children}</div>}
      {action && <div className="mt-5 grid gap-3 border-t border-zinc-200 pt-4 dark:border-white/10">{action}</div>}
      {result && <div className="mt-4">{result}</div>}
      {error && <div className="mt-4">{error}</div>}
    </section>
  );
}

