import React, { useLayoutEffect, useRef } from 'react';
import { Loader2, Wand2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';

/** Grows with its content up to `maxRows`, then scrolls inside itself. */
export const AutoTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number; maxRows?: number; inputRef?: React.RefObject<HTMLTextAreaElement | null> }> = ({ minRows = 3, maxRows = 24, value, inputRef, ...rest }) => {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const node = inputRef ?? ownRef;
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(Math.max(element.scrollHeight, minRows * 20), maxRows * 20)}px`;
  }, [node, value, minRows, maxRows]);
  return <textarea ref={node} value={value} rows={minRows} {...rest} />;
};

export function StylePromptField(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { inputRef?: React.RefObject<HTMLTextAreaElement | null> }) {
  const { t } = useI18n();
  const tt = t as unknown as (key: string) => string;
  return <AutoTextarea minRows={3} maxRows={8} placeholder={tt('stylePlaceholder')} aria-label={tt('styleCardTitle')} {...props} />;
}

// Without an assistant, the wand leads to the same setup as in Create.
export const openAssistantSetup = () => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models:assistant' }));

export function StyleAssistantButton({ ready, working, disabled, onAssist, onSetup = openAssistantSetup, className }: {
  ready: boolean;
  working: boolean;
  disabled: boolean;
  onAssist: () => void;
  onSetup?: () => void;
  className: string;
}) {
  const { t } = useI18n();
  const tt = t as unknown as (key: string) => string;
  const label = ready ? tt('writeStyle') : t('setUpAssistant');
  return <button type="button" onClick={ready ? onAssist : onSetup} disabled={disabled} className={className} title={label} aria-label={label}>
    {working ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Wand2 size={14} className="text-pink-500" aria-hidden />}
  </button>;
}
