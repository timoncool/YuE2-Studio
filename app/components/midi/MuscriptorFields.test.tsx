import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../context/I18nContext';
import { muscriptorInstruments, muscriptorStrings } from '../../i18n/muscriptor';
import { MuscriptorFields, muscriptorOptions, type MuscriptorDraft } from './MuscriptorFields';

it('omits defaults and preserves explicit zero, false and signed values', () => {
  expect(muscriptorOptions({})).toBeUndefined();
  expect(muscriptorOptions({
    instruments: [], max_tokens: '2000', batch_size: '1', num_beams: '', temperature: '1.0',
    guidance_scale: ' ', seed: '0', prelude_forcing: true, do_sample: false,
  })).toBeUndefined();
  expect(muscriptorOptions({
    instruments: ['drums', 'voice', 'drums'], temperature: '0', guidance_scale: '0', seed: '-42',
    prelude_forcing: false, do_sample: true, max_tokens: '2000',
  })).toStrictEqual({
    instruments: ['voice', 'drums'], temperature: 0, guidance_scale: 0, seed: -42,
    prelude_forcing: false, do_sample: true,
  });
  expect(muscriptorOptions({ guidance_scale: '-1.25', temperature: '.5' }))
    .toStrictEqual({ guidance_scale: -1.25, temperature: 0.5 });
});

it('matches the decoder float range, server counters and signed seed', () => {
  for (const key of ['max_tokens', 'batch_size', 'num_beams']) {
    expect(muscriptorOptions({ [key]: '2147483648', prelude_forcing: false })).toBeNull();
  }
  for (const key of ['temperature', 'guidance_scale']) {
    expect(muscriptorOptions({ [key]: '1e40' })).toBeNull();
    expect(muscriptorOptions({ [key]: '1e-60' })).toBeNull();
    expect(muscriptorOptions({ [key]: '-1e-400' })).toBeNull();
    expect(muscriptorOptions({ [key]: '1e-400' })).toBeNull();
    expect(muscriptorOptions({ [key]: '0.00e-400' })).toEqual({ [key]: 0 });
  }
  for (const seed of [-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) {
    expect(muscriptorOptions({ seed: String(seed) })).toEqual({ seed });
  }
});

it('rejects malformed numbers, unsafe integers and incompatible settings', () => {
  for (const key of ['max_tokens', 'batch_size', 'num_beams', 'seed']) {
    for (const raw of ['1.5', '9007199254740992', '1.00000000000000001', 'NaN']) {
      expect(muscriptorOptions({ [key]: raw })).toBeNull();
    }
  }
  for (const key of ['max_tokens', 'batch_size', 'num_beams']) {
    for (const raw of ['0', '-1']) expect(muscriptorOptions({ [key]: raw })).toBeNull();
  }
  for (const key of ['temperature', 'guidance_scale']) {
    for (const raw of ['Infinity', '1e999', 'NaN', '0x10', '1.2.3', '-', '3x']) {
      expect(muscriptorOptions({ [key]: raw })).toBeNull();
    }
  }
  expect(muscriptorOptions({ temperature: '-0.1' })).toBeNull();
  expect(muscriptorOptions({ batch_size: '2' })).toBeNull();
  expect(muscriptorOptions({ num_beams: '2', batch_size: '2', prelude_forcing: false })).toBeNull();
  expect(muscriptorOptions({ num_beams: '2', do_sample: true })).toBeNull();
  expect(muscriptorOptions({ num_beams: '2', guidance_scale: '0' })).toBeNull();
});

let dispose: () => void;
afterEach(() => {
  dispose?.();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
});

function mount(language: 'ru' | 'en') {
  localStorage.setItem('language', language);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  const changed = vi.fn();
  function Parent({ disabled }: { disabled: boolean }) {
    const [value, setValue] = useState<MuscriptorDraft>({});
    return <MuscriptorFields value={value} disabled={disabled} onChange={next => {
      changed(next);
      setValue(next);
    }} />;
  }
  const render = (disabled: boolean) => act(() => {
    root.render(<I18nProvider><Parent disabled={disabled} /></I18nProvider>);
  });
  render(false);
  const field = (name: string) => [...host.querySelectorAll('label')]
    .find(label => label.textContent?.trim() === name)!.querySelector('input')!;
  const enter = (name: string, text: string) => act(() => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const click = (element: HTMLElement) => act(() => element.click());
  const [advanced, instruments] = host.querySelectorAll('summary');
  expect(advanced.textContent).toBe(muscriptorStrings[language].advanced);
  expect(advanced.closest('details')!.open).toBe(false);
  click(advanced);
  return { host, render, advanced, instruments, field, enter, click, changed };
}

it('selects every Russian instrument in canonical order, locks controls and resets the filter', () => {
  const { host, render, instruments, field, click, changed } = mount('ru');
  const strings = muscriptorStrings.ru;
  click(instruments);
  for (const group of [...muscriptorInstruments].reverse()) {
    const input = field(strings.names[group]);
    click(input);
    expect(input.checked).toBe(true);
  }
  expect(changed).toHaveBeenLastCalledWith({ instruments: muscriptorInstruments });
  const reset = host.querySelector('button')!;
  expect(reset.textContent).toBe(strings.all);
  render(true);
  for (const control of host.querySelectorAll('input, button')) expect(control.matches(':disabled')).toBe(true);
  click(reset);
  click(field(strings.names.voice));
  click(instruments);
  expect(instruments.closest('details')!.open).toBe(true);
  expect(changed).toHaveBeenCalledTimes(muscriptorInstruments.length);
  render(false);
  click(reset);
  expect(changed).toHaveBeenLastCalledWith({ instruments: [] });
  expect(host.querySelector('details details input:checked')).toBeNull();
});

it('keeps errors visible when collapsed and resolves conflicts without discarding input', () => {
  const { host, advanced, field, enter, click, changed } = mount('en');
  const strings = muscriptorStrings.en;
  const options = () => muscriptorOptions(changed.mock.lastCall![0]);
  enter(strings.seed, '-');
  expect(field(strings.seed).getAttribute('aria-invalid')).toBe('true');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain(strings.seed);
  enter(strings.seed, '-12');
  enter(strings.batchSize, '3');
  enter(strings.beams, '2');
  enter(strings.guidance, '0');
  click(field(strings.sampling));
  click(advanced);
  expect(advanced.closest('details')!.open).toBe(false);
  expect([...host.querySelectorAll('[role="alert"]')].map(alert => alert.textContent))
    .toEqual([strings.batchHint, strings.beamHint]);
  expect(host.querySelector('details [role="alert"]')).toBeNull();
  click(advanced);
  click(field(strings.prelude));
  expect(host.textContent).not.toContain(strings.batchHint);
  enter(strings.batchSize, '');
  click(field(strings.sampling));
  expect(field(strings.guidance).value).toBe('0');
  expect(options()).toBeNull();
  enter(strings.guidance, '1');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(options()).toStrictEqual({ seed: -12, num_beams: 2, prelude_forcing: false });
  enter(strings.beams, '');
  enter(strings.batchSize, '3');
  expect(options()).toStrictEqual({ seed: -12, batch_size: 3, prelude_forcing: false });
});
