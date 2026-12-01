import React, { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Heart } from 'lucide-react';
import { Menu, MenuItem } from './Menu';

export interface HeartRatingProps {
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

function handleTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
  const repeatedKeyDown = event.type === 'keydown' && event.repeat;
  const repeatedEscape = repeatedKeyDown && event.key === 'Escape';
  if (event.key !== 'Enter' && event.key !== ' ' && !repeatedEscape) return;
  event.stopPropagation();
  if (repeatedKeyDown) event.preventDefault();
}

export function HeartRating({
  liked, rating, onLike, onUnlike, onRate, onOpenChange, labels, portal, iconSize = 16, className = '',
}: HeartRatingProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const open = liked && anchor !== null;
  const level = liked ? LEVELS.find(value => value === rating) : undefined;
  const buttonLabel = liked ? labels.liked : labels.like;
  const label = level === undefined ? buttonLabel : `${buttonLabel} · ${labels.level(level)}`;
  const notifyRef = useRef(onOpenChange);

  useLayoutEffect(() => {
    notifyRef.current = onOpenChange;
  }, [onOpenChange]);

  useLayoutEffect(() => {
    if (!liked) setAnchor(null);
  }, [liked]);

  useLayoutEffect(() => {
    if (!open) return;
    const notify = notifyRef.current;
    notify?.(true);
    return () => notify?.(false);
  }, [open]);

  const close = () => setAnchor(null);

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup={liked ? 'menu' : undefined}
        aria-expanded={liked ? open : undefined}
        className={`relative inline-flex items-center gap-1
          after:absolute after:top-1/2 after:left-1/2 after:h-full after:w-full
          after:min-h-[44px] after:min-w-[44px] after:-translate-x-1/2 after:-translate-y-1/2 ${className}`}
        onClick={event => {
          event.stopPropagation();
          if (!liked) onLike();
          else setAnchor(open ? null : event.currentTarget);
        }}
        onKeyDown={handleTriggerKey}
        onKeyUp={handleTriggerKey}
      >
        <Heart size={iconSize} fill={liked ? 'currentColor' : 'none'} aria-hidden="true" className="shrink-0" />
        <span aria-hidden="true" className="w-[1ch] shrink-0 text-xs text-zinc-500 dark:text-zinc-400">{level}</span>
      </button>
      {open && (
        <Menu anchor={anchor} label={label} onClose={close} portal={portal}>
          {LEVELS.map(value => (
            <MenuItem
              key={value}
              role="menuitemradio"
              aria-checked={value === level}
              icon={value === level ? <Check size={14} /> : undefined}
              onClick={() => { close(); onRate(value === level ? null : value); }}
            >
              {labels.level(value)}
            </MenuItem>
          ))}
          <div role="separator" className="h-px bg-white/10 my-1 mx-2" />
          <MenuItem onClick={() => { close(); onUnlike(); }}>{labels.unlike}</MenuItem>
        </Menu>
      )}
    </>
  );
}
