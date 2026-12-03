// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { saveFile } from '../services/saveFile';
import { FilesPanel } from './FilesPanel';
import { ExportDialog, openExport } from './ExportDialog';

vi.mock('../services/externalLinks', () => ({ isDesktop: () => true }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ score: null, own: null })));
  localStorage.clear();
  localStorage.setItem('language', 'en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

async function openTestExport() {
  act(() => root.render(<I18nProvider><FilesPanel /><ExportDialog /></I18nProvider>));
  await act(async () => { openExport({ id: 'song', title: 'Сведение' }); });
  const dialog = document.querySelector<HTMLDivElement>('[role="dialog"]')!;
  expect(dialog.classList.contains('z-80')).toBe(true);
  return dialog;
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const name = 'Сведение.wav';
const place = { id: 'save-1', path: 'D:/Экспорт/Сведение.wav', name };
const song = { url: '/v1/exports/song/file' };
const take = { blob: new Blob(['audio']) };

it.each([song, take])('leaves the files panel and alert empty when the dialog cancels', async (source) => {
  const dialog = await openTestExport();
  const fetch = vi.fn().mockResolvedValue(Response.json({ cancelled: true }));
  vi.stubGlobal('fetch', fetch);
  await act(async () => {
    expect(await saveFile(name, source)).toBe('cancelled');
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe('');
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(dialog.isConnected).toBe(true);
});

it.each([
  ['dialog failure', song, [{ error: 'Save dialog unavailable' }], 'Save dialog unavailable'],
  ['write failure', take, [place, { error: 'Destination is read-only' }], 'Destination is read-only'],
] as const)('announces a %s above the export modal and retains the file entry', async (_, source, replies, detail) => {
  const dialog = await openTestExport();
  const fetch = vi.fn();
  for (const [index, reply] of replies.entries()) {
    fetch.mockResolvedValueOnce(Response.json(reply, { status: index === replies.length - 1 ? 500 : 200 }));
  }
  vi.stubGlobal('fetch', fetch);
  await act(async () => {
    expect(await saveFile(name, source)).toBe('failed');
  });
  const alert = document.querySelector('.z-100 > [role="alert"]');
  expect(alert?.textContent).toContain(`${name}: Could not save the file`);
  expect(alert?.textContent).toContain(detail);
  expect(alert?.parentElement?.parentElement).toBe(document.body);
  expect(alert?.parentElement?.classList.contains('z-100')).toBe(true);
  expect(host.textContent).toContain('Could not save the file');
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Details')?.click());
  expect(host.textContent).toContain(detail);
  expect(dialog.isConnected).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(replies.length);

  await act(async () => alert?.querySelector('button')?.click());
  expect(document.querySelector('.z-100 > [role="alert"]')).toBeNull();
  expect(host.textContent).toContain(detail);
});

it('cancels the ZIP save from the actual export dialog without uploading the archive', async () => {
  const dialog = await openTestExport();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ file_name: 'Сведение.zip', url: '/v1/exports/tracks/file' }))
    .mockResolvedValueOnce(Response.json({ cancelled: true }));
  vi.stubGlobal('fetch', fetch);
  const zip = Array.from(dialog.querySelectorAll('button')).find(button => button.textContent?.includes('ZIP'))!;
  await act(async () => zip.click());
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/exports/tracks', '/v1/files/save']);
  expect(fetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ name: 'Сведение.zip' }));
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toBe('');
  expect(dialog.isConnected).toBe(true);
});

describe('files panel focus', () => {
  const minimizeSelector = 'button[title="Back to the sidebar"]';
  let slot: HTMLDivElement;
  let outside: HTMLButtonElement;
  let minimize: HTMLButtonElement;

  beforeEach(async () => {
    act(() => root.render(
      <I18nProvider>
        <button type="button">Outside the files panel</button>
        <div id="dock-slot" />
        <FilesPanel />
      </I18nProvider>,
    ));
    slot = host.querySelector<HTMLDivElement>('#dock-slot')!;
    outside = host.querySelector<HTMLButtonElement>('button')!;
    outside.focus();

    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(place))
      .mockResolvedValueOnce(Response.json({ path: place.path, written: 5 })));
    await act(async () => {
      expect(await saveFile(name, song)).toBe('saved');
    });
    minimize = host.querySelector<HTMLButtonElement>(minimizeSelector)!;
    expect(minimize).not.toBeNull();
  });

  it('does not move focus when the first save opens the panel or when it is docked', () => {
    expect(document.activeElement).toBe(outside);
    act(() => minimize.click());
    expect(slot.querySelector('button')).not.toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it('moves focus into the panel when opened from the dock and returns it on Escape or click', () => {
    act(() => minimize.click());
    const opener = slot.querySelector('button')!;
    opener.focus();
    act(() => opener.click());
    expect(slot.querySelector('button')).toBeNull();
    const firstMinimize = host.querySelector<HTMLButtonElement>(minimizeSelector)!;
    expect(document.activeElement).toBe(firstMinimize);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => { firstMinimize.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    const restoredOpener = slot.querySelector('button')!;
    expect(restoredOpener).not.toBeNull();
    expect(document.activeElement).toBe(restoredOpener);

    act(() => restoredOpener.click());
    expect(slot.querySelector('button')).toBeNull();
    const secondMinimize = host.querySelector<HTMLButtonElement>(minimizeSelector)!;
    expect(document.activeElement).toBe(secondMinimize);
    act(() => secondMinimize.click());
    expect(slot.querySelector('button')).not.toBeNull();
    expect(document.activeElement).toBe(slot.querySelector('button'));
  });

  it('restores focus when the dock button mounts after the panel is minimized', () => {
    act(() => minimize.click());
    const opener = slot.querySelector('button')!;
    act(() => opener.click());
    const floatingMinimize = host.querySelector<HTMLButtonElement>(minimizeSelector)!;
    expect(document.activeElement).toBe(floatingMinimize);

    slot.removeAttribute('id');
    act(() => floatingMinimize.click());
    expect(floatingMinimize.isConnected).toBe(false);
    expect(slot.querySelector('button')).toBeNull();

    slot.id = 'dock-slot';
    act(() => { window.dispatchEvent(new Event('resize')); });
    const restoredOpener = slot.querySelector('button');
    expect(restoredOpener).not.toBeNull();
    expect(document.activeElement).toBe(restoredOpener);
  });

  it('leaves Escape alone outside the panel and inside a child dialog', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const child = document.createElement('button');
    dialog.append(child);
    minimize.parentElement!.append(dialog);

    for (const button of [outside, child]) {
      button.focus();
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => { button.dispatchEvent(escape); });
      expect(escape.defaultPrevented).toBe(false);
      expect(slot.querySelector('button')).toBeNull();
      expect(minimize.isConnected).toBe(true);
      expect(document.activeElement).toBe(button);
    }
  });
});
