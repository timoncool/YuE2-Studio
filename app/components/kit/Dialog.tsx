import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface DialogProps {
  title: ReactNode;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
}

const TAB_STOPS = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]';

export function Dialog({ title, closeLabel, onClose, children }: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const stops = [...panel.querySelectorAll<HTMLElement>(TAB_STOPS)].filter(element =>
        element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[hidden], [inert]') &&
        element.checkVisibility?.({ visibilityProperty: true }) !== false,
      );
      const active = document.activeElement;
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!panel.contains(active) || active === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-70 flex items-center justify-center bg-black/60 p-4" onClick={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className="flex max-h-[calc(var(--vh)*92)] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-2xl dark:bg-zinc-900">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-white/10">
          <h3 id={titleId} className="flex items-center gap-2 text-base font-bold text-zinc-900 dark:text-white">
            {title}
          </h3>
          <button ref={closeRef} type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200" aria-label={closeLabel}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
