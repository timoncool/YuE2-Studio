// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from './I18nContext';
import { LANGUAGE_NAMES, translations, type TranslationKey } from '../i18n/translations';

let host: HTMLDivElement;
let root: Root;
let previousTitle: string;
let previousLang: string | null;
let previousStoredLanguage: string | null;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  previousTitle = document.title;
  previousLang = document.documentElement.getAttribute('lang');
  previousStoredLanguage = localStorage.getItem('language');
  localStorage.setItem('language', 'ru');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.title = previousTitle;
  if (previousLang === null) document.documentElement.removeAttribute('lang');
  else document.documentElement.lang = previousLang;
  if (previousStoredLanguage === null) localStorage.removeItem('language');
  else localStorage.setItem('language', previousStoredLanguage);
  vi.unstubAllGlobals();
});

function SwitchToEnglish() {
  const { setLanguage } = useI18n();
  return <button type="button" onClick={() => setLanguage('en')}>English</button>;
}

it.each([
  {
    window: 'studio',
    documentTitleKey: undefined,
    russianTitle: 'Ultimate Music Studio — локальная генерация песен ИИ с редактируемыми партитурами',
    englishTitle: 'Ultimate Music Studio - Local AI Songs with Editable Scores',
  },
  {
    window: 'visualizer',
    documentTitleKey: 'vizTitle',
    russianTitle: 'Визуализатор',
    englishTitle: 'Visualizer',
  },
] as const)('localizes the $window document on mount and language change', ({
  documentTitleKey, russianTitle, englishTitle,
}) => {
  act(() => root.render(
    <I18nProvider documentTitleKey={documentTitleKey}>
      <SwitchToEnglish />
    </I18nProvider>,
  ));
  expect(document.title).toBe(russianTitle);
  expect(document.documentElement.lang).toBe('ru');

  act(() => host.querySelector('button')!.click());
  expect(document.title).toBe(englishTitle);
  expect(document.documentElement.lang).toBe('en');
});

it('updates the title when the title key changes without a language change', () => {
  act(() => root.render(<I18nProvider>{null}</I18nProvider>));
  act(() => root.render(<I18nProvider documentTitleKey="vizTitle">{null}</I18nProvider>));
  expect(document.title).toBe('Визуализатор');
  expect(document.documentElement.lang).toBe('ru');
});

function SlovenianSelection() {
  const { setLanguage, songCount, t } = useI18n();
  return (
    <>
      <button type="button" onClick={() => setLanguage('sl')}>{LANGUAGE_NAMES.sl}</button>
      <span>{t('vizTitle')}</span>
      <output>{[1, 2, 3, 5, 101].map(songCount).join(', ')}</output>
    </>
  );
}

it('saves Slovenian selected in the studio and renders Slovenian song counts', () => {
  act(() => root.render(<I18nProvider><SlovenianSelection /></I18nProvider>));
  const button = host.querySelector('button')!;
  expect(button.textContent).toBe('Slovenščina');
  act(() => button.click());
  expect(localStorage.getItem('language')).toBe('sl');
  expect(document.documentElement.lang).toBe('sl');
  expect(document.title).toBe('Ultimate Music Studio – lokalne pesmi UI z urejljivimi notnimi zapisi');
  expect(host.querySelector('output')!.textContent).toBe('1 pesem, 2 pesmi, 3 pesmi, 5 pesmi, 101 pesem');
});

it.each([
  ['sl', null, 'sl'],
  ['SL-si', 'invalid', 'sl'],
  ['sk', null, 'en'],
  ['sli', null, 'en'],
  ['sl-SI', 'ru', 'ru'],
  ['en-US', 'sl', 'sl'],
] as const)('resolves system locale %s and stored language %s to %s', (locale, stored, expected) => {
  vi.stubGlobal('navigator', { language: locale });
  if (stored === null) localStorage.removeItem('language');
  else localStorage.setItem('language', stored);
  act(() => root.render(<I18nProvider documentTitleKey="vizTitle">{null}</I18nProvider>));
  expect(document.documentElement.lang).toBe(expected);
  if (expected === 'sl') expect(document.title).toBe('Vizualizator');
});

it('updates the open visualizer when another window changes the saved language', () => {
  localStorage.setItem('language', 'en');
  act(() => root.render(<I18nProvider documentTitleKey="vizTitle"><SlovenianSelection /></I18nProvider>));
  expect(document.title).toBe('Visualizer');
  expect(document.documentElement.lang).toBe('en');

  act(() => {
    localStorage.setItem('language', 'ru');
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'language',
      oldValue: 'en',
      newValue: 'ru',
      storageArea: localStorage,
    }));
  });

  expect(document.title).toBe('Визуализатор');
  expect(document.documentElement.lang).toBe('ru');

  act(() => {
    localStorage.setItem('language', 'sl');
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'language',
      oldValue: 'ru',
      newValue: 'sl',
      storageArea: localStorage,
    }));
  });
  expect(document.title).toBe('Vizualizator');
  expect(document.documentElement.lang).toBe('sl');
  expect(host.querySelector('span')!.textContent).toBe('Vizualizator');
});

