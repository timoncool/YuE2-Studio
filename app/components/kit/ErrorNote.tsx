import React, { useState, type ReactNode } from 'react';
import { Bug, Check, CircleAlert, Copy, Stethoscope, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { errorNoteStrings } from '../../i18n/errorNote';
import { failureStrings, type FailureKey } from '../../i18n/failures';
import { serviceErrorStrings } from '../../i18n/ruFixServiceErrors';
import { useSetupStatus } from '../../services/studioQueries';
import type { ReportFacts } from '../../services/issueReport';
import { ProblemReportDialog } from '../ProblemReportDialog';
import { SecondaryButton } from './Buttons';

export type NoteAction = { label: string; run: () => void; disabled?: boolean };

/** A failed action: which one (its title comes from the window's language when shown) and the raw reason. */
export type FailureReason = { code: 'httpStatus'; status: number } | {
  code: 'coverNoImageData' | 'rvcVoiceReason_offline' | 'nativeRuntimeReason_invalidStart' | 'modelDownloadStateInvalid' | 'card_busy_training';
};
export type Failure = { key: FailureKey; detail: string | null; reason?: FailureReason };

export const failureOf = (key: FailureKey, detail: unknown, reason?: FailureReason): Failure =>
  ({ key, detail: detail instanceof Error ? detail.message : detail == null ? null : String(detail), reason });

/** The error note of a failed action, titled in the window's language. */
export function FailureNote({ failure, ...rest }: { failure: Failure; hint?: ReactNode; action?: NoteAction; compact?: boolean; onClose?: () => void }) {
  const { language } = useI18n();
  return <ErrorNote text={failureStrings[language][failure.key]} detail={failure.detail} reason={failure.reason} {...rest} />;
}

/** An operation that failed and stays until it is closed: what did not work in the window's words, what to do (an
 * `action` such as Retry, or a `hint`), and the raw text behind a Details toggle to copy into a report. The full note
 * adds the engine diagnostics and a problem report; `compact` leaves them out where they do not help (settings,
 * players, rows of a list, the report window itself). */
export function ErrorNote({ text, detail, reason, hint, action, compact = false, onClose }: {
  text: string;
  detail?: string | null;
  reason?: FailureReason;
  hint?: ReactNode;
  action?: NoteAction;
  compact?: boolean;
  onClose?: () => void;
}) {
  const { t, language } = useI18n();
  const words = errorNoteStrings[language as keyof typeof errorNoteStrings] ?? errorNoteStrings.en;
  const serviceText = serviceErrorStrings[language];
  const explanation = reason?.code === 'httpStatus'
    ? serviceText.failureReason_httpStatus.replace('{status}', String(reason.status))
    : reason && serviceText[reason.code];
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const raw = detail && detail !== text ? detail : null;
  const copy = () => {
    const content = [text, explanation, raw].filter(Boolean).join('\n\n');
    navigator.clipboard.writeText(content).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }, (e: unknown) => console.error('[ERROR] copy failed:', e));
  };
  return (
    <div role="alert" className="rounded-lg border border-[var(--color-bad)]/40 bg-[color-mix(in_oklab,var(--color-bad)_6%,transparent)] px-3 py-2 text-[13px] leading-[18px]">
      <div className="flex items-start gap-2">
        <CircleAlert size={14} className="mt-0.5 shrink-0 text-[var(--color-bad)]" aria-hidden />
        <p className="min-w-0 flex-1 break-words font-medium text-[var(--color-text)]">{text}</p>
        {onClose && <button type="button" onClick={onClose} aria-label={words.close}
          className="-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded text-[var(--color-muted)] hover:text-[var(--color-text)]"><X size={14} aria-hidden /></button>}
      </div>
      {explanation && <p className="mt-1 ml-6 text-[var(--color-muted)]">{explanation}</p>}
      {(hint || (!compact && !action)) && <div className="mt-1 ml-6 text-[var(--color-muted)]">{hint ?? words.whatToDo}</div>}
      <div className="mt-1.5 ml-6 flex flex-wrap items-center gap-1.5">
        {action && <SecondaryButton onClick={action.run} disabled={action.disabled}>{action.label}</SecondaryButton>}
        {raw && <SecondaryButton aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? words.hideDetails : words.details}</SecondaryButton>}
        {(raw || explanation || !compact) && <SecondaryButton onClick={copy}>{copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}{copied ? words.copied : words.copy}</SecondaryButton>}
        {!compact && <SecondaryButton onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'engine' }))}><Stethoscope size={12} aria-hidden />{words.diagnostics}</SecondaryButton>}
        {!compact && <SecondaryButton onClick={() => setReporting(true)}><Bug size={12} aria-hidden />{t('problemTitle')}</SecondaryButton>}
      </div>
      {open && raw && <p className="mono mt-1.5 ml-6 select-text whitespace-pre-wrap break-words text-[12px] text-[var(--color-muted)]">{raw}</p>}
      {reporting && <Report onClose={() => setReporting(false)} />}
    </div>
  );
}

/** The problem report with the studio's facts, read only once the person asks to report. */
function Report({ onClose }: { onClose: () => void }) {
  const facts = useSetupStatus<ReportFacts>().data;
  return <ProblemReportDialog facts={facts} onClose={onClose} />;
}
