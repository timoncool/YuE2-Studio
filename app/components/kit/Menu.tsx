import React, { useCallback, useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { pageZoom, UI_SCALE_EVENT } from '../../services/uiScale';

interface MenuProps extends Pick<ComponentProps<'div'>, 'onPointerEnter' | 'onPointerLeave'> {
  anchor: HTMLElement | null;
  position?: { x: number; y: number };
  label: string;
  onClose: () => void;
  portal?: HTMLElement | false;
  preview?: boolean;
  children: ReactNode;
}

interface MenuItemProps extends Omit<ComponentProps<'button'>, 'role'> {
  role?: 'menuitem' | 'menuitemradio' | 'button';
  icon?: ReactNode;
  label?: ReactNode;
  danger?: boolean;
  hint?: string;
}

const MENU_GAP = 8;
const ORIGIN_PROBE_SIZE = 100;
const SCROLL_ROUNDING_TOLERANCE = 1;
const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]';

function enabledItems(menu: HTMLElement) {
  const selector = menu.getAttribute('role') === 'group' ? 'button' : ITEM_SELECTOR;
  return [...menu.querySelectorAll<HTMLElement>(selector)].filter(item =>
    !item.matches(':disabled, [aria-disabled="true"]') &&
    !item.closest('[hidden], [inert]') &&
    item.checkVisibility?.({ visibilityProperty: true }) !== false,
  );
}

function revealItem(menu: HTMLElement, item: HTMLElement, scaleY: number, tolerance = 0) {
  const panel = menu.getBoundingClientRect();
  const row = item.getBoundingClientRect();
  if (row.top < panel.top - tolerance) menu.scrollTop += (row.top - panel.top) / scaleY;
  else if (row.bottom > panel.bottom + tolerance) menu.scrollTop += (row.bottom - panel.bottom) / scaleY;
}

function focusItem(menu: HTMLElement, item: HTMLElement, scaleY: number) {
  item.focus({ preventScroll: true });
  revealItem(menu, item, scaleY);
}

