import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Combobox from './Combobox';
import { Dialog } from './Dialog';
import { HeartRating, type HeartRatingProps } from './HeartRating';
import { Menu, MenuItem } from './Menu';

const labels = {
  like: 'Like',
  liked: 'Liked',
  unlike: 'Remove from liked',
  level: (value: number) => `${value} out of 5`,
};

function click(button: HTMLElement) {
  act(() => button.click());
}

function pointer(target: Element, type: string, pointerType = 'mouse', buttons = 0, relatedTarget?: Element) {
  act(() => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, buttons, relatedTarget }));
  });
}

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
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

  describe('mouse preview', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('rates an unliked song once without liking separately or taking input focus', () => {
      const trigger = render({ rating: 4 });
      const input = document.createElement('input');
      host.append(input);
      input.focus();
      pointer(trigger, 'pointerover');
      advance(150);
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(props.onOpenChange).not.toHaveBeenCalled();
      advance(50);
      const menu = document.querySelector('[role="group"]')!;
      expect(document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]')).toBeNull();
      expect(menu.parentElement).toBe(document.body);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(menu.querySelector('[role="separator"], [aria-pressed="true"]')).toBeNull();
      expect(document.activeElement).toBe(input);
      const levels = menu.querySelectorAll('button');
      expect(levels).toHaveLength(5);
      pointer(trigger, 'pointerout', 'mouse', 0, levels[3]);
      advance(500);
      expect(menu.isConnected).toBe(true);
      pointer(levels[3], 'pointerdown', 'mouse', 1);
      click(levels[3]);
      expect(props.onRate).toHaveBeenCalledTimes(1);
      expect(props.onRate).toHaveBeenCalledWith(4);
      expect(props.onLike).not.toHaveBeenCalled();
      expect(props.onUnlike).not.toHaveBeenCalled();
      expect(rowClick).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
      expect(menu.isConnected).toBe(false);
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
    });

    it.each(['inline', 'custom portal'])('allows crossing the gap in both directions (%s)', mode => {
      const portal = document.createElement('div');
      const trigger = render({ liked: true, portal: mode === 'inline' ? false : portal });
      host.append(portal);
      pointer(trigger, 'pointerover');
      advance(200);
      const menu = (mode === 'inline' ? host : portal).querySelector('[role="group"]')!;
      expect(menu.isConnected).toBe(true);
      pointer(trigger, 'pointerout');
      advance(100);
      pointer(menu, 'pointerover');
      advance(500);
      expect(menu.isConnected).toBe(true);
      pointer(menu, 'pointerout');
      advance(100);
      pointer(trigger, 'pointerover');
      advance(500);
      expect(menu.isConnected).toBe(true);
      pointer(trigger, 'pointerout');
      pointer(menu, 'pointerover');
      pointer(menu, 'pointerout');
      advance(500);
      expect(menu.isConnected).toBe(false);
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
      expect(props.onRate).not.toHaveBeenCalled();
      expect(props.onLike).not.toHaveBeenCalled();
      expect(props.onUnlike).not.toHaveBeenCalled();
    });

    it.each(['touch', 'pen', 'drag'])('ignores %s entry', source => {
      const trigger = render({ liked: true });
      if (source === 'drag') pointer(trigger, 'pointerover', 'mouse', 1);
      else pointer(trigger, 'pointerover', source);
      advance(500);
      expect(props.onOpenChange).not.toHaveBeenCalled();
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
    });

    it.each(['leave', 'Escape', 'scroll', 'outside', 'dragstart', 'unmount'])('cancels pending hover on %s', reason => {
      const trigger = render({ liked: true });
      pointer(trigger, 'pointerover');
      advance(100);
      if (reason === 'leave') pointer(trigger, 'pointerout');
      if (reason === 'Escape') key(document.body, 'Escape');
      if (reason === 'scroll') act(() => { host.dispatchEvent(new Event('scroll')); });
      if (reason === 'outside') pointer(document.body, 'pointerdown');
      if (reason === 'dragstart') act(() => { host.dispatchEvent(new Event('dragstart')); });
      if (reason === 'unmount') act(() => root.render(null));
      advance(500);
      expect(props.onOpenChange).not.toHaveBeenCalled();
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
    });

    it.each(['input', 'textarea'] as const)('leaves Escape and repeats with the focused %s during rename', Field => {
      const save = vi.fn();
      const cancel = vi.fn((event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (event.key === 'Escape') event.currentTarget.value = 'Original title';
      });
      act(() => root.render(
        <>
          <Field defaultValue="Draft title" onKeyDown={cancel} onBlur={save} />
          <HeartRating {...props} liked />
        </>,
      ));
      const editor = host.querySelector(Field)!;
      editor.focus();
      pointer(host.querySelector('button')!, 'pointerover');
      advance(200);
      expect(document.querySelector('[role="group"]')).not.toBeNull();
      expect(editor.value).toBe('Draft title');
      expect(key(editor, 'Escape').defaultPrevented).toBe(false);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(editor.value).toBe('Original title');
      expect(document.querySelector('[role="group"]')).toBeNull();
      expect(key(editor, 'Escape', 'keydown', true).defaultPrevented).toBe(false);
      expect(cancel).toHaveBeenCalledTimes(2);
      key(editor, 'Escape', 'keyup');
      expect(document.activeElement).toBe(editor);
      expect(save).not.toHaveBeenCalled();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
      expect(props.onRate).not.toHaveBeenCalled();
      expect(props.onLike).not.toHaveBeenCalled();
      expect(props.onUnlike).not.toHaveBeenCalled();
    });

    it('passes Escape from an editable descendant to its editor while dismissing the preview', () => {
      const cancel = vi.fn();
      act(() => root.render(
        <>
          <div contentEditable suppressContentEditableWarning tabIndex={0} onKeyDown={cancel}>
            <span>Draft title</span>
          </div>
          <HeartRating {...props} liked portal={false} />
        </>,
      ));
      const editor = host.querySelector<HTMLElement>('[contenteditable]')!;
      editor.focus();
      pointer(host.querySelector('button')!, 'pointerover');
      advance(200);
      expect(host.querySelector('[role="group"]')).not.toBeNull();
      expect(key(editor.querySelector('span')!, 'Escape').defaultPrevented).toBe(false);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(editor);
      expect(host.querySelector('[role="group"]')).toBeNull();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
    });

    it.each(['scroll', 'outside', 'unmount'])('dismisses a visible preview on %s without restoring to the heart', reason => {
      const trigger = render({ liked: true });
      const input = document.createElement('input');
      host.append(input);
      input.focus();
      pointer(trigger, 'pointerover');
      advance(200);
      expect(document.activeElement).toBe(input);
      if (reason === 'scroll') act(() => { host.dispatchEvent(new Event('scroll')); });
      if (reason === 'outside') pointer(input, 'pointerdown');
      if (reason === 'unmount') act(() => root.render(null));
      advance(500);
      expect(document.activeElement).toBe(input);
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
      expect(props.onRate).not.toHaveBeenCalled();
      expect(props.onLike).not.toHaveBeenCalled();
      expect(props.onUnlike).not.toHaveBeenCalled();
    });

    it('does not offer ratings until a generation card has a library song ID', () => {
      const trigger = render({ songId: null });
      pointer(trigger, 'pointerover');
      advance(500);
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(props.onOpenChange).not.toHaveBeenCalled();
      expect(props.onRate).not.toHaveBeenCalled();

      pointer(trigger, 'pointerout');
      render({ songId: 'saved' });
      pointer(trigger, 'pointerover');
      advance(200);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      render({ songId: null });
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
    });

    it.each([100, 250])('cancels hover after %i ms when the mounted heart switches songs', delay => {
      const trigger = render({ songId: 'one', liked: true });
      pointer(trigger, 'pointerover');
      advance(delay);
      expect(trigger.getAttribute('aria-expanded')).toBe(String(delay >= 200));
      const nextRate = vi.fn();
      expect(render({ songId: 'two', liked: true, onRate: nextRate })).toBe(trigger);
      advance(500);
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual(delay < 200 ? [] : [true, false]);
      expect(props.onRate).not.toHaveBeenCalled();
      expect(nextRate).not.toHaveBeenCalled();
    });

    it('dismisses only the preview on Escape from a dialog button', () => {
      const dialogClose = vi.fn();
      act(() => root.render(
        <Dialog title="Compare" closeLabel="Close dialog" onClose={dialogClose}>
          <HeartRating {...props} liked portal={false} />
        </Dialog>,
      ));
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')!;
      act(() => button.focus());
      pointer(host.querySelector('[aria-haspopup="menu"]')!, 'pointerover');
      advance(200);
      expect(host.querySelector('[role="group"]')).not.toBeNull();
      expect(key(button, 'Escape').defaultPrevented).toBe(true);
      expect(host.querySelector('[role="group"]')).toBeNull();
      expect(document.activeElement).toBe(button);
      expect(key(button, 'Escape', 'keydown', true).defaultPrevented).toBe(true);
      expect(dialogClose).not.toHaveBeenCalled();
      key(button, 'Escape', 'keyup');
      key(button, 'Escape');
      expect(dialogClose).toHaveBeenCalledTimes(1);
    });

    it('dismisses the preview without taking Escape from an open combobox', () => {
      act(() => root.render(
        <>
          <Combobox value="one" options={[{ value: 'one', label: 'One' }]} label="Song" onChange={vi.fn()} />
          <HeartRating {...props} liked portal={false} />
        </>,
      ));
      const input = host.querySelector('input')!;
      act(() => input.focus());
      expect(input.getAttribute('aria-expanded')).toBe('true');
      const heart = host.querySelector('button')!;
      pointer(heart, 'pointerover');
      advance(200);
      expect(heart.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(input);

      expect(key(input, 'Escape').defaultPrevented).toBe(false);
      expect(input.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(heart.getAttribute('aria-expanded')).toBe('false');
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
    });

    it('leaves Escape with the focused actions menu when hovering a heart', () => {
      const closeActions = vi.fn();
      act(() => root.render(
        <>
          <HeartRating {...props} liked />
          <Menu anchor={null} label="Actions" onClose={closeActions}>
            <MenuItem>Action</MenuItem>
          </Menu>
        </>,
      ));
      const action = document.querySelector('[role="menuitem"]')!;
      pointer(host.querySelector('button')!, 'pointerover');
      advance(500);
      expect(document.activeElement).toBe(action);
      expect(props.onOpenChange).not.toHaveBeenCalled();
      key(action, 'Escape');
      key(action, 'Escape', 'keyup');
      expect(closeActions).toHaveBeenCalledTimes(1);
    });

    it('transfers pending and visible previews between adjacent hearts', () => {
      act(() => root.render(
        <>
          <HeartRating {...props} liked rating={1} />
          <HeartRating {...props} liked rating={2} />
        </>,
      ));
      const [first, second] = host.querySelectorAll('button');
      pointer(first, 'pointerover');
      advance(100);
      pointer(second, 'pointerover');
      advance(100);
      expect(props.onOpenChange).not.toHaveBeenCalled();
      advance(100);
      expect(second.getAttribute('aria-expanded')).toBe('true');
      pointer(first, 'pointerover');
      advance(300);
      expect(first.getAttribute('aria-expanded')).toBe('true');
      expect(second.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelectorAll('[role="group"], [role="menu"]')).toHaveLength(1);
      click(document.querySelector<HTMLButtonElement>('[aria-pressed="true"]')!);
      expect(props.onRate).toHaveBeenCalledWith(null);
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false, true, false]);
    });

    it.each([100, 250])('keeps the single like action after hovering for %i ms', delay => {
      const trigger = render();
      pointer(trigger, 'pointerover');
      advance(delay);
      pointer(trigger, 'pointerdown', 'mouse', 1);
      click(trigger);
      render({ liked: true });
      advance(500);
      expect(props.onLike).toHaveBeenCalledTimes(1);
      expect(props.onRate).not.toHaveBeenCalled();
      expect(document.querySelector('[role="group"], [role="menu"]')).toBeNull();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual(delay < 200 ? [] : [true, false]);
    });

    it.each(['click', 'Enter', ' '])('pins the preview on %j until another click', activation => {
      const trigger = render({ liked: true });
      pointer(trigger, 'pointerover');
      advance(200);
      const menu = document.querySelector('[role="group"]')!;
      if (activation === 'click') pointer(trigger, 'pointerdown', 'mouse', 1);
      act(() => trigger.focus());
      if (activation !== 'click') {
        expect(key(trigger, activation).defaultPrevented).toBe(false);
        if (activation === ' ') key(trigger, activation, 'keyup');
      }
      click(trigger);
      expect(menu.getAttribute('role')).toBe('menu');
      expect(menu.querySelectorAll('[role="menuitemradio"]')).toHaveLength(5);
      expect(document.activeElement).toBe(menu.querySelector('button'));
      pointer(trigger, 'pointerout');
      advance(500);
      expect(menu.isConnected).toBe(true);
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true]);
      click(trigger);
      expect(menu.isConnected).toBe(false);
      expect(document.activeElement).toBe(trigger);
      expect(rowKey).not.toHaveBeenCalled();
      expect(rowClick).not.toHaveBeenCalled();
      expect(vi.mocked(props.onOpenChange!).mock.calls.flat()).toEqual([true, false]);
    });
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
