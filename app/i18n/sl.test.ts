import { expect, it } from 'vitest';
import { translations, LANGUAGE_NAMES, type TranslationKey } from './translations';
import { minimaxCaptionStrings } from './minimaxCaption';
import { djStrings } from './dj';
import { trainingGuide } from './trainingGuide';
import { engineErrorText } from './engineErrors';

it('has a Slovenian translation for every English key', () => {
  const keys = Object.keys(translations.en) as TranslationKey[];
  expect(keys.filter(key => !translations.sl[key])).toEqual([]);
  expect(LANGUAGE_NAMES.sl).toBe('Slovenščina');
});

it('has the nested Slovenian MiniMax dictionary used when restoring a saved engine', () => {
  const { sl, en } = minimaxCaptionStrings;
  expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
  expect(sl.captionStructured).toBe('Strukturiran opis');
  expect(sl.componentOverridePartial).toContain('pet');
});

it('uses the Slovenian dual and plural forms for counts', () => {
  const plural = new Intl.PluralRules('sl');
  expect([1, 2, 3, 5, 101].map(n => plural.select(n))).toEqual(['one', 'two', 'few', 'other', 'one']);
  expect(translations.sl.tracksReady_two).toBeTruthy();
  expect(djStrings.sl.tracks(1)).toMatch(/^1 posnetek /);
  expect(djStrings.sl.tracks(2)).toMatch(/^2 posnetka /);
  expect(djStrings.sl.tracks(3)).toMatch(/^3 posnetki /);
  expect(djStrings.sl.tracks(5)).toMatch(/^5 posnetkov /);
  expect(djStrings.sl.separatedChannels(2)).toBe('2 ločeni stezi');
});

it('translates engine error codes into Slovenian', () => {
  expect(engineErrorText('engine_no_answer', 'sl')).toBeTruthy();
  expect(engineErrorText('engine_no_answer', 'sl')).not.toBe(engineErrorText('engine_no_answer', 'en'));
});

it('has a Slovenian training guide with the same structure as the English one', () => {
  expect(trainingGuide.sl.sections.length).toBe(trainingGuide.en.sections.length);
  expect(trainingGuide.sl.title).toBe('Navodila za treniranje LoRA');
});
