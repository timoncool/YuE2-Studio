import React, { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Heart } from 'lucide-react';
import { Menu, MenuItem } from './Menu';

export interface HeartRatingProps {
  /** Pass the library ID for a reusable heart, or null while the song is unsaved. */
  songId?: string | null;
  liked: boolean;
  rating?: number;
  onLike: () => void;
  onUnlike: () => void;
  onRate: (rating: number | null) => void;
  onOpenChange?: (open: boolean) => void;
  labels: { like: string; liked: string; unlike: string; level: (rating: number) => string };
  portal?: HTMLElement | false;
  iconSize?: number;
  className?: string;
}

const LEVELS = [1, 2, 3, 4, 5];
const HOVER_DELAY = 200;
const LEAVE_GRACE = 200;

interface RatingMenu {
  anchor: HTMLButtonElement;
  mode: 'pending' | 'preview' | 'leaving' | 'pinned';
}

// A second heart can be reached before the first one's leave timer expires.
let activeHeart: { pinned: boolean; close: () => void } | undefined;

function handleTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
  const repeatedKeyDown = event.type === 'keydown' && event.repeat;
  const repeatedEscape = repeatedKeyDown && event.key === 'Escape';
  if (event.key !== 'Enter' && event.key !== ' ' && !repeatedEscape) return;
  event.stopPropagation();
  if (repeatedKeyDown) event.preventDefault();
}

export function HeartRating({
  songId, liked, rating, onLike, onUnlike, onRate, onOpenChange, labels, portal, iconSize = 16, className = '',
}: HeartRatingProps) {
  const [menu, setMenu] = useState<RatingMenu | null>(null);
  const active = menu !== null;
  const open = active && menu.mode !== 'pending';
  const pinned = menu?.mode === 'pinned';
  const close = useCallback(() => setMenu(null), []);
  const level = liked ? LEVELS.find(value => value === rating) : undefined;
  const buttonLabel = liked ? labels.liked : labels.like;
  const label = level === undefined ? buttonLabel : `${buttonLabel} · ${labels.level(level)}`;
  const notifyRef = useRef(onOpenChange);

  useLayoutEffect(() => {
    notifyRef.current = onOpenChange;
  }, [onOpenChange]);

  useLayoutEffect(() => {
    close();
  }, [songId, liked, portal, close]);

  useLayoutEffect(() => {
    if (!active) return;
    if (!pinned && activeHeart?.pinned) {
      close();
      return;
    }
    activeHeart?.close();
    const current = { pinned, close };
    activeHeart = current;
    return () => {
      if (activeHeart === current) activeHeart = undefined;
    };
  }, [active, pinned, close]);

  useLayoutEffect(() => {
    if (!menu || pinned) return;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('blur', close, { signal: controller.signal });
    window.addEventListener('dragstart', close, options);
    window.addEventListener('pointercancel', close, options);

    let timer: number | undefined;
    if (menu.mode === 'pending') {
      window.addEventListener('keydown', event => {
        if (event.key === 'Escape') close();
      }, options);
      window.addEventListener('scroll', close, options);
      window.addEventListener('pointerdown', close, options);
      window.addEventListener('pointermove', event => {
        if (event.buttons !== 0) close();
      }, options);
      window.addEventListener('focusin', event => {
        if (!event.composedPath().includes(menu.anchor)) close();
      }, options);
      timer = window.setTimeout(() => {
        if (!menu.anchor.isConnected || document.querySelector('[role="menu"]')) {
          close();
          return;
        }
        setMenu({ ...menu, mode: 'preview' });
      }, HOVER_DELAY);
    } else if (menu.mode === 'leaving') {
      timer = window.setTimeout(close, LEAVE_GRACE);
    }
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [menu, pinned, close]);

  useLayoutEffect(() => {
    if (!open) return;
    const notify = notifyRef.current;
    notify?.(true);
    return () => notify?.(false);
  }, [open]);

  const leave = (event: React.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    setMenu(current => {
      if (current?.mode === 'pending') return null;
      return current?.mode === 'preview' ? { ...current, mode: 'leaving' } : current;
    });
  };

  const resume = (event: React.PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    setMenu(current => current?.mode === 'leaving' ? { ...current, mode: 'preview' } : current);
  };

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup={liked ? 'menu' : undefined}
        aria-expanded={liked || open ? open : undefined}
        className={`relative inline-flex items-center gap-1
          after:absolute after:top-1/2 after:left-1/2 after:h-full after:w-full
          after:min-h-[44px] after:min-w-[44px] after:-translate-x-1/2 after:-translate-y-1/2 ${className}`}
        onPointerEnter={event => {
          if (songId === null || event.pointerType !== 'mouse' || event.buttons !== 0) return;
          if (!menu) setMenu({ anchor: event.currentTarget, mode: 'pending' });
          else resume(event);
        }}
        onPointerLeave={leave}
        onClick={event => {
          event.stopPropagation();
          if (!liked) {
            close();
            onLike();
          } else if (pinned) close();
          else setMenu({ anchor: event.currentTarget, mode: 'pinned' });
        }}
        onKeyDown={handleTriggerKey}
        onKeyUp={handleTriggerKey}
      >
        <Heart size={iconSize} fill={liked ? 'currentColor' : 'none'} aria-hidden="true" className="shrink-0" />
        <span aria-hidden="true" className="w-[1ch] shrink-0 text-xs text-zinc-500 dark:text-zinc-400">{level}</span>
      </button>
      {open && (
        <Menu
          anchor={menu.anchor} label={label} onClose={close} portal={portal} preview={!pinned}
          onPointerEnter={resume} onPointerLeave={leave}
        >
          {LEVELS.map(value => (
            <MenuItem
              key={value}
              role={pinned ? 'menuitemradio' : 'button'}
              aria-checked={pinned ? value === level : undefined}
              aria-pressed={pinned ? undefined : value === level}
              icon={value === level ? <Check size={14} /> : undefined}
              onClick={() => { close(); onRate(value === level ? null : value); }}
            >
              {labels.level(value)}
            </MenuItem>
          ))}
          {liked && (
            <>
              <div role="separator" className="h-px bg-white/10 my-1 mx-2" />
              <MenuItem role={pinned ? 'menuitem' : 'button'} onClick={() => { close(); onUnlike(); }}>
                {labels.unlike}
              </MenuItem>
            </>
          )}
        </Menu>
      )}
    </>
  );
}
