import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../i18n/en';
import { ru } from '../i18n/ru';
import type { HubItem } from '../services/studioHub';
import { NewsPage } from './NewsPage';

const windowState = vi.hoisted(() => ({ language: 'en' as 'en' | 'ru', date: '2026-11-25' }));
const strings = { en, ru };
const content = {
  title: 'Hub news item',
  body: 'News from the hub.',
  buttons: [{ label: 'Open settings', action: 'open', target: 'settings', style: 'primary' }],
} satisfies HubItem['content'][string];

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({
    language: windowState.language,
    t: (key: keyof typeof en) => strings[windowState.language][key],
  }),
}));
vi.mock('../data/news.json', () => ({ default: [] }));
vi.mock('../services/studioQueries', () => ({
  useHubState: () => ({ data: { items: [{
    id: 'test-news',
    kind: 'news',
    date: windowState.date,
    content: { en: content, ru: content },
  }] } }),
  hubStateChanged: vi.fn(),
}));
vi.mock('../services/studioHub', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/studioHub')>(),
  reportNotice: vi.fn().mockResolvedValue({ ok: true }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  localStorage.clear();
  windowState.language = 'en';
  windowState.date = '2026-11-25';
});

async function show(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(node));
}

describe('NewsPage', () => {
  it.each(['ru', 'en'] as const)('formats the date in %s and names the keyboard-visible dismiss button', async (language) => {
    windowState.language = language;
    await show(<NewsPage />);

    const expectedDate = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' })
      .format(new Date(Date.UTC(2026, 10, 25)));
    expect(host.querySelector('h3 + p')?.textContent).toBe(expectedDate);

    const dismiss = host.querySelector('button[aria-label]');
    expect(dismiss?.getAttribute('aria-label')).toBe(strings[language].dismiss);
    expect([...dismiss!.classList]).toEqual(expect.arrayContaining([
      'group-hover:opacity-100', 'focus-visible:opacity-100', 'focus-visible:outline-2',
    ]));
  });

  it.each(['', '2026-02-30', '2026-13-25', '2026-11-25T23:00:00Z'])('preserves the date value %j as provided', async (date) => {
    windowState.date = date;
    await show(<NewsPage />);
    expect(host.querySelector('h3 + p')?.textContent).toBe(date);
  });

  it('opens the hub target once and allows dismissing and restoring the card', async () => {
    const onOpen = vi.fn();
    await show(<NewsPage onOpen={onOpen} />);

    const open = [...host.querySelectorAll('button')].find(button => button.textContent === content.buttons[0].label)!;
    await act(async () => open.click());
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('settings');

    const dismiss = host.querySelector<HTMLButtonElement>(`button[aria-label="${en.dismiss}"]`)!;
    await act(async () => dismiss.click());
    expect(host.querySelector('button[aria-label]')).toBeNull();
    expect(host.textContent).toContain(en.noNewUpdates);
    expect(host.querySelector('h2')?.textContent).toBe(en.dismissed);
    expect(host.querySelector('h3')?.textContent).toBe(content.title);

    const restore = [...host.querySelectorAll('button')].find(button => button.textContent === en.restore)!;
    await act(async () => restore.click());
    expect(host.querySelector(`button[aria-label="${en.dismiss}"]`)).not.toBeNull();
    expect(host.querySelector('h2')).toBeNull();
    expect(host.querySelector('h3')?.textContent).toBe(content.title);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
