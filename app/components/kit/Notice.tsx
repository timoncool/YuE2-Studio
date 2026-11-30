import React, { type ReactNode } from 'react';
import { Info, TriangleAlert, X } from 'lucide-react';
import { PrimaryButton, SecondaryButton } from './Buttons';
import type { NoteAction } from './ErrorNote';

/** Not an error: a limit, a consequence, a mode in force, «needs X» with the action that gives it. `box` is a block
 * of its own, `plain` a line under a field. One line of text; `children` hold what goes under it (a list, a path, a
 * picker). `second` only goes with `action`. Notes that are there from the screen's start take `role={null}`; a note that appears after an
 * action and stops it (no room to copy, items that failed) takes `role="alert"`. */
export function Notice({ tone = 'warn', variant = 'box', title, text, children, action, second, onClose, closeLabel, role = 'status' }: {
  tone?: 'warn' | 'info';
  variant?: 'box' | 'plain';
  title?: string;
  text?: ReactNode;
  children?: ReactNode;
  action?: NoteAction & { primary?: boolean };
  second?: NoteAction;
  onClose?: () => void;
  closeLabel?: string;
  role?: 'status' | 'alert' | null;
}) {
  const colour = tone === 'warn' ? 'text-[var(--color-warn)]' : 'text-[var(--color-muted)]';
  const Icon = tone === 'warn' ? TriangleAlert : Info;
  const Main = action?.primary ? PrimaryButton : SecondaryButton;
  const frame = variant === 'box'
    ? `rounded-lg border px-3 py-2 ${tone === 'warn' ? 'border-[var(--color-warn)]/40 bg-[color-mix(in_oklab,var(--color-warn)_8%,transparent)]' : 'border-[var(--color-border)] bg-[var(--color-surface-2)]/40'}`
    : '';
  return (
    <div role={role ?? undefined} className={`text-[13px] leading-[18px] text-[var(--color-text)] ${frame}`}>
      <div className="flex items-start gap-2">
        <Icon size={14} className={`mt-0.5 shrink-0 ${colour}`} aria-hidden />
        <div className="min-w-0 flex-1">
          {title && <p className="text-[14px] font-semibold leading-5">{title}</p>}
          {text && <p className={title ? 'mt-0.5 text-[var(--color-muted)]' : ''}>{text}</p>}
          {children && <div className="mt-1.5">{children}</div>}
          {action && <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Main onClick={action.run} disabled={action.disabled}>{action.label}</Main>
            {second && <SecondaryButton onClick={second.run} disabled={second.disabled}>{second.label}</SecondaryButton>}
          </div>}
        </div>
        {onClose && <button type="button" onClick={onClose} aria-label={closeLabel}
          className="-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={14} aria-hidden /></button>}
      </div>
    </div>
  );
}