export function Menu({
  anchor, position, label, onClose, portal, preview = false, onPointerEnter, onPointerLeave, children,
}: MenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const originRef = useRef<HTMLDivElement>(null);
  const scaleYRef = useRef(1);
  const openerRef = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  const x = position?.x;
  const y = position?.y;

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    const trackedAnchor = x === undefined ? anchor : null;
    let anchorBox: DOMRect | undefined;
    let originBox: DOMRect | undefined;
    const align = (around: DOMRect | undefined, origin: DOMRect | undefined) => {
      anchorBox = around;
      originBox = origin;
      const zoom = pageZoom();
      const scaleX = origin ? origin.width / ORIGIN_PROBE_SIZE : zoom;
      const scaleY = origin ? origin.height / ORIGIN_PROBE_SIZE : zoom;
      if (scaleX === 0 || scaleY === 0) return;
      scaleYRef.current = scaleY;
      const gap = MENU_GAP * zoom;
      const rightEdge = window.innerWidth - gap;
      const bottomEdge = window.innerHeight - gap;
      const scrollTop = menu.scrollTop;
      const focusedItem = document.activeElement?.closest<HTMLElement>(ITEM_SELECTOR);
      let wasVisible = false;
      if (focusedItem && focusedItem.closest('[role="menu"]') === menu) {
        const panel = menu.getBoundingClientRect();
        const row = focusedItem.getBoundingClientRect();
        // At fractional zoom, a rounded scroll offset can leave a focused row subpixel-clipped.
        wasVisible = row.top >= panel.top - SCROLL_ROUNDING_TOLERANCE &&
          row.bottom <= panel.bottom + SCROLL_ROUNDING_TOLERANCE;
      }
      menu.style.maxWidth = `${Math.max(0, rightEdge - gap) / scaleX}px`;
      menu.style.maxHeight = `${Math.max(0, bottomEdge - gap) / scaleY}px`;
      const { width, height } = menu.getBoundingClientRect();
      const left = Math.max(gap, Math.min(x ?? (around ? around.right - width : gap), rightEdge - width));
      let top = Math.max(gap, Math.min(y ?? gap, bottomEdge - height));
      let opensAbove = false;
      if (around && y === undefined) {
        const below = Math.max(gap, around.bottom + gap);
        const above = Math.min(bottomEdge, around.top - gap);
        const belowSpace = Math.max(0, bottomEdge - below);
        const aboveSpace = Math.max(0, above - gap);
        opensAbove = height > belowSpace && aboveSpace > belowSpace;
        const space = opensAbove ? aboveSpace : belowSpace;
        const first = space < height && enabledItems(menu)[0];
        if (space >= height || (space > 0 && first && first.getBoundingClientRect().height <= space)) {
          menu.style.maxHeight = `${space / scaleY}px`;
          top = opensAbove ? above - Math.min(height, space) : below;
        } else {
          top = Math.max(gap, Math.min(opensAbove ? above - height : below, bottomEdge - height));
        }
      }

      menu.style.left = `${(left - (origin?.left ?? 0)) / scaleX}px`;
      menu.style.top = `${(top - (origin?.top ?? 0)) / scaleY}px`;
      menu.dataset.side = opensAbove ? 'above' : 'below';
      // Measuring at the viewport cap can clamp the scroll offset before the final cap is set.
      if (menu.scrollTop !== scrollTop) menu.scrollTop = scrollTop;
      if (focusedItem && wasVisible) revealItem(menu, focusedItem, scaleY, SCROLL_ROUNDING_TOLERANCE);
    };

    const place = () => align(trackedAnchor?.getBoundingClientRect(), originRef.current?.getBoundingClientRect());
    place();
    const watch = new ResizeObserver(place);
    watch.observe(menu);
    window.addEventListener('resize', place);
    window.addEventListener(UI_SCALE_EVENT, place);

    let frame: number | undefined;
    if (trackedAnchor || originRef.current) {
      // A layout shift can move the anchor or fixed origin without resizing either.
      const trackPosition = () => {
        const around = trackedAnchor?.getBoundingClientRect();
        const origin = originRef.current?.getBoundingClientRect();
        if (around?.right !== anchorBox?.right || around?.top !== anchorBox?.top || around?.bottom !== anchorBox?.bottom ||
          origin?.left !== originBox?.left || origin?.top !== originBox?.top ||
          origin?.width !== originBox?.width || origin?.height !== originBox?.height) {
          align(around, origin);
        }
        frame = window.requestAnimationFrame(trackPosition);
      };
      frame = window.requestAnimationFrame(trackPosition);
    }

    return () => {
      watch.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener(UI_SCALE_EVENT, place);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [anchor, x, y, portal]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    closing.current = false;
    if (preview) {
      openerRef.current = null;
      return;
    }

    const previous = document.activeElement;
    openerRef.current = anchor && (anchor.tabIndex >= 0 || anchor.hasAttribute('tabindex'))
      ? anchor
      : previous instanceof HTMLElement ? previous : null;
    const first = enabledItems(menu)[0];
    if (first) focusItem(menu, first, scaleYRef.current);
    else menu.focus({ preventScroll: true });

    return () => {
      const opener = openerRef.current;
      if (!closing.current && menu.contains(document.activeElement) && opener?.isConnected) {
        closing.current = true;
        opener.focus({ preventScroll: true });
      }
    };
  }, [anchor, portal, preview]);

  const close = useCallback((restoreFocus: boolean) => {
    if (closing.current) return;
    closing.current = true;
    const opener = openerRef.current;
    if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    onClose();
  }, [onClose]);

  const onEscape = useCallback((event: KeyboardEvent<HTMLDivElement> | globalThis.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || closing.current) return;

    // The held press still belongs to the menu after it unmounts or focus moves.
    const heldEscape = new AbortController();
    const options = { capture: true, signal: heldEscape.signal };
    window.addEventListener('keydown', next => {
      if (next.key !== 'Escape') return;
      if (!next.repeat) {
        heldEscape.abort();
        return;
      }
      next.preventDefault();
      next.stopPropagation();
    }, options);
    window.addEventListener('keyup', next => {
      if (next.key === 'Escape') heldEscape.abort();
    }, options);
    window.addEventListener('blur', () => heldEscape.abort(), { signal: heldEscape.signal });
    close(true);
  }, [close]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    const opener = openerRef.current;
    const onOutside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(menu) && !(anchor && path.includes(anchor))) close(false);
    };
    const onScroll = (event: Event) => {
      if (!event.composedPath().includes(menu)) close(menu.contains(document.activeElement));
    };
    const onFocusOut = (event: FocusEvent) => {
      const path = event.composedPath();
      if (!path.includes(menu) && !(anchor && path.includes(anchor))) return;
      const next = event.relatedTarget;
      if (next instanceof Node && (menu.contains(next) || anchor?.contains(next))) return;
      close(false);
    };
    const onOutsideKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const path = event.composedPath();
      const target = path[0];
      if (!preview) {
        if (target === opener) onEscape(event);
        return;
      }
      if (path.includes(menu)) return;
      const editor = target instanceof Element && target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])');
      if (editor || event.defaultPrevented ||
        document.querySelector('[role="menu"], [role="listbox"], [role="combobox"][aria-expanded="true"]')) {
        // The focused editor or popup owns the entire Escape press, including repeats.
        close(false);
        return;
      }
      onEscape(event);
    };

    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('focusout', onFocusOut, true);
    window.addEventListener('scroll', onScroll, true);
    if (preview) {
      document.addEventListener('focusin', onOutside, true);
      window.addEventListener('keydown', onOutsideKeyDown, true);
    } else opener?.addEventListener('keydown', onOutsideKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('focusout', onFocusOut, true);
      window.removeEventListener('scroll', onScroll, true);
      if (preview) {
        document.removeEventListener('focusin', onOutside, true);
        window.removeEventListener('keydown', onOutsideKeyDown, true);
      } else opener?.removeEventListener('keydown', onOutsideKeyDown);
    };
  }, [anchor, close, onEscape, portal, preview]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      if (event.defaultPrevented) event.stopPropagation();
      else onEscape(event);
      return;
    }
    if (event.key === 'Tab') {
      // Let the browser (or the dialog's focus trap) continue from the opener.
      close(true);
      return;
    }
    event.stopPropagation();

    const menu = event.currentTarget;
    const items = enabledItems(menu);
    const active = items.findIndex(item => item === document.activeElement);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusItem(menu, items[active + 1] ?? items[0] ?? menu, scaleYRef.current);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusItem(menu, items[active - 1] ?? items[items.length - 1] ?? menu, scaleYRef.current);
        break;
      case 'Home':
        event.preventDefault();
        focusItem(menu, items[0] ?? menu, scaleYRef.current);
        break;
      case 'End':
        event.preventDefault();
        focusItem(menu, items[items.length - 1] ?? menu, scaleYRef.current);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (!event.repeat) items[active]?.click();
        break;
    }
  };

  const menu = (
    <div
      ref={menuRef}
      role={preview ? 'group' : 'menu'}
      aria-label={label}
      tabIndex={-1}
      className="fixed z-200 w-52 overflow-y-auto overscroll-contain before:block before:h-1.5 after:block after:h-1.5
        bg-zinc-900 rounded-xl shadow-2xl ring-1 ring-inset ring-white/10 animate-in fade-in duration-150
        data-[side=above]:slide-in-from-bottom-2 data-[side=below]:slide-in-from-top-2"
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseDown={preview ? event => event.preventDefault() : undefined}
      onClick={event => event.stopPropagation()}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}
      onKeyDown={onKeyDown}
      onKeyUp={event => { if (event.key !== 'Tab') event.stopPropagation(); }}
    >
      {children}
    </div>
  );

  const panel = portal === false || (portal && portal !== document.body) ? (
    <>
      {menu}
      {/* Clip the probe without changing its measured bounds or adding scrollable overflow. */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0"
        style={{ width: 0, height: 0, overflow: 'clip' }}
      >
        <div ref={originRef} style={{ width: ORIGIN_PROBE_SIZE, height: ORIGIN_PROBE_SIZE }} />
      </div>
    </>
  ) : menu;
  return portal === false ? panel : createPortal(panel, portal ?? document.body);
}

export function MenuItem({
  role = 'menuitem', icon, label, danger, disabled, hint, className = '', type = 'button',
  tabIndex = -1, children, 'aria-disabled': ariaDisabled, ...props
}: MenuItemProps) {
  const unavailable = disabled || ariaDisabled === true || ariaDisabled === 'true';
  return (
    <button
      {...props}
      type={type}
      role={role}
      tabIndex={tabIndex}
      disabled={unavailable}
      aria-disabled={ariaDisabled}
      className={`w-full px-3 py-2 text-left text-sm flex items-center gap-3 transition-colors
        ${danger
          ? 'text-red-400 hover:bg-red-500/10 hover:text-red-300'
          : 'text-zinc-300 hover:bg-white/5 hover:text-white'}
        ${unavailable ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'} ${className}`}
    >
      <span aria-hidden="true" className="w-4 h-4 shrink-0 flex items-center justify-center opacity-70">{icon}</span>
      <span className="min-w-0">
        <span className="block">{label ?? children}</span>
        {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
      </span>
    </button>
  );
}
