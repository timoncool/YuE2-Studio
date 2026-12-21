import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Language } from '../i18n/translations';
import { AudioYueCodes, audioYueCodesError } from './AudioYueCodes';

const full = Array(7500).fill('0').join(',');

it('checks the CSV syntax and vocabulary in both modes without requiring codes', () => {
  for (const mode of ['prefix', 'complete'] as const) {
    for (const raw of ['', '  \n', ' 0,\n 32767 ', '\u0085', '\u00850,1\u0085']) {
      expect(audioYueCodesError(raw, mode, 25, 'en')).toBe('');
    }
    for (const raw of [',0', '1,', '0,,1', '1, ,2', '1 2', '-1', '+1', '32768', '1.5', '1e2', '0xA',
      '\uFEFF', '\uFEFF0,1', '0,\uFEFF1', '0\uFEFF']) {
      expect(audioYueCodesError(raw, mode, 25, 'en')).toBe('Enter comma-separated integers from 0 to 32767 without gaps.');
    }
    expect(audioYueCodesError(full, mode, 8000, 'en')).toBe('');
    expect(audioYueCodesError(full + ',0', mode, 8000, 'en')).toContain('7500');
  }
  expect(audioYueCodesError('0,1', 'prefix', 2, 'en')).toBe('');
  expect(audioYueCodesError('0,1,2', 'prefix', 2, 'en')).toBe('Maximum codes: 2.');
  expect(audioYueCodesError(full, 'complete', 2, 'en')).toBe('');
});

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let value: string;
let mode: 'prefix' | 'complete';

function render(language: Language = 'en') {
  root.render(<AudioYueCodes language={language} label="Audio codes" value={value} mode={mode} frameLimit={1}
    onChange={raw => { value = raw; render(language); }}
    onMode={next => { mode = next; render(language); }} />);
}

const field = () => host.querySelector('textarea')!;
const enter = (raw: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), raw);
  field().dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  value = '';
  mode = 'prefix';
  await act(async () => render());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('preserves raw input through both selectors and clears validation without changing mode', async () => {
  const raw = ' 0,\n 32767 ';
  await enter(raw);
  expect(mode).toBe('prefix');
  expect(field().getAttribute('aria-label')).toBe('Audio codes');
  const info = document.getElementById(field().getAttribute('aria-describedby')!)!;
  expect(info.querySelector('[role="alert"]')?.textContent).toBe('Maximum codes: 1.');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('[role="radio"]')[1].click());
  expect(mode).toBe('complete');
  expect(field().value).toBe(raw);
  expect(info.textContent).toContain('Codes: 2 · 0.08 s');
  expect(info.textContent).toContain('Score and sampling settings are ignored');
  const select = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(select.getAttribute('aria-label')).toBe('Audio codes');
  await act(async () => select.click());
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  await act(async () => options.find(option => option.textContent === 'Continue fragment')!.click());
  expect(mode).toBe('prefix');
  expect(field().value).toBe(raw);
  expect(field().getAttribute('aria-invalid')).toBe('true');
  await enter('');
  expect(info.querySelector('[role="alert"]')).toBeNull();
  expect(info.textContent).not.toContain('Codes:');
  expect(mode).toBe('prefix');
});

it('keeps a pasted BOM visible to validation without rewriting the input or showing a duration', async () => {
  await enter('\uFEFF1');
  expect(value).toBe('\uFEFF1');
  expect(field().value).toBe(value);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('comma-separated integers');
  expect(host.textContent).not.toContain('Codes:');
});

it('shows exact durations only for valid codes and localizes the controls and errors', async () => {
  await enter('0');
  expect(host.textContent).toContain('Codes: 1 · 0.04 s');
  mode = 'complete';
  await act(async () => render('ru'));
  expect(host.textContent).toContain('Продолжить фрагмент');
  expect(host.textContent).toContain('Озвучить целиком');
  expect(host.textContent).toContain('Кодов: 1 · 0,04 с');
  await enter(full);
  expect(host.textContent).toContain('Кодов: 7500 · 300 с');
  await enter('1,');
  expect(host.textContent).not.toContain('Кодов:');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('через запятую');
  await enter('  ');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(mode).toBe('complete');
});
