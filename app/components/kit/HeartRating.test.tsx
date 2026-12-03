import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';
import { HeartRating, type HeartRatingProps } from './HeartRating';

const labels = {
  like: 'Like',
  liked: 'Liked',
  unlike: 'Remove from liked',
  level: (value: number) => `${value} out of 5`,
};

function click(button: HTMLElement) {
  act(() => button.click());
}

function key(target: Element, value: string, type = 'keydown', repeat = false) {
  const event = new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true, repeat });
  act(() => { target.dispatchEvent(event); });
  return event;
}

describe('HeartRating', () => {
  let host: HTMLDivElement;
  let root: Root;
  let props: HeartRatingProps;
  let rowClick: ReturnType<typeof vi.fn<() => void>>;
  let rowKey: ReturnType<typeof vi.fn<() => void>>;

  function render(changes: Partial<HeartRatingProps> = {}) {
    act(() => root.render(
      <div onClick={rowClick} onKeyDown={rowKey} onKeyUp={rowKey}>
        <HeartRating {...props} {...changes} />
      </div>,
    ));
    return host.querySelector('button')!;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    props = { liked: false, labels, onLike: vi.fn(), onUnlike: vi.fn(), onRate: vi.fn(), onOpenChange: vi.fn() };
    rowClick = vi.fn();
    rowKey = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('only likes on an empty heart, with a reserved digit slot and a non-layout hit area', () => {
    const trigger = render({ rating: 3, iconSize: 22, className: 'compact-heart' });
    expect(trigger.getAttribute('aria-label')).toBe('Like');
    expect(trigger.getAttribute('aria-pressed')).toBeNull();
    expect(trigger.getAttribute('aria-haspopup')).toBeNull();
    expect(trigger.querySelector('svg')?.getAttribute('width')).toBe('22');
    expect(trigger.querySelector('svg')?.getAttribute('fill')).toBe('none');
    expect(trigger.classList.contains('compact-heart')).toBe(true);
    expect(trigger.classList.contains('after:min-h-[44px]')).toBe(true);
    expect(trigger.classList.contains('after:min-w-[44px]')).toBe(true);
    const slot = trigger.querySelector('span')!;
    expect(slot.classList.contains('w-[1ch]')).toBe(true);
    expect(slot.textContent).toBe('');

    key(trigger, 'Enter');
    key(trigger, ' ', 'keyup');
    click(trigger);
    expect(rowKey).not.toHaveBeenCalled();
    expect(rowClick).not.toHaveBeenCalled();
    expect(props.onLike).toHaveBeenCalledTimes(1);
    expect(props.onRate).not.toHaveBeenCalled();
    expect(props.onUnlike).not.toHaveBeenCalled();
    expect(props.onOpenChange).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('shows no digit or selection for an old like or invalid stored rating', () => {
    const trigger = render({ liked: true });
    for (const rating of [undefined, 0, 6, 2.5, NaN]) {
      render({ liked: true, rating });
      expect(trigger.textContent).toBe('');
      expect(trigger.getAttribute('aria-label')).toBe('Liked');
    }
    expect(trigger.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
    click(trigger);
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.querySelectorAll('[role="menuitemradio"]')).toHaveLength(5);
    expect(menu.querySelector('[aria-checked="true"]')).toBeNull();
  });

  it('clears the current level, chooses another by keyboard, and separates Unlike from rating', () => {
    const trigger = render({ liked: true, rating: 2, portal: false });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-label')).toBe('Liked · 2 out of 5');
    expect(trigger.textContent).toBe('2');
    expect(host.querySelectorAll('button')).toHaveLength(1);
    trigger.focus();
    click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = host.querySelector('[role="menu"]')!;
    const levels = menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    expect([...levels].map(item => item.textContent)).toEqual([1, 2, 3, 4, 5].map(labels.level));
    expect([...levels].map(item => item.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false', 'false']);
    expect(document.activeElement).toBe(levels[0]);
    click(levels[1]);
    expect(props.onRate).toHaveBeenNthCalledWith(1, null);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    render({ liked: true, portal: false });
    click(trigger);
    const first = host.querySelector('[role="menuitemradio"]')!;
    key(first, 'ArrowDown');
    key(document.activeElement!, 'Enter');
    expect(props.onRate).toHaveBeenNthCalledWith(2, 2);
    expect(document.activeElement).toBe(trigger);

    click(trigger);
    const unlike = host.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(unlike.textContent).toBe(labels.unlike);
    click(unlike);
    expect(props.onUnlike).toHaveBeenCalledTimes(1);
    expect(props.onLike).not.toHaveBeenCalled();
    expect(props.onRate).toHaveBeenCalledTimes(2);
    expect(rowClick).not.toHaveBeenCalled();
    expect(rowKey).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    expect(props.onOpenChange).toHaveBeenCalledTimes(6);
    expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false, true, false, true, false]);
  });

  it.each(['Enter', ' '])('cancels repeated activation (%j) on the trigger after selecting a rating', activationKey => {
    const trigger = render({ liked: true });
    click(trigger);
    key(document.activeElement!, activationKey);
    expect(props.onRate).toHaveBeenCalledTimes(1);
    expect(props.onRate).toHaveBeenCalledWith(1);
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    expect(key(trigger, activationKey, 'keydown', true).defaultPrevented).toBe(true);
    expect(key(trigger, activationKey, 'keyup').defaultPrevented).toBe(false);
    expect(key(trigger, activationKey).defaultPrevented).toBe(false);
    expect(rowKey).not.toHaveBeenCalled();
  });

  it('balances Escape, outside focus, outside pointer and unmount without mutations', () => {
    const trigger = render({ liked: true, rating: 5 });
    const outside = document.createElement('button');
    host.append(outside);
    click(trigger);
    key(document.activeElement!, 'Escape');
    key(trigger, 'Escape', 'keyup');
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    act(() => outside.focus());
    expect(document.activeElement).toBe(outside);
    click(trigger);
    act(() => { outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    click(trigger);
    act(() => root.render(null));
    expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false, true, false, true, false, true, false]);
    expect(props.onLike).not.toHaveBeenCalled();
    expect(props.onRate).not.toHaveBeenCalled();
    expect(props.onUnlike).not.toHaveBeenCalled();
  });

  it('closes the menu on Escape and requires a fresh Escape press to close the dialog', () => {
    const dialogClose = vi.fn();
    act(() => root.render(
      <Dialog title="Compare" closeLabel="Close dialog" onClose={dialogClose}>
        <HeartRating {...props} liked portal={false} />
      </Dialog>,
    ));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    click(trigger);
    const menu = host.querySelector('[role="menu"]')!;
    expect(menu.contains(document.activeElement)).toBe(true);

    key(document.activeElement!, 'Escape');
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(dialogClose).not.toHaveBeenCalled();

    expect(key(trigger, 'Escape', 'keydown', true).defaultPrevented).toBe(true);
    expect(dialogClose).not.toHaveBeenCalled();
    key(trigger, 'Escape', 'keyup');
    key(trigger, 'Escape');
    expect(dialogClose).toHaveBeenCalledTimes(1);
    expect(props.onLike).not.toHaveBeenCalled();
    expect(props.onRate).not.toHaveBeenCalled();
    expect(props.onUnlike).not.toHaveBeenCalled();
  });

  it('does not reopen a menu after the liked state is removed externally', () => {
    const trigger = render({ liked: true });
    click(trigger);
    render({ liked: false });
    render({ liked: true });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
  });
});