it('does not fetch community translations by default, even on language change', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  act(() => root.render(<I18nProvider><SwitchToEnglish /></I18nProvider>));
  act(() => host.querySelector('button')!.click());
  expect(fetch).not.toHaveBeenCalled();
});

it('applies only valid plain text and matching marker counts to the opted-in provider', async () => {
  localStorage.setItem('language', 'sl');
  const strings = {
    vizTitle: 'Moj prikaz',
    songCount_one: 'Ena',
    songCount_two: 'Dvojina: {count}',
    songCount_few: '{count} + {count}',
    songCount_other: '{total}',
    scoreBars_one: '   ',
    scoreBars_two: 'x'.repeat(4090) + '{count}',
    scoreBars_few: 12,
    scoreBars_other: '<b>{count}</b>',
    tracksReady_two: 'x'.repeat(4089) + '{count}',
    unknownKey: 'unknown override',
    constructor: 'constructor override',
    ['__proto__']: 'prototype override',
  };
  const fetch = vi.fn().mockResolvedValue(Response.json({ language: 'sl', strings }));
  vi.stubGlobal('fetch', fetch);
  let translate!: ReturnType<typeof useI18n>['t'];
  function Probe() {
    translate = useI18n().t;
    return null;
  }
  await act(async () => root.render(
    <>
      <I18nProvider communityLocales documentTitleKey="vizTitle">
        <SlovenianSelection /><Probe />
      </I18nProvider>
      <I18nProvider documentTitleKey="vizTitle"><SlovenianSelection /></I18nProvider>
    </>,
  ));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/v1/locales/sl', expect.objectContaining({ cache: 'no-store' }));
  expect(document.title).toBe('Vizualizator');
  expect(document.documentElement.lang).toBe('sl');
  expect(Array.from(host.querySelectorAll('span'), node => node.textContent)).toEqual(['Moj prikaz', 'Vizualizator']);
  expect(host.querySelector('output')!.textContent).toBe('1 pesem, Dvojina: 2, 3 pesmi, 5 pesmi, 101 pesem');
  expect(translate('tracksReady_two')).toBe(strings.tracksReady_two);
  for (const key of ['scoreBars_one', 'scoreBars_two', 'scoreBars_few', 'scoreBars_other'] as const) {
    expect(translate(key)).toBe(translations.sl[key]);
  }
  for (const key of ['unknownKey', 'constructor', '__proto__'] as const) {
    expect(translate(key as TranslationKey)).not.toBe(strings[key]);
  }
});

it.each([
  ['old server', () => new Response('Not Found', { status: 404 })],
  ['network failure', () => Promise.reject(new Error('offline'))],
  ['invalid JSON', () => new Response('{')],
  ['wrong language', () => Response.json({ language: 'en', strings: { vizTitle: 'Wrong' } })],
  ['extra field', () => Response.json({ language: 'ru', strings: { vizTitle: 'Wrong' }, extra: true })],
  ['invalid strings', () => Response.json({ language: 'ru', strings: null })],
] as const)('keeps built-in text without retry: %s', async (_, respond) => {
  const fetch = vi.fn(async () => respond());
  vi.stubGlobal('fetch', fetch);
  await act(async () => root.render(<I18nProvider communityLocales><SlovenianSelection /></I18nProvider>));
  expect(host.querySelector('span')!.textContent).toBe('Визуализатор');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('ignores late responses across storage changes, toggles and unmount', async () => {
  const pending: Array<(response: Response) => void> = [];
  const fetch = vi.fn((_url: string, _options: RequestInit) =>
    new Promise<Response>(resolve => pending.push(resolve)));
  vi.stubGlobal('fetch', fetch);
  const render = (enabled: boolean) => act(() => root.render(
    <I18nProvider communityLocales={enabled} documentTitleKey="vizTitle">
      <SlovenianSelection />
    </I18nProvider>,
  ));
  const title = () => host.querySelector('span')!.textContent;
  const respond = async (index: number, language: string, vizTitle: string) => {
    await act(async () => pending[index](Response.json({ language, strings: { vizTitle } })));
  };
  render(true);
  expect(title()).toBe('Визуализатор');
  act(() => host.querySelector('button')!.click());
  expect(title()).toBe('Vizualizator');
  await respond(1, 'sl', 'Slovenski prikaz');
  expect(title()).toBe('Slovenski prikaz');
  act(() => {
    localStorage.setItem('language', 'ru');
    window.dispatchEvent(new StorageEvent('storage', { key: 'language', storageArea: localStorage }));
  });
  expect(title()).toBe('Визуализатор');
  await respond(2, 'ru', 'Новый');
  await respond(0, 'ru', 'Устаревший');
  expect(title()).toBe('Новый');
  expect(document.title).toBe('Визуализатор');
  render(false);
  expect(title()).toBe('Визуализатор');
  render(true);
  expect(title()).toBe('Визуализатор');
  render(false);
  await respond(3, 'ru', 'Отключён');
  expect(title()).toBe('Визуализатор');
  render(true);
  act(() => root.render(null));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/v1/locales/ru', '/v1/locales/sl', '/v1/locales/ru', '/v1/locales/ru', '/v1/locales/ru',
  ]);
  expect(fetch.mock.calls[4][1].signal?.aborted).toBe(true);
  await respond(4, 'ru', 'Закрыт');
});
