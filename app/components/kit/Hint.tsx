import React, { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

const WIDTH = 280;
const GAP = 6;

type Place = { left: number; top?: number; bottom?: number; width: number };

/** Where a popup over the window sits beside `anchor`: above it when there is room, else below; kept on screen and
 * moved with scrolling and resizing. `width` is the popup's, or the anchor's own when omitted. */
function useAnchorPlace(anchor: RefObject<HTMLElement | null>, open: boolean, width?: number) {
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => {
    if (!open) { setPlace(null); return; }
    const measure = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const w = Math.min(width ?? r.width, window.innerWidth - 16);
      const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
      setPlace(r.top > 140 ? { left, width: w, bottom: window.innerHeight - r.top + GAP } : { left, width: w, top: r.bottom + GAP });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [anchor, open, width]);
  return place;
}

/** The explanation's popup beside `anchor`: open while hovered or focused, closed by Esc; drawn over the window so a
 * scrolling panel does not clip it. */
function useTip(text: string) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const place = useAnchorPlace(anchor, open, WIDTH);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [open]);
  const popup = open && place && createPortal(
    <span id={id} role="tooltip" style={{ left: place.left, top: place.top, bottom: place.bottom, width: place.width }}
      className="fixed z-[90] pointer-events-none rounded-lg border border-[var(--color-border)] bg-[var(--color-overlay)] px-2.5 py-1.5 text-[12px] leading-snug text-[var(--color-text)] normal-case tracking-normal font-normal shadow-xl anim-pop">
      {text}
    </span>,
    document.body,
  );
  const events = { onMouseEnter: () => setOpen(true), onMouseLeave: () => setOpen(false), onFocus: () => setOpen(true), onBlur: () => setOpen(false) };
  return { open, setOpen, anchor, id, popup, events };
}

/** A faint «?» beside a label, a toggle or a list, which have no hover of their own: hover, focus or a tap opens what
 * the control does and how it works. */
export function Hint({ text }: { text: string }) {
  const { open, setOpen, anchor, id, popup, events } = useTip(text);
  const wasOpenAtPointerDown = useRef<boolean | null>(null);
  return (
    <>
      <span ref={anchor} tabIndex={0} role="button" aria-label={text} aria-describedby={open ? id : undefined} {...events}
        onPointerDown={() => { wasOpenAtPointerDown.current = open; }}
        onPointerCancel={() => { wasOpenAtPointerDown.current = null; }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const wasOpen = e.detail > 0 ? wasOpenAtPointerDown.current : null;
          wasOpenAtPointerDown.current = null;
          setOpen((current) => !(wasOpen ?? current));
        }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v); } }}
        className={`relative cursor-help inline-flex align-middle rounded-full transition after:absolute after:-inset-1.5 after:content-[''] hover:opacity-100 hover:text-[var(--color-accent-2)] focus-visible:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--color-accent)] ${open ? 'opacity-100 text-[var(--color-accent-2)]' : 'opacity-40 text-[var(--color-muted)]'}`}>
        <HelpCircle size={12} />
      </span>
      {popup}
    </>
  );
}

/** The same explanation on a button itself, without a «?»: it opens while the button is hovered or focused. */
export function Tip({ text, children, className = 'inline-flex', pointerOnly = false }: {
  text: string;
  children: ReactNode;
  className?: string;
  /** Only where there is a mouse to hover with: a keyboard shortcut means nothing on a touch screen. */
  pointerOnly?: boolean;
}) {
  const { open, anchor, id, popup, events } = useTip(text);
  const quiet = pointerOnly && typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches === false;
  return (
    <span ref={anchor} aria-describedby={open ? id : undefined} {...(quiet ? {} : events)} className={className}>
      {children}
      {popup}
    </span>
  );
}
