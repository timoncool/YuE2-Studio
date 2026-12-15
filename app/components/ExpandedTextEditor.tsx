import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { textEditorStrings } from '../i18n/textEditor';
import { SecondaryButton } from './kit/Buttons';
import { FIELD_CONTROL } from './kit/FieldLabel';

export type ExpandedTextField = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  handlers?: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
};

const TEXT_EDITOR_ZOOM_KEY = 'yue:create-text-editor-font-size';
const clampTextEditorSize = (size: number) => Math.max(12, Math.min(48, size));

/** Edit the live Create draft. The modal top layer escapes panel clipping
 * and prevents keyboard focus from reaching the underlying Create form. */
export const ExpandedTextEditor: React.FC<{
  title: string;
  fields: ExpandedTextField[];
  closeLabel: string;
  onClose: () => void;
}> = ({ title, fields, closeLabel, onClose }) => {
  const { language } = useI18n();
  const text = textEditorStrings[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(TEXT_EDITOR_ZOOM_KEY));
      return Number.isFinite(saved) && saved >= 12 ? clampTextEditorSize(saved) : 18;
    } catch { return 18; }
  });
  const changeSize = useCallback((delta: number) => setFontSize(size => clampTextEditorSize(size + delta)), []);
  useEffect(() => {
    try { window.localStorage.setItem(TEXT_EDITOR_ZOOM_KEY, String(fontSize)); } catch { /* preference is optional */ }
  }, [fontSize]);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const previous = node.ownerDocument.activeElement;
    node.showModal();
    node.querySelector('textarea')?.focus();
    return () => {
      if (node.open) node.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      if (event.shiftKey) {
        const target = event.target instanceof Element ? event.target.closest('textarea') : null;
        if (target) {
          event.preventDefault();
          target.scrollTop += delta * (event.deltaMode === 1 ? fontSize * 1.6 : event.deltaMode === 2 ? target.clientHeight : 1);
        }
        return;
      }
      event.preventDefault();
      changeSize(delta < 0 ? 2 : -2);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [changeSize, fontSize]);

  return (
    <dialog ref={dialog} role="dialog" aria-modal="true" aria-label={title}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-zinc-50 p-0 text-zinc-900 dark:bg-suno-panel dark:text-white">
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-white/10">
          <h2 className="mr-auto text-lg font-semibold">{title}</h2>
          <div data-editor-zoom className="flex items-center gap-1">
            <SecondaryButton aria-label={text.smaller} title={text.smaller} disabled={fontSize <= 12} onClick={() => changeSize(-2)}>A−</SecondaryButton>
            <SecondaryButton className="min-w-14 tabular-nums" aria-label={text.reset} title={text.reset} onClick={() => setFontSize(18)}>{fontSize} px</SecondaryButton>
            <SecondaryButton aria-label={text.larger} title={text.larger} disabled={fontSize >= 48} onClick={() => changeSize(2)}>A+</SecondaryButton>
          </div>
          <SecondaryButton onClick={onClose} aria-label={closeLabel} title={closeLabel}><X size={20} /></SecondaryButton>
        </header>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span>{text.help}</span>
          <span className="tabular-nums">{text.characters}: {fields.reduce((count, field) => count + Array.from(field.value).length, 0).toLocaleString(language)}</span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
          {fields.map(field => (
            <label key={field.label} className="flex min-h-0 flex-1 flex-col gap-1">
              {fields.length > 1 && <span className="shrink-0 text-xs font-semibold text-zinc-500">{field.label}</span>}
              <textarea {...field.handlers} aria-label={field.label} value={field.value} placeholder={field.placeholder}
                onChange={event => field.onChange(event.target.value)} spellCheck={false}
                style={{ fontSize, lineHeight: 1.6 }}
                className={`${FIELD_CONTROL} min-h-0 flex-1 resize-none overflow-y-auto font-mono custom-scrollbar`} />
            </label>
          ))}
        </div>
      </div>
    </dialog>
  );
};
