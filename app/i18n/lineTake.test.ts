import { describe, expect, it } from 'vitest';
import { lineTakeWords } from './lineTake';

const keys = [
  'title', 'hint', 'original', 'region', 'words', 'prepare', 'prepareHint', 'replaceDraft',
  'needContext', 'take', 'takeStart', 'fade', 'listen', 'stop', 'save', 'saved', 'copySuffix',
  'tooShort', 'invalid', 'readError', 'saveError', 'unchanged', 'ready',
].sort();

describe('lineTakeWords', () => {
  it('covers all nine studio languages', () => {
    expect(Object.keys(lineTakeWords).sort()).toEqual(['de', 'en', 'hu', 'ja', 'ko', 'pt', 'ru', 'sl', 'zh']);
  });

  it.each(Object.entries(lineTakeWords))('%s has exactly the required nonempty strings', (_, text) => {
    expect(Object.keys(text).sort()).toEqual(keys);
    for (const value of Object.values(text)) {
      expect(value).toBeTypeOf('string');
      expect(value.trim()).not.toBe('');
    }
  });

  it.each(Object.entries(lineTakeWords))('%s distinguishes actions, errors and success messages', (_, text) => {
    const actions = [text.title, text.region, text.prepare, text.listen, text.stop, text.save];
    const errors = [text.needContext, text.tooShort, text.invalid, text.readError, text.saveError];
    const labels = [...actions, ...errors, text.ready, text.saved].map(value => value.trim());
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('names the Russian actions and makes clear that the original is preserved', () => {
    expect(lineTakeWords.ru).toMatchObject({
      title: 'Заменить фразу', region: 'Выделить фразу', prepare: 'Подставить в форму',
      take: 'Новый дубль', listen: 'Послушать стыки', stop: 'Остановить',
      save: 'Сохранить копию', saved: 'Копия в библиотеке',
      unchanged: 'Исходная песня останется без изменений.',
      ready: 'Форма заполнена. Создайте дубль и вернитесь к замене фразы.',
    });
  });
});
