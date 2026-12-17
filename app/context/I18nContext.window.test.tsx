// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, useI18n } from './I18nContext';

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

it('updates the open visualizer when another window changes the saved language', () => {
  localStorage.setItem('language', 'en');
  act(() => root.render(<I18nProvider documentTitleKey="vizTitle">{null}</I18nProvider>));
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
});

function ShowLanguage() {
  const { language } = useI18n();
  return <output>{language}</output>;
}

it.each(['sl', 'sl-SI'])('follows a Slovenian system language (%s) when none is stored', systemLanguage => {
  localStorage.removeItem('language');
  vi.stubGlobal('navigator', { ...navigator, language: systemLanguage });
  act(() => root.render(<I18nProvider><ShowLanguage /></I18nProvider>));
  expect(host.querySelector('output')?.textContent).toBe('sl');
  expect(document.documentElement.lang).toBe('sl');
});
