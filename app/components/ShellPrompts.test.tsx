import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ShellPrompts } from './ShellPrompts';
import { openExternal } from '../services/externalLinks';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('../services/externalLinks', () => ({ openExternal: vi.fn() }));
vi.mock('./kit/ErrorNote', () => ({
  failureOf: (_kind: string, e: Error) => e.message,
  FailureNote: ({ failure }: { failure: string }) => <p>{failure}</p>,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label)!;

async function mount(portable: boolean, install: () => Promise<void>) {
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === 'pending_update') return { portable, version: '6.0.0', page: 'https://example.invalid/update' };
    if (cmd === 'install_update') return install();
    throw new Error(cmd);
  });
  vi.stubGlobal('__TAURI__', { core: { invoke }, event: { listen: async () => () => {} } });
  root = createRoot(host);
  await act(async () => root.render(<ShellPrompts />));
  return invoke;
}

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('allows a manual retry after a failed update, but not while the first request is pending', async () => {
  let fail!: (reason: Error) => void;
  const install = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
  await mount(false, install);
  act(() => button('shellUpdateInstall').click());
  expect(button('shellUpdateInstalling').disabled).toBe(true);
  act(() => button('shellUpdateInstalling').click());
  expect(install).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error('network interrupted')));
  expect(host.textContent).toContain('network interrupted');
  expect(button('shellUpdateInstall').disabled).toBe(false);
  act(() => button('shellUpdateInstall').click());
  expect(install).toHaveBeenCalledTimes(2);
  await act(async () => fail(new Error('signature rejected')));
  expect(host.textContent).toContain('signature rejected');
  expect(install).toHaveBeenCalledTimes(2);
});

it('opens the portable release page without starting an in-place installer', async () => {
  const invoke = await mount(true, async () => {});
  act(() => button('shellUpdateOpen').click());
  expect(openExternal).toHaveBeenCalledWith('https://example.invalid/update');
  expect(invoke).not.toHaveBeenCalledWith('install_update');
  expect(host.querySelector('[role=dialog]')).toBeNull();
});
