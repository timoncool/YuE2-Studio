import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hint } from './Hint';

describe('Hint', () => {
  let host: HTMLDivElement;
  let root: Root;
  let trigger: HTMLElement;

  const tooltip = () => document.querySelector('[role="tooltip"]');

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<Hint text="Help" />));
    trigger = host.querySelector<HTMLElement>('[role="button"]')!;
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('stays open after a tap that first opens it through focus and hover', () => {
    expect(tooltip()).toBeNull();
    act(() => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })); });
    act(() => trigger.focus());
    act(() => { trigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(tooltip()?.textContent).toBe('Help');
    act(() => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(tooltip()?.textContent).toBe('Help');
  });

  it('closes on a pointer click when it was already open after a click', () => {
    act(() => trigger.click());
    expect(tooltip()?.textContent).toBe('Help');
    act(() => { trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })); });
    act(() => { trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
    expect(tooltip()).toBeNull();
  });

  it('still toggles on Enter', () => {
    act(() => trigger.focus());
    expect(tooltip()?.textContent).toBe('Help');
    act(() => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(tooltip()).toBeNull();
    act(() => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(tooltip()?.textContent).toBe('Help');
  });
});
