// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from './I18nContext';
import { LANGUAGE_NAMES } from '../i18n/translations';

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
