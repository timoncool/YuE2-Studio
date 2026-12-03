import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { YueModelSetPicker } from './YueModelSetPicker';

vi.mock('../context/I18nContext', () => ({ useI18n: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../services/studioQueries', () => ({ useStudioConnection: () => ({ offline, failedPolls: 0 }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
let offline: boolean;
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

beforeEach(() => {
  offline = false;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.endsWith('/setup/catalog') ? {
      recommended_profile_id: 'light',
      profiles: [
        { id: 'light', label: 'Light', labels: { en: 'Light' }, components: ['backbone-q4', 'vae'], total_bytes: 2 },
        { id: 'max', label: 'Max', labels: { en: 'Max' }, components: ['backbone-q8', 'vae'], total_bytes: 3 },
      ],
      components: [{ id: 'backbone-q8', partial_bytes: 5 }],
    } : url.endsWith('/setup/status') ? { selected_profile_id: 'light', installed_components: ['backbone-q4', 'vae'], components: [] }
    : {},
  )));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('deletes a downloaded YuE2 set and a half-finished one from Settings', async () => {
  act(() => root.render(<YueModelSetPicker manage onChanged={vi.fn()} />));
  await flush();
  expect(host.textContent).toContain('partly downloaded');
  expect([...host.querySelectorAll('button')].some(button => button.textContent === 'partialResume')).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete the Light set"]')!.click());
  expect(document.body.textContent).toContain('including ones it shares with other sets');
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/setup/remove'))).toBe(false);
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Delete')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete the partial download"]')!.click());
  const removed = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/setup/remove')).map(([, init]) => JSON.parse(String(init?.body)));
  expect(removed).toEqual([{ ids: ['backbone-q4', 'vae'] }, { ids: ['backbone-q8'] }]);
});

it('only chooses in the create form', async () => {
  act(() => root.render(<YueModelSetPicker onChanged={vi.fn()} />));
  await flush();
  expect(host.querySelector('button[aria-label^="Delete"]')).toBeNull();
});

it('continues the partially downloaded set from its row in Settings', async () => {
  await act(async () => root.render(<YueModelSetPicker manage onChanged={vi.fn()} />));
  const resume = [...host.querySelectorAll('button')].find(button => button.textContent === 'partialResume')!;
  await act(async () => resume.click());
  const downloads = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/setup/download'));
  expect(downloads).toHaveLength(1);
  expect(JSON.parse(String(downloads[0][1]?.body))).toEqual({ profile_id: 'max' });
});

it('resumes progress only for the set named by the running setup job', async () => {
  const fetchSetup = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/setup/status')
    ? Promise.resolve(Response.json({
      selected_profile_id: 'max', installed_components: ['vae'],
      active: { profile_id: 'light', status: 'downloading', downloaded_bytes: 1, total_bytes: 2 },
    }))
    : fetchSetup(input, init));
  await act(async () => root.render(<YueModelSetPicker onChanged={vi.fn()} />));
  expect(host.querySelector<HTMLInputElement>('input[value="max"]')?.checked).toBe(true);
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  expect(host.querySelector('button')?.textContent).toContain('Download YuE2');

  await act(async () => host.querySelector<HTMLInputElement>('input[value="light"]')!.click());
  expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('50');
  expect(host.querySelector('button')?.textContent).toBe('Cancel');
});

it('keeps a network failure out of the card and reloads on reconnect', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const render = () => root.render(<YueModelSetPicker manage onChanged={vi.fn()} />);
  await act(async () => render());
  expect(host.textContent).toBe('');

  offline = true;
  await act(async () => render());
  offline = false;
  await act(async () => render());
  expect(host.textContent).toContain('Light');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('keeps a removal refusal visible across a reconnect', async () => {
  const fetchSetup = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/setup/remove')
    ? Promise.resolve(Response.json({ error: 'Model is in use' }, { status: 409 }))
    : fetchSetup(input, init));
  const render = () => root.render(<YueModelSetPicker manage onChanged={vi.fn()} />);
  await act(async () => render());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete the Light set"]')!.click());
  await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Delete')!.click());

  offline = true;
  await act(async () => render());
  expect(host.querySelector('button[aria-label="Delete the Light set"]')?.closest('fieldset[disabled]')).not.toBeNull();
  offline = false;
  await act(async () => render());
  const note = host.querySelector('[role="alert"]')!;
  expect(note.textContent).toContain('Could not remove the models');
  expect(note.textContent).not.toContain('Diagnostics');
  await act(async () => [...note.querySelectorAll('button')].find(button => button.textContent === 'Details')!.click());
  expect(note.textContent).toContain('Model is in use');
});
