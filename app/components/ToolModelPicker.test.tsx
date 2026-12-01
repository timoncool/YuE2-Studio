import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolModelPicker } from './ToolModelPicker';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

let host: HTMLDivElement;
let root: Root;

const models = [
  { id: 'first', name: 'First model' },
  { id: 'second', name: 'Second model' },
  { id: 'third', name: 'Third model' },
];

function renderPicker(props: Partial<React.ComponentProps<typeof ToolModelPicker<string>>> = {}) {
  act(() => root.render(<ToolModelPicker tool="stems" models={models} value="first" showDevice={false} {...props} />));
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] [role="radio"]'));
}

function press(button: HTMLButtonElement, key: string) {
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('ToolModelPicker', () => {
  it('shows the download state and size only when supplied', () => {
    const bytes = 63 * 1024 * 1024;
    const [installed, sized, unsized, unknown, sizeOnly] = renderPicker({ models: [
      { id: 'installed', name: 'Installed', installed: true, bytes },
      { id: 'sized', name: 'Sized', installed: false, bytes },
      { id: 'unsized', name: 'Unsized', installed: false },
      { id: 'unknown', name: 'Unknown' },
      { id: 'sizeOnly', name: 'Size only', bytes },
    ] });
    expect(installed.lastElementChild?.textContent).toBe('Downloaded');
    expect(installed.querySelector('svg')).not.toBeNull();
    expect(sized.lastElementChild?.textContent).toBe('Needs a download · 63 MB');
    expect(unsized.lastElementChild?.textContent).toBe('Needs a download');
    expect(unknown.textContent).toBe('Unknown');
    expect(sizeOnly.lastElementChild?.textContent).toBe('63 MB');
  });

  it.each([['ArrowRight', 'ArrowLeft'], ['ArrowDown', 'ArrowUp']])('wraps selection and focus with %s and %s', (forward, backward) => {
    const onChange = vi.fn();
    const [first, , last] = renderPicker({ value: 'third', onChange });
    last.focus();
    press(last, forward);
    expect(onChange).toHaveBeenLastCalledWith('first');
    expect(document.activeElement).toBe(first);

    renderPicker({ value: 'first', onChange });
    press(first, backward);
    expect(onChange).toHaveBeenLastCalledWith('third');
    expect(document.activeElement).toBe(last);
  });

  it('moves selection and focus to the first or last card with Home or End', () => {
    const onChange = vi.fn();
    const [first, middle, last] = renderPicker({ value: 'second', onChange });
    middle.focus();
    press(middle, 'Home');
    expect(onChange).toHaveBeenLastCalledWith('first');
    expect(document.activeElement).toBe(first);

    renderPicker({ value: 'first', onChange });
    press(first, 'End');
    expect(onChange).toHaveBeenLastCalledWith('third');
    expect(document.activeElement).toBe(last);
  });

  it('puts only the selected card, or the first when none is selected, in the Tab order', () => {
    expect(renderPicker({ value: 'second' }).map(button => button.tabIndex)).toEqual([-1, 0, -1]);
    expect(renderPicker({ value: undefined }).map(button => button.tabIndex)).toEqual([0, -1, -1]);
  });

  it('does not change selection with arrows when there is only one model', () => {
    const onChange = vi.fn();
    const [only] = renderPicker({ models: [models[0]], onChange });
    only.focus();
    press(only, 'ArrowRight');
    press(only, 'ArrowLeft');
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(only);
  });

  it('retains focus and the Tab stop while disabled without accepting clicks or arrows', () => {
    const onChange = vi.fn();
    const [first] = renderPicker({ onChange });
    first.focus();
    const buttons = renderPicker({ disabled: true, onChange });
    for (const button of buttons) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
    }
    expect(first.tabIndex).toBe(0);
    press(first, 'ArrowRight');
    act(() => buttons[1].click());
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
  });
});
