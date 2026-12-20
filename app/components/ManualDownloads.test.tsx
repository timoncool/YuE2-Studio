import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Language } from '../i18n/translations';
import { ManualRuntimeArchive, type RuntimeArchive } from './ManualDownloads';

let language: Language;
vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({
    language,
    t: (key: string) => {
      if (key === 'manualRuntimeHint') return 'Unpack the archive and click {retry}';
      if (key === 'manualSize') return '{bytes} bytes';
      return key;
    },
  }),
}));

const model = {
  kind: 'model',
  url: 'https://example.org/release/model.bin?version=2',
  path: 'D:\\Данные студии\\модель темпа.bin',
  bytes: 123456,
  sha256: 'aB12'.repeat(16),
} as const;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  language = 'en';
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function render(archive?: RuntimeArchive | null, kit = false) {
  await act(async () => root.render(<ManualRuntimeArchive archive={archive} retryLabel="Retry install" kit={kit} />));
}

test('keeps the runtime ZIP instructions and retry label', async () => {
  const archive = { url: 'https://example.org/runtime.zip', path: 'C:\\Studio\\runtime.zip' };
  await render(archive);
  expect(host.querySelector('p')?.textContent).toBe('Unpack the archive and click Retry install');
  expect(host.querySelector('a')?.href).toBe(archive.url);
  expect(host.querySelector('code')?.textContent).toBe(archive.path);
  expect(host.querySelectorAll('button')).toHaveLength(2);
});

test.each([
  { path: model.path, kit: true },
  { path: '\\\\server\\share\\мои модели\\темп.bin', kit: false },
  { path: '\\\\?\\D:\\мои модели\\темп.bin', kit: true },
  { path: '\\\\?\\UNC\\server\\share\\темп.bin', kit: true },
  { path: '/данные студии/модель темпа.bin', kit: false },
])('shows the model file and verification details for $path', async ({ path, kit }) => {
  await render({ ...model, path }, kit);
  expect(host.querySelector('a')?.getAttribute('href')).toBe(model.url);
  expect(host.textContent).toContain(path);
  expect(host.textContent).toContain(model.bytes.toLocaleString() + ' bytes');
  expect(host.textContent).toContain('SHA-256');
  expect(host.textContent).toContain(model.sha256);
  expect(host.querySelectorAll('button')).toHaveLength(4);
});

const languages: Record<Language, string> = {
  en: 'model file', zh: '模型文件', ja: 'モデルファイル', ko: '모델 파일', ru: 'файл модели',
  pt: 'ficheiro do modelo', hu: 'modellfájlt', de: 'Modelldatei', sl: 'datoteko modela',
};

test.each([
  { locale: 'en', labels: ['Copy URL', 'Copy file path', 'Copy size in bytes', 'Copy SHA-256'] },
  { locale: 'ru', labels: ['Копировать ссылку', 'Копировать путь к файлу', 'Копировать размер в байтах', 'Копировать SHA-256'] },
])('copies exact model values with distinct $locale button names', async ({ locale, labels }) => {
  language = locale as Language;
  const url = `https://example.org/${'release/'.repeat(16)}model%20file.bin?rev=2&download=true`;
  const writeText = vi.fn(async (_value: string) => undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  for (const kit of [false, true]) {
    writeText.mockClear();
    await render({ ...model, url }, kit);
    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(labels);
    for (const button of buttons) {
      await act(async () => button.click());
      expect(button.textContent).toBe('agentCopied');
    }
    expect(writeText.mock.calls).toEqual([[url], [model.path], ['123456'], [model.sha256]]);
  }
});

test.each(Object.entries(languages))('localizes model instructions in %s', async (locale, phrase) => {
  language = locale as Language;
  await render(model);
  expect(host.querySelector('p')?.textContent).toContain(phrase);
  expect(host.querySelector('p')?.textContent).toContain('Retry install');
  expect(host.textContent).not.toMatch(/archive|manualFolder|\{[^}]+\}/);
  const labels = Array.from(host.querySelectorAll('button'), button => button.getAttribute('aria-label'));
  expect(labels.every(label => label?.trim())).toBe(true);
  expect(new Set(labels).size).toBe(4);
});

test.each([
  undefined, null, { url: 'https://[', path: 'C:\\runtime.zip' },
  ...[
    { kind: 'unknown' }, { kind: null }, { url: undefined }, { url: 'https://[' },
    { url: 'javascript:alert(1)' }, { url: 'http://example.org/file' },
    { url: 'https://user@example.org/file' }, { url: 'https://:pwd@example.org/file' },
    { path: null }, { path: 'file.bin' }, { path: 'C:relative.bin' }, { path: 'D:\\folder\\' },
    { path: '/folder/' }, { path: '/folder/../file.bin' },
    { path: '\\\\server\\share' }, { path: '\\\\server\\share\\' },
    { path: '\\\\?\\D:\\' }, { path: '\\\\?\\D:relative\\models\\file.bin' },
    { path: '\\\\?\\UNC\\server\\share' }, { path: '\\\\server\\..\\file.bin' },
    { bytes: undefined }, { bytes: 0 }, { bytes: -1 }, { bytes: 1.5 }, { bytes: '42' },
    { sha256: undefined }, { sha256: 'abc' }, { sha256: 'x'.repeat(64) },
  ].map(fields => ({ ...model, ...fields })),
])('hides missing or malformed manual download #%#', async archive => {
  await render(archive as RuntimeArchive | null | undefined);
  expect(host.childElementCount).toBe(0);
});
