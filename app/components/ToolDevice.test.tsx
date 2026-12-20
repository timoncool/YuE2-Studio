import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { serviceErrorStrings } from '../i18n/ruFixServiceErrors';
import { ToolDevice } from './ToolDevice';
import { toolDevicesFixture } from './toolDevicesFixture';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, language: 'en' }),
}));

let host: HTMLDivElement;
let root: Root;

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

it.each([false, true])('ignores CPU clicks until loaded and enabled (tracked: %s)', async tracked => {
  let finishLoad!: (response: Response) => void;
  let finishSave!: (response: Response) => void;
  const load = new Promise<Response>(resolve => { finishLoad = resolve; });
  const save = new Promise<Response>(resolve => { finishSave = resolve; });
  const fetchDevice = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/v1/tools/devices' && !init?.method) return load;
    if (url === '/v1/tools/devices/midi' && init?.method === 'PUT') return save;
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchDevice);
  const onChange = vi.fn();
  const onSavePhase = vi.fn();
  const render = (disabled: boolean) => root.render(
    <ToolDevice tool="midi" disabled={disabled} onChange={onChange} onSavePhase={tracked ? onSavePhase : undefined} />
  );

  await act(async () => render(false));
  const fieldset = host.querySelector('fieldset')!;
  const cpu = [...fieldset.querySelectorAll('button')].find(button => button.textContent === 'separationRuntimeCpu')!;
  expect(fieldset.disabled).toBe(true);
  await act(async () => { cpu.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(fetchDevice).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
  expect(onSavePhase).not.toHaveBeenCalled();

  await act(async () => finishLoad(Response.json(toolDevicesFixture)));
  expect(fieldset.disabled).toBe(false);
  await act(async () => render(true));
  expect(fieldset.disabled).toBe(true);
  await act(async () => { cpu.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(fetchDevice).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
  expect(onSavePhase).not.toHaveBeenCalled();

  await act(async () => render(false));
  await act(async () => {
    cpu.click();
    cpu.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  expect(fieldset.disabled).toBe(true);
  await act(async () => { cpu.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
  expect(fetchDevice).toHaveBeenCalledTimes(2);
  expect(onChange).not.toHaveBeenCalled();
  expect(onSavePhase.mock.calls).toEqual(tracked ? [['start']] : []);
  expect(fetchDevice).toHaveBeenLastCalledWith('/v1/tools/devices/midi', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ device: 'cpu' }),
  }));
  await act(async () => render(true));
  await act(async () => finishSave(Response.json({
    tools: { midi: { ...toolDevicesFixture.tools.midi, device: 'cpu' } },
  })));
  expect(fetchDevice).toHaveBeenCalledTimes(2);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onSavePhase.mock.calls).toEqual(tracked ? [['start'], ['success']] : []);
  await act(async () => render(false));
  expect(fieldset.disabled).toBe(false);
});

it('re-enables the previous device choice and shows HTTP 500 after a failed save without onSavePhase', async () => {
  const fetchDevice = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/v1/tools/devices') {
      return Response.json({ tools: { recognise: { device: 'auto', build: 'cpu', error: null, auto: null, card: null } } });
    }
    if (url === '/v1/tools/devices/recognise' && init?.method === 'PUT') {
      return Response.json({ error: 'disk is read-only' }, { status: 500 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchDevice);

  await act(async () => root.render(<ToolDevice tool="recognise" />));
  const fieldset = host.querySelector('fieldset')!;
  const buttons = [...fieldset.querySelectorAll('button')];
  const auto = buttons.find(button => button.textContent === 'separationRuntimeAuto')!;
  const cpu = buttons.find(button => button.textContent === 'separationRuntimeCpu')!;
  expect(fieldset.disabled).toBe(false);

  await act(async () => cpu.click());

  const error = host.querySelector('[role="alert"]')?.textContent;
  expect(error).toContain(serviceErrorStrings.en.toolDeviceSaveFailed);
  expect(error).toContain('The service replied with status 500.');
  expect(fieldset.disabled).toBe(false);
  expect(auto.classList.contains('border-pink-400')).toBe(true);
  expect(cpu.classList.contains('border-pink-400')).toBe(false);
  expect(fetchDevice.mock.calls.map(([url]) => url)).toEqual([
    '/v1/tools/devices',
    '/v1/tools/devices/recognise',
    '/v1/tools/devices',
  ]);
});

it('says why the card is not offered, in the title of its choice and in a line under the row', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    tools: { recognise: { device: 'auto', build: 'cpu', error: null, auto: 'cpu', card: null, card_error: 'No NVIDIA card was found.' } },
  })));

  await act(async () => root.render(<ToolDevice tool="recognise" />));

  const card = [...host.querySelectorAll('button')].find(button => button.textContent === 'separationRuntimeGpu')!;
  expect(card.disabled).toBe(true);
  expect(card.title).toBe('No NVIDIA card was found.');
  const hint = host.querySelector(`#${CSS.escape(card.getAttribute('aria-describedby')!)}`);
  expect(hint?.textContent).toBe('No NVIDIA card was found.');
});
