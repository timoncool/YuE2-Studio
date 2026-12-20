import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UI_SCALE_EVENT } from '../../services/uiScale';
import { Dialog } from './Dialog';
import { Menu, MenuItem } from './Menu';

function press(target: Element, key: string, repeat = false) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat });
  act(() => { target.dispatchEvent(event); });
  return event;
}

describe('Menu', () => {
  let host: HTMLDivElement;
  let anchor: HTMLButtonElement;
  let outside: HTMLButtonElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    anchor = document.createElement('button');
    outside = document.createElement('button');
    document.body.append(anchor, host, outside);
    root = createRoot(host);
    anchor.focus();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    anchor.remove();
    outside.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('focuses and activates enabled items, wraps navigation and keeps action keys out of the row', () => {
    const select = vi.fn();
    const ancestorKey = vi.fn();
    const ancestorClick = vi.fn();
    act(() => root.render(
      <div onKeyDown={ancestorKey} onClick={ancestorClick}>
        <Menu anchor={anchor} label="Actions" onClose={vi.fn()}>
          <MenuItem disabled>Unavailable</MenuItem>
          <MenuItem onClick={select}>First</MenuItem>
          <div role="group">
            <MenuItem aria-disabled="true">Also unavailable</MenuItem>
            <MenuItem role="menuitemradio" aria-checked={true} onClick={select}>Last</MenuItem>
          </div>
        </Menu>
      </div>,
    ));

    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const [disabled, first, , last] = menu.querySelectorAll('button');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.getAttribute('aria-label')).toBe('Actions');
    expect(disabled.disabled).toBe(true);
    expect(disabled.classList.contains('opacity-50')).toBe(true);
    expect(last.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(first);
    press(first, 'ArrowDown');
    expect(document.activeElement).toBe(last);
    press(last, 'ArrowDown');
    expect(document.activeElement).toBe(first);
    press(first, 'ArrowUp');
    expect(document.activeElement).toBe(last);
    press(last, 'Home');
    expect(document.activeElement).toBe(first);
    press(first, 'End');
    expect(document.activeElement).toBe(last);
    expect(press(last, 'Enter').defaultPrevented).toBe(true);
    expect(press(last, ' ').defaultPrevented).toBe(true);
    expect(select).toHaveBeenCalledTimes(2);
    expect(ancestorKey).not.toHaveBeenCalled();
    expect(ancestorClick).not.toHaveBeenCalled();
  });

  it('leaves focus and typing with the current control until a preview becomes a regular menu', () => {
    const close = vi.fn();
    outside.focus();
    function render(preview: boolean) {
      act(() => root.render(
        <Menu anchor={anchor} label="Actions" preview={preview} onClose={close}>
          <MenuItem role={preview ? 'button' : 'menuitem'} disabled>Unavailable</MenuItem>
          <MenuItem role={preview ? 'button' : 'menuitem'}>First</MenuItem>
        </Menu>,
      ));
    }

    render(true);
    const menu = document.querySelector('[role="group"]')!;
    expect(document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]')).toBeNull();
    const first = menu.querySelectorAll('button')[1];
    expect(document.activeElement).toBe(outside);
    expect(press(outside, 'ArrowDown').defaultPrevented).toBe(false);
    expect(press(outside, ' ').defaultPrevented).toBe(false);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => { first.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outside);

    render(false);
    expect(menu.getAttribute('role')).toBe('menu');
    expect(document.activeElement).toBe(first);
    expect(close).not.toHaveBeenCalled();
    expect(press(first, 'Escape').defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(anchor);
    anchor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
  });

  it('lets a toggle click close the menu after focus returns to the opener', () => {
    function Example() {
      const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
      return (
        <>
          <button type="button" onClick={event => setTrigger(trigger ? null : event.currentTarget)}>Toggle menu</button>
          {trigger && (
            <Menu anchor={trigger} label="Actions" onClose={() => setTrigger(null)}>
              <MenuItem>Action</MenuItem>
            </Menu>
          )}
        </>
      );
    }
    act(() => root.render(<Example />));
    const trigger = host.querySelector('button')!;
    act(() => trigger.click());
    const menu = document.querySelector('[role="menu"]')!;
    expect(menu.contains(document.activeElement)).toBe(true);

    act(() => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      trigger.focus();
    });
    expect(document.querySelector('[role="menu"]')).toBe(menu);

    act(() => trigger.click());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    act(() => trigger.click());
    act(() => trigger.focus());
    act(() => outside.focus());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it.each(['stopPropagation', 'preventDefault'] as const)('lets a child consume Escape with %s', consume => {
    const close = vi.fn();
    const childKey = vi.fn((event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Escape') event[consume]();
    });
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" onClose={close}>
        <MenuItem onKeyDown={childKey}>Inline action</MenuItem>
        <MenuItem>Other action</MenuItem>
      </Menu>,
    ));
    const menu = document.querySelector('[role="menu"]')!;
    const [child, other] = menu.querySelectorAll('button');
    press(child, 'Escape');
    expect(childKey).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(child);

    press(child, 'ArrowDown');
    expect(document.activeElement).toBe(other);
    expect(press(other, 'Escape').defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    anchor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
  });

  it.each(['item', 'trigger'])('dismisses the menu from the %s before either dialog and consumes Escape repeats', target => {
    const dialogClose = vi.fn();
    const outerClose = vi.fn();
    const triggerKey = vi.fn();
    function Example() {
      const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
      return (
        <Dialog title="Outer" closeLabel="Close outer dialog" onClose={outerClose}>
          <Dialog title="Compare" closeLabel="Close dialog" onClose={dialogClose}>
            <button type="button" onClick={event => setTrigger(event.currentTarget)} onKeyDown={triggerKey}>
              Open menu
            </button>
            {trigger && (
              <Menu anchor={trigger} label="Actions" portal={false} onClose={() => setTrigger(null)}>
                <MenuItem>Action</MenuItem>
              </Menu>
            )}
          </Dialog>
        </Dialog>
      );
    }
    act(() => root.render(<Example />));
    const [, dialog] = host.querySelectorAll('[role="dialog"]');
    const [closeButton, trigger] = dialog.querySelectorAll('button');
    act(() => trigger.click());
    const item = dialog.querySelector('[role="menuitem"]')!;
    expect(document.activeElement).toBe(item);
    if (target === 'trigger') {
      act(() => trigger.focus());
      expect(document.activeElement).toBe(trigger);
      expect(dialog.querySelector('[role="menu"]')).not.toBeNull();
      expect(press(trigger, 'ArrowDown').defaultPrevented).toBe(false);
    }
    const escapeTarget = target === 'item' ? item : trigger;
    triggerKey.mockClear();
    expect(press(escapeTarget, 'Escape', true).defaultPrevented).toBe(true);
    expect(dialog.querySelector('[role="menu"]')).not.toBeNull();
    expect(press(escapeTarget, 'Escape').defaultPrevented).toBe(true);
    expect(dialog.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(triggerKey).not.toHaveBeenCalled();
    expect(dialogClose).not.toHaveBeenCalled();

    expect(press(trigger, 'Escape', true).defaultPrevented).toBe(true);
    expect(dialogClose).not.toHaveBeenCalled();

    press(trigger, 'Tab');
    expect(document.activeElement).toBe(closeButton);
    expect(press(closeButton, 'Escape', true).defaultPrevented).toBe(true);
    expect(dialogClose).not.toHaveBeenCalled();
    closeButton.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    expect(press(closeButton, 'Escape').defaultPrevented).toBe(true);
    expect(dialogClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled();
  });

  it.each(['item', 'opener'])('dismisses only the inline submenu on Escape from its %s', target => {
    const outerClose = vi.fn();
    function Example() {
      const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
      return (
        <Menu anchor={anchor} label="Actions" onClose={outerClose}>
          <MenuItem onClick={event => setOpener(event.currentTarget)}>More actions</MenuItem>
          {opener && (
            <Menu anchor={opener} label="More actions" portal={false} onClose={() => setOpener(null)}>
              <MenuItem>Submenu action</MenuItem>
            </Menu>
          )}
        </Menu>
      );
    }
    act(() => root.render(<Example />));
    const outer = document.querySelector('[aria-label="Actions"]')!;
    const opener = outer.querySelector('button')!;
    act(() => opener.click());
    const inner = outer.querySelector('[role="menu"]')!;
    const item = inner.querySelector('button')!;
    expect(document.activeElement).toBe(item);
    if (target === 'opener') act(() => opener.focus());

    expect(press(target === 'opener' ? opener : item, 'Escape').defaultPrevented).toBe(true);
    expect(outer.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(press(opener, 'Escape', true).defaultPrevented).toBe(true);
    expect(outerClose).not.toHaveBeenCalled();

    opener.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    expect(press(opener, 'Escape').defaultPrevented).toBe(true);
    expect(outerClose).toHaveBeenCalledTimes(1);
    anchor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
  });

  it('right-aligns, flips above the anchor and clamps a context point to the viewport', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return new DOMRect(280, window.innerHeight - 42, 40, 30);
      if (this.parentElement?.parentElement === host && this.parentElement.getAttribute('aria-hidden') === 'true') {
        return new DOMRect(0, 0, Number.parseFloat(this.style.width), Number.parseFloat(this.style.height));
      }
      return new DOMRect(0, 0, 200, 180);
    });
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" portal={host} onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
    ));
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.style.left).toBe('120px');
    expect(menu.style.top).toBe(`${window.innerHeight - 230}px`);
    expect(menu.dataset.side).toBe('above');

    act(() => root.render(
      <Menu anchor={null} position={{ x: window.innerWidth, y: -20 }} label="Actions" portal={host} onClose={vi.fn()}>
        <MenuItem>Action</MenuItem>
      </Menu>,
    ));
    expect(menu.style.left).toBe(`${window.innerWidth - 208}px`);
    expect(menu.style.top).toBe('8px');
    expect(menu.dataset.side).toBe('below');

    act(() => root.render(
      <Menu anchor={null} position={{ x: -20, y: window.innerHeight }} label="Actions" portal={host} onClose={vi.fn()}>
        <MenuItem>Action</MenuItem>
      </Menu>,
    ));
    expect(menu.style.left).toBe('8px');
    expect(menu.style.top).toBe(`${window.innerHeight - 188}px`);
  });

  it('updates anchored and context menu placement at 150% CSS zoom', () => {
    const rootStyle = document.documentElement.style;
    const previousZoom = rootStyle.zoom;
    const close = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return new DOMRect(380, window.innerHeight - 52, 40, 30);
      return new DOMRect(0, 0, 300, 270);
    });
    try {
      act(() => root.render(
        <Menu anchor={anchor} label="Actions" onClose={close}><MenuItem>Action</MenuItem></Menu>,
      ));
      rootStyle.zoom = '1.5';
      act(() => { window.dispatchEvent(new Event(UI_SCALE_EVENT)); });
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
      expect(menu.style.left).toBe('80px');
      expect(Number.parseFloat(menu.style.top)).toBeCloseTo((window.innerHeight - 334) / 1.5, 5);
      expect(menu.dataset.side).toBe('above');

      act(() => root.render(
        <Menu anchor={null} position={{ x: window.innerWidth, y: window.innerHeight }} label="Actions" onClose={close}>
          <MenuItem>Action</MenuItem>
        </Menu>,
      ));
      expect(Number.parseFloat(menu.style.left)).toBeCloseTo((window.innerWidth - 312) / 1.5, 5);
      expect(Number.parseFloat(menu.style.top)).toBeCloseTo((window.innerHeight - 282) / 1.5, 5);
      expect(Number.parseFloat(menu.style.maxWidth)).toBeCloseTo(window.innerWidth / 1.5 - 16, 5);
      expect(Number.parseFloat(menu.style.maxHeight)).toBeCloseTo(window.innerHeight / 1.5 - 16, 5);
    } finally {
      rootStyle.zoom = previousZoom;
    }
  });

  it.each([
    { expandedHeight: 540, roundedScroll: 0, initialClip: 0 },
    { expandedHeight: 360, roundedScroll: 1, initialClip: 0.5 },
  ])('preserves manual scroll and keeps the focused row visible with $initialClip px of rounding', ({
    expandedHeight, roundedScroll, initialClip,
  }) => {
    vi.stubGlobal('innerHeight', 300);
    let anchorBox = new DOMRect(280, 140, 40, 40);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return anchorBox;
      if (this.getAttribute('role') === 'menuitem') {
        const menu = this.parentElement!;
        const top = menu.getBoundingClientRect().top + Number(this.dataset.offset) - menu.scrollTop * 1.5;
        return new DOMRect(0, top, 200, 36);
      }
      if (this.getAttribute('role') !== 'menu') return new DOMRect();
      const top = Number.parseFloat(this.style.top || '0') * 1.5;
      const height = Math.min(240, Number.parseFloat(this.style.maxHeight) * 1.5);
      this.scrollTop = Math.min(this.scrollTop, (240 - height) / 1.5);
      return new DOMRect(0, top, 200, height);
    });
    const rootStyle = document.documentElement.style;
    const previousZoom = rootStyle.zoom;
    rootStyle.zoom = '1.5';
    const activateLast = vi.fn();
    try {
      act(() => root.render(
        <Menu anchor={anchor} label="Actions" onClose={vi.fn()}>
          <MenuItem data-offset="0">First</MenuItem>
          <MenuItem data-offset="72">Middle</MenuItem>
          <MenuItem data-offset="192" onClick={activateLast}>Last</MenuItem>
        </Menu>,
      ));
      const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
      const [first, middle, last] = menu.querySelectorAll('button');
      let scrollTop = menu.scrollTop;
      Object.defineProperty(menu, 'scrollTop', {
        get: () => scrollTop,
        set: (offset: number) => { scrollTop = Math.round(offset); },
      });
      expect(menu.dataset.side).toBe('above');
      expect(Number.parseFloat(menu.style.maxHeight)).toBeCloseTo(116 / 1.5);
      expect(menu.getBoundingClientRect().top).toBeCloseTo(12);
      expect(menu.getBoundingClientRect().bottom).toBeCloseTo(anchorBox.top - 12);

      menu.scrollTop = 42;
      press(first, 'ArrowDown');
      expect(document.activeElement).toBe(middle);
      anchorBox = new DOMRect(280, 70, 40, 40);
      act(() => { window.dispatchEvent(new Event('resize')); });
      expect(menu.dataset.side).toBe('below');
      expect(Number.parseFloat(menu.style.maxHeight)).toBeCloseTo(166 / 1.5);
      expect(menu.getBoundingClientRect().top).toBeCloseTo(anchorBox.bottom + 12);
      expect(menu.getBoundingClientRect().bottom).toBeCloseTo(window.innerHeight - 12);
      expect(menu.scrollTop).toBe(42);

      press(middle, 'Home');
      expect(document.activeElement).toBe(first);
      menu.scrollTop = 42;
      expect(first.getBoundingClientRect().bottom).toBeLessThan(menu.getBoundingClientRect().top);
      vi.stubGlobal('innerWidth', window.innerWidth - 20);
      act(() => { window.dispatchEvent(new Event('resize')); });
      expect(menu.scrollTop).toBe(42);
      expect(document.activeElement).toBe(first);

      vi.stubGlobal('innerHeight', expandedHeight);
      act(() => { window.dispatchEvent(new Event('resize')); });
      press(first, 'Home');
      expect(menu.scrollTop).toBe(0);
      press(first, 'End');
      expect(document.activeElement).toBe(last);
      expect(menu.scrollTop).toBe(roundedScroll);
      expect(Math.max(0, last.getBoundingClientRect().bottom - menu.getBoundingClientRect().bottom))
        .toBeCloseTo(initialClip);
      const refocus = vi.spyOn(last, 'focus');

      vi.stubGlobal('innerHeight', 299);
      act(() => { window.dispatchEvent(new Event('resize')); });
      const panel = menu.getBoundingClientRect();
      const row = last.getBoundingClientRect();
      expect(panel.height).toBeCloseTo(165);
      expect(row.top).toBeGreaterThanOrEqual(panel.top);
      expect(row.bottom).toBeCloseTo(panel.bottom);
      expect(document.activeElement).toBe(last);
      expect(refocus).not.toHaveBeenCalled();
      expect(press(last, 'Enter').defaultPrevented).toBe(true);
      expect(activateLast).toHaveBeenCalledTimes(1);
    } finally {
      rootStyle.zoom = previousZoom;
    }
  });

  it.each([0, 20])('keeps the menu visible when each side has %i pixels and cannot fit an item', space => {
    vi.stubGlobal('innerHeight', 300);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return new DOMRect(280, 16 + space, 40, 268 - 2 * space);
      if (this.getAttribute('role') === 'menuitem') return new DOMRect(0, 212, 200, 32);
      const top = Number.parseFloat(this.style.top || '0');
      return new DOMRect(0, top, 200, Math.min(80, Number.parseFloat(this.style.maxHeight)));
    });
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
    ));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.getBoundingClientRect().height).toBe(80);
    expect(menu.getBoundingClientRect().bottom).toBe(292);
    expect(document.activeElement).toBe(menu.querySelector('button'));
  });

  it.each(['inline', 'custom portal'])('converts viewport placement for a translated %s at 150%% zoom', mode => {
    host.style.transform = 'translate(60px, 40px)';
    const portal = mode === 'inline' ? false : host;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return new DOMRect(380, 100, 40, 30);
      if (this.matches('[role="menu"]')) return new DOMRect(90, 60, 300, 180);
      if (this.parentElement?.parentElement === host && this.parentElement.getAttribute('aria-hidden') === 'true') {
        return new DOMRect(90, 60, Number.parseFloat(this.style.width) * 1.5, Number.parseFloat(this.style.height) * 1.5);
      }
      return new DOMRect();
    });
    const rootStyle = document.documentElement.style;
    const previousZoom = rootStyle.zoom;
    rootStyle.zoom = '1.5';
    try {
      act(() => root.render(
        <Menu anchor={anchor} label="Actions" portal={portal} onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
      ));
      const menu = host.querySelector<HTMLElement>('[role="menu"]')!;
      expect(menu.style.left).toBe('20px');
      expect(Number.parseFloat(menu.style.top)).toBeCloseTo((142 - 60) / 1.5);

      act(() => root.render(
        <Menu anchor={null} position={{ x: 48, y: 30 }} label="Actions" portal={portal} onClose={vi.fn()}>
          <MenuItem>Action</MenuItem>
        </Menu>,
      ));
      expect(menu.style.left).toBe('-28px');
      expect(menu.style.top).toBe('-20px');
    } finally {
      rootStyle.zoom = previousZoom;
    }
  });

  it.each([
    { mode: 'inline', transformed: false },
    { mode: 'custom portal', transformed: false },
    { mode: 'inline', transformed: true },
    { mode: 'custom portal', transformed: true },
  ])('anchors a $mode at 90% zoom with layout rounding (transformed: $transformed)', ({ mode, transformed }) => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 900);
    const portal = mode === 'inline' ? false : host;
    const zoom = 0.9;
    const originX = transformed ? 64 * zoom : 0;
    const originY = transformed ? 40 * zoom : 0;
    const transformX = transformed ? 0.8 : 1;
    const transformY = transformed ? 1.25 : 1;
    if (transformed) host.style.transform = 'translate(64px, 40px) scale(.8, 1.25)';
    const anchorBox = new DOMRect(700, 500, 60, 30);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return anchorBox;
      if (this.matches('[role="menu"]')) {
        const left = originX + Number.parseFloat(this.style.left || '0') * zoom * transformX;
        const top = originY + Number.parseFloat(this.style.top || '0') * zoom * transformY;
        return new DOMRect(left, top, 208 * zoom * transformX, 180 * zoom * transformY);
      }
      if (this.parentElement?.parentElement === host && this.parentElement.getAttribute('aria-hidden') === 'true') {
        const width = Math.round(Number.parseFloat(this.style.width) * zoom * 64) / 64;
        const height = Math.round(Number.parseFloat(this.style.height) * zoom * 64) / 64;
        return new DOMRect(originX, originY, width * transformX, height * transformY);
      }
      return new DOMRect();
    });
    const rootStyle = document.documentElement.style;
    const previousZoom = rootStyle.zoom;
    rootStyle.zoom = '0.9';
    try {
      act(() => root.render(
        <Menu anchor={anchor} label="Actions" portal={portal} onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
      ));
      const placement = host.querySelector('[role="menu"]')!.getBoundingClientRect();
      expect(Math.abs(placement.right - anchorBox.right)).toBeLessThan(0.25);
      expect(Math.abs(placement.top - (anchorBox.bottom + 8 * zoom))).toBeLessThan(0.25);
    } finally {
      rootStyle.zoom = previousZoom;
    }
  });

  it('does not clip a menu that fits below the anchor inside a scaled custom portal', () => {
    vi.stubGlobal('innerHeight', 300);
    host.style.transform = 'translate(40px, 30px) scale(.5)';
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === anchor) return new DOMRect(280, 70, 40, 34);
      if (this.getAttribute('role') === 'menu') {
        const left = 40 + Number.parseFloat(this.style.left || '0') * 0.5;
        const top = 30 + Number.parseFloat(this.style.top || '0') * 0.5;
        return new DOMRect(left, top, 104, Math.min(160, Number.parseFloat(this.style.maxHeight) * 0.5));
      }
      if (this.parentElement?.parentElement === host && this.parentElement.getAttribute('aria-hidden') === 'true') {
        return new DOMRect(40, 30, Number.parseFloat(this.style.width) * 0.5, Number.parseFloat(this.style.height) * 0.5);
      }
      return new DOMRect(0, 112, 104, 20);
    });
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" portal={host} onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
    ));
    const menu = host.querySelector('[role="menu"]')!;
    const box = menu.getBoundingClientRect();
    expect(box.right).toBe(320);
    expect(box.top).toBe(112);
    expect(box.height).toBe(160);
  });

  it('isolates the probe from a small scrollable custom portal', () => {
    host.style.cssText = 'height: 80px; overflow: auto; transform: translateY(10px)';
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" portal={host} onClose={vi.fn()}><MenuItem>Action</MenuItem></Menu>,
    ));

    const clip = host.querySelector<HTMLElement>(':scope > [aria-hidden="true"]')!;
    const probe = clip.firstElementChild as HTMLElement;
    expect(clip.style.width).toBe('0px');
    expect(clip.style.height).toBe('0px');
    expect(clip.style.overflow).toBe('clip');
    expect(Number.parseFloat(probe.style.height)).toBeGreaterThan(80);
  });

  it('follows an anchor that moves without changing size or scrolling', () => {
    let anchorBox = new DOMRect(280, 40, 40, 30);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this === anchor ? anchorBox : new DOMRect(0, 0, 200, 180);
    });
    const requestFrame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    const cancelFrame = vi.spyOn(window, 'cancelAnimationFrame');
    const close = vi.fn();
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" onClose={close}><MenuItem>Action</MenuItem></Menu>,
    ));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.style.left).toBe('120px');
    expect(menu.style.top).toBe('78px');

    anchorBox = new DOMRect(320, 120, 40, 30);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    act(() => requestFrame.mock.lastCall![0](0));
    expect(menu.style.left).toBe('160px');
    expect(menu.style.top).toBe('158px');
    expect(close).not.toHaveBeenCalled();

    act(() => root.render(null));
    expect(cancelFrame).toHaveBeenCalledWith(1);
  });

  it.each(['pointer', 'scroll', 'focus', 'Tab'])('dismisses on outside %s but not on interaction inside', method => {
    const close = vi.fn();
    act(() => root.render(
      <Menu anchor={anchor} label="Actions" onClose={close}>
        <MenuItem>First</MenuItem>
        <MenuItem>Last</MenuItem>
      </Menu>,
    ));
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const last = menu.querySelectorAll('button')[1];
    act(() => {
      last.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      menu.dispatchEvent(new Event('scroll'));
      last.focus();
    });
    expect(close).not.toHaveBeenCalled();

    if (method === 'Tab') {
      expect(press(last, 'Tab').defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(anchor);
    } else {
      act(() => {
        if (method === 'pointer') outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        if (method === 'scroll') outside.dispatchEvent(new Event('scroll'));
        if (method === 'focus') outside.focus();
      });
    }
    expect(close).toHaveBeenCalledTimes(1);
    if (method === 'scroll') expect(document.activeElement).toBe(anchor);
    if (method === 'focus') expect(document.activeElement).toBe(outside);
  });
});
