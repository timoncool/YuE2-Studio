import { expect, it } from 'vitest';
import { rvcApplyStrings } from './rvcApply';
import { RVC_CODES, rvcCodeStrings, rvcCodeText } from './rvcCodes';
import { rvcQuickStrings } from './rvcQuick';
import { rvcVoiceStrings } from './rvcVoices';
import { recordingCount } from './voiceRecords';
import { voiceReplaceStrings } from './voiceReplace';
import { voicesPageStrings } from './voicesPage';

const languages = ['ru', 'en', 'ja', 'ko', 'zh', 'pt', 'hu', 'de', 'sl'] as const;

it('has every vocal replacement code in every dictionary, each with its own text', () => {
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
  expect(rvcCodeText('sl', 'conversion_failed', 'napaka')).toBe('Vokala ni bilo mogoče zamenjati: napaka.');
  expect(rvcCodeText('sl', 'training_already_running', null, 'Ana')).toBe('Treniranje „Ana“ že teče.');
  expect(rvcCodeText('en', 'something_new', 'x')).toBeNull();
  expect(rvcCodeText('en', null)).toBeNull();
});

it('uses the last two digits for Slovenian recording counts', () => {
  expect([1, 2, 3, 4, 5, 101, 102].map(count => recordingCount('sl', count))).toEqual([
    '1 posnetek', '2 posnetka', '3 posnetki', '4 posnetki', '5 posnetkov', '101 posnetek', '102 posnetka',
  ]);
});

it('keeps all Slovenian voice labels and their placeholders in sync with English', () => {
  const { styles: englishStyles, ...englishCatalogue } = rvcVoiceStrings.en;
  const { styles: slovenianStyles, ...slovenianCatalogue } = rvcVoiceStrings.sl;
  const dictionaries: { en: Record<string, string>; sl: Record<string, string> }[] = [
    rvcApplyStrings, rvcQuickStrings, voiceReplaceStrings, voicesPageStrings,
    { en: englishCatalogue, sl: slovenianCatalogue },
    { en: englishStyles, sl: slovenianStyles },
  ];
  const placeholders = (label: string) => Array.from(label.matchAll(/\{\w+\}/g), match => match[0]).sort();
  for (const { en, sl } of dictionaries) {
    expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
    for (const [key, label] of Object.entries(en)) {
      expect(sl[key].trim(), key).not.toBe('');
      expect(placeholders(sl[key]), key).toEqual(placeholders(label));
    }
  }
});

it('requests singing for Slovenian training but allows speech for sample replacement', () => {
  expect(voicesPageStrings.sl.trainingDropTitle).toBe('Sem povlecite posnetke petja');
  expect(rvcApplyStrings.sl.blockedSample).toBe('Posnemite ali izberite vzorec glasu.');
  expect(voiceReplaceStrings.sl.sampleHint).toContain('govorjeno ali peto');
});

it('names the page and its tabs in every language without an explanation line', () => {
  for (const language of languages) {
    expect(voicesPageStrings[language]).not.toHaveProperty('intro');
    const words = voiceReplaceStrings[language];
    expect(new Set([words.tabReplace, words.tabPick, words.tabTrain]).size).toBe(3);
    expect(Object.keys(words).sort()).toEqual(Object.keys(voiceReplaceStrings.ru).sort());
    expect(voicesPageStrings[language].heading).toBe(voicesPageStrings[language].nav);
  }
  expect(voiceReplaceStrings.ru.tabReplace).toBe('Замена');
  expect(voicesPageStrings.ru.heading).toBe('Замена вокала');
});
