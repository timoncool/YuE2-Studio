import { expect, it } from 'vitest';
import { RVC_CODES, rvcCodeStrings, rvcCodeText } from './rvcCodes';
import { voiceReplaceStrings } from './voiceReplace';
import { voicesPageStrings } from './voicesPage';

const languages = ['ru', 'en', 'ja', 'ko', 'zh', 'pt'] as const;

it('has every code of the vocal replacement in all six dictionaries, each with its own text', () => {
  expect(RVC_CODES).toHaveLength(new Set(RVC_CODES).size);
  for (const language of languages) {
    expect(Object.keys(rvcCodeStrings[language]).sort()).toEqual([...RVC_CODES].sort());
    for (const code of RVC_CODES) expect(rvcCodeStrings[language][code].trim(), `${language}.${code}`).not.toBe('');
  }
  for (const code of RVC_CODES) {
    const reason = rvcCodeStrings.ru[code].includes('{reason}');
    const name = rvcCodeStrings.ru[code].includes('{name}');
    for (const language of languages) {
      expect(rvcCodeStrings[language][code].includes('{reason}'), `${language}.${code} reason`).toBe(reason);
      expect(rvcCodeStrings[language][code].includes('{name}'), `${language}.${code} name`).toBe(name);
    }
  }
});

it('fills the reason and the run name, and leaves an unknown code to the general line', () => {
  expect(rvcCodeText('en', 'conversion_failed', 'the worker stopped')).toBe('The vocal could not be replaced: the worker stopped.');
  expect(rvcCodeText('ru', 'training_already_running', null, 'Анна')).toBe('Уже идёт обучение «Анна».');
  expect(rvcCodeText('en', 'something_new', 'x')).toBeNull();
  expect(rvcCodeText('en', null)).toBeNull();
});

it('names the page and its tabs in all six languages without an explanation line', () => {
  for (const language of languages) {
    expect(voicesPageStrings[language]).not.toHaveProperty('intro');
    const words = voiceReplaceStrings[language];
    expect(new Set([words.tabReplace, words.tabPick, words.tabTrain]).size).toBe(3);
    expect(Object.keys(words).sort()).toEqual(Object.keys(voiceReplaceStrings.ru).sort());
    expect(voicesPageStrings[language].heading).toBe(voicesPageStrings[language].nav);
  }
  expect(voiceReplaceStrings.ru.tabReplace).toBe('Заменить вокал');
  expect(voicesPageStrings.ru.heading).toBe('Замена вокала');
});
