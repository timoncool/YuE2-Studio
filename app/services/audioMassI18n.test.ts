import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext, Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

function editorSource(name: string): string {
  const folder = dirname(fileURLToPath(import.meta.url));
  return readFileSync(resolve(folder, '../public/editor', name), 'utf8');
}

const i18n = new Script(editorSource('i18n.js'), { filename: 'i18n.js' });

function loadI18n(search: string, page = document.implementation.createHTMLDocument()) {
  const context = createContext({
    document: page,
    location: { search },
    URLSearchParams,
    MutationObserver,
    Node,
  });
  i18n.runInContext(context);
  return {
    locales: runInContext('audioMassLocales', context) as string[],
    messages: runInContext('audioMassMessages', context) as Record<string, string[]>,
    tr: runInContext('tr', context) as (key: string, params?: Record<string, string>) => string,
    observeDialogs: runInContext('observeAudioMassDialogs', context) as () => void,
  };
}

describe('AudioMass translations', () => {
  it('provides every key and the same placeholders in all six languages', () => {
    const { locales, messages } = loadI18n('');
    expect(locales).toEqual(['en', 'ru', 'zh', 'ja', 'ko', 'pt']);
    expect(Object.keys(messages).length).toBeGreaterThan(0);
    const placeholders = (message: string) => Array.from(message.matchAll(/\{\w+\}/g), ([token]) => token).sort();

    for (const [key, translations] of Object.entries(messages)) {
      expect(key).toMatch(/^audioMass\./);
      expect(translations, key).toHaveLength(locales.length);
      for (const [index, language] of locales.entries()) {
        const message = translations[index];
        expect(message, `${key} (${language})`).toMatch(/\S/);
        expect(placeholders(message), `${key} (${language})`).toEqual(placeholders(translations[0]));
      }
    }
  });

  it.each([
    ['?lang=ru', 'ru', 'Файл'],
    ['?lang=en', 'en', 'File'],
    ['?lang=zh', 'zh', '文件'],
    ['?lang=ja', 'ja', 'ファイル'],
    ['?lang=ko', 'ko', '파일'],
    ['?lang=pt', 'pt', 'Arquivo'],
    ['', 'en', 'File'],
    ['?lang=xx', 'en', 'File'],
    ['?lang=constructor', 'en', 'File'],
  ])('resolves %s to %s', (search, language, fileLabel) => {
    const page = document.implementation.createHTMLDocument();
    const { tr } = loadI18n(search, page);
    expect(page.documentElement.lang).toBe(language);
    expect(tr('audioMass.file.menu')).toBe(fileLabel);
  });

  it.each([
    {
      language: 'en',
      title: 'Replace the track or append to the end?',
      openNew: 'REPLACE TRACK',
      append: 'APPEND TO END',
      explanation: 'Append the take to the end to copy a section from it and paste it over the selection. ' +
        'Opening the new file replaces the current track in the editor.',
    },
    {
      language: 'ru',
      title: 'Заменить трек или добавить в конец?',
      openNew: 'Заменить трек',
      append: 'Добавить в конец',
      explanation: 'Добавьте дубль в конец, чтобы скопировать из него фрагмент и вставить вместо выделения. ' +
        'Если открыть новый файл, он заменит текущий в редакторе.',
    },
  ])('distinguishes replacing the track from appending a take in $language', ({
    language, title, openNew, append, explanation,
  }) => {
    const { tr } = loadI18n('?lang=' + language);
    expect(tr('audioMass.open.openOrAppend')).toBe(title);
    expect(tr('audioMass.open.openNew')).toBe(openNew);
    expect(tr('audioMass.open.append')).toBe(append);
    expect(tr('audioMass.open.appendQuestion')).toBe(explanation);
  });

  it('substitutes values into translated messages', () => {
    const { tr } = loadI18n('?lang=ru');
    expect(tr('audioMass.draft.range', { start: '0:01', end: '0:03' })).toBe('с 0:01 до 0:03');
    expect(tr('audioMass.effects.silence.atCursor', { position: '1.25s' }))
      .toBe('Вставить тишину в позиции курсора (1.25s)');
    expect(tr('audioMass.error.loadRemote', { status: 'Not Found' }))
      .toMatch(/^Не удалось загрузить аудио по URL\..+<br \/>Not Found$/);
  });

  it.each(['index.html', 'eq.html', 'sp.html', 'about.html'])('localizes the title and content of %s', (name) => {
    const page = new DOMParser().parseFromString(editorSource(name), 'text/html');
    expect(page.scripts[0].getAttribute('src')).toBe('i18n.js');
    const englishTitle = page.title;
    const examples = [...page.querySelectorAll('pre code')].map(({ textContent }) => textContent);
    loadI18n('?lang=ru', page);
    page.dispatchEvent(new Event('DOMContentLoaded'));

    expect(page.title).toContain('AudioMass');
    expect(page.title).not.toBe(englishTitle);
    expect([...page.querySelectorAll('pre code')].map(({ textContent }) => textContent)).toEqual(examples);
    if (name === 'about.html') {
      expect(page.body.textContent).toContain('Начало работы');
      expect(page.body.textContent).not.toContain('Getting Started');
    }
  });

  it('localizes shared dialog controls after the dialog opens and when preview toggles', async () => {
    const page = document.implementation.createHTMLDocument();
    loadI18n('?lang=ru', page).observeDialogs();
    page.body.innerHTML = '<div class="pk_modal_back"><div class="pk_modal">' +
      '<div class="pk_modal_title"><a class="pk_modal_a_top">ON</a><a class="pk_modal_a_top">Preview</a></div>' +
      '<div class="pk_modal_bottom"><a class="pk_modal_cancel">CANCEL</a></div></div></div>';

    await Promise.resolve();
    const [toggle, preview] = [...page.querySelectorAll('.pk_modal_a_top')];
    expect(toggle.textContent).toBe('ВКЛ');
    expect(preview.textContent).toBe('Прослушать');
    expect(page.querySelector('.pk_modal_cancel')?.textContent).toBe('ОТМЕНА');

    toggle.textContent = 'OFF';
    await Promise.resolve();
    expect(toggle.textContent).toBe('ВЫКЛ');
  });

  it.each(['welcome.js', 'ui.js', 'ui-fx.js', 'engine.js', 'fx-pg-eq.js'])('resolves the keys used by %s', (name) => {
    const content = editorSource(name);
    const { messages } = loadI18n('');
    expect(() => new Script(content, { filename: name })).not.toThrow();
    const keys = [...content.matchAll(/\btr\s*\(\s*['"](audioMass\.[\w.]+)['"]/g)];
    expect(keys.length).toBeGreaterThan(0);
    for (const [, key] of keys) {
      expect(Object.hasOwn(messages, key), key).toBe(true);
    }
  });
});
