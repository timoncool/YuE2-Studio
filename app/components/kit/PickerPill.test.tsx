import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PickerOption, PickerPill } from './PickerPill';
import { Segments } from './Segments';

let host: HTMLDivElement;
let root: Root;
const width = window.innerWidth;
const height = window.innerHeight;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.innerWidth = width;
  window.innerHeight = height;
});

function open(sheet: boolean) {
  act(() => root.render(
    <PickerPill label="Own melody" sheet={sheet}>
      {close => <PickerOption selected={false} action name="Hum" onPick={close} />}
    </PickerPill>,
  ));
  act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup]')!.click());
  return document.querySelector<HTMLElement>('[role="menu"]')!;
}

describe('PickerPill sheet', () => {
  it('opens along the bottom edge, full width, when the window is narrower than 480 px', () => {
    window.innerWidth = 375;
    window.innerHeight = 800;
    const menu = open(true);
    expect(menu.dataset.sheet).toBe('true');
    expect(menu.style.left).toBe('0px');
    expect(menu.style.bottom).toBe('0px');
    expect(menu.style.width).toBe('375px');
    expect(menu.style.maxHeight).toBe('384px');
    expect(menu.className).toContain('rounded-t-xl');
  });

  it('is an ordinary list under its trigger on a wide window, or without the sheet option', () => {
    window.innerWidth = 1024;
    expect(open(true).dataset.sheet).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(host);
    window.innerWidth = 375;
    const menu = open(false);
    expect(menu.dataset.sheet).toBeUndefined();
    expect(menu.style.bottom).not.toBe('0px');
  });
});

describe('Segments', () => {
  it('does not choose a disabled option by click or by arrow key', () => {
    const change = vi.fn();
    act(() => root.render(
      <Segments value="off" label="Mode" onChange={change} options={[
        { value: 'full', label: 'Full', disabled: true },
        { value: 'off', label: 'Off' },
      ]} />,
    ));
    const full = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === 'Full')!;
    expect(full.disabled).toBe(true);
    act(() => full.click());
    const off = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(button => button.textContent === 'Off')!;
    act(() => { off.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })); });
    expect(change).not.toHaveBeenCalled();
  });
});
