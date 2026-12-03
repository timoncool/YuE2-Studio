import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog } from './Dialog';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('Dialog', () => {
  let host: HTMLDivElement;
  let root: Root;
  let opener: HTMLButtonElement;
  const onClose = vi.fn();

  const show = (open: boolean) => act(() => root.render(
    <>
      <button id="opener">open</button>
      {open && (
        <Dialog title="Comparison" closeLabel="Close" onClose={onClose}>
          <input aria-label="first" />
          <button>last</button>
        </Dialog>
      )}
    </>,
  ));
  const key = (value: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init });
    act(() => { document.activeElement?.dispatchEvent(event); });
    return event;
  };

  beforeEach(() => {
    onClose.mockClear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    show(false);
    opener = host.querySelector('#opener')!;
    opener.focus();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('is a modal dialog named by its title', () => {
    show(true);
    const dialog = host.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const label = document.getElementById(dialog.getAttribute('aria-labelledby')!);
    expect(label?.textContent).toBe('Comparison');
  });

  it('takes the focus in, and gives it back to what opened it', () => {
    show(true);
    expect(host.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true);
    show(false);
    expect(document.activeElement).toBe(opener);
  });

  it('closes on Escape, on the close button and on the backdrop, but not on a click inside', () => {
    show(true);
    expect(key('Escape').defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(2);

    act(() => host.querySelector<HTMLElement>('[role="dialog"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(2);
    act(() => host.querySelector<HTMLElement>('[role="dialog"]')!.parentElement!.click());
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('leaves an Escape that a menu inside already took', () => {
    show(true);
    const input = host.querySelector<HTMLInputElement>('input')!;
    input.addEventListener('keydown', event => event.preventDefault());
    input.focus();
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps Tab inside, wrapping at both ends', () => {
    show(true);
    const dialog = host.querySelector('[role="dialog"]')!;
    const last = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'last')!;
    last.focus();
    expect(key('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(dialog.querySelector('button[aria-label="Close"]'));
    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });
});
