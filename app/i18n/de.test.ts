import { expect, it } from 'vitest';
import { translations, type TranslationKey } from './translations';

it('has a German translation for every English key', () => {
  const keys = Object.keys(translations.en) as TranslationKey[];
  expect(keys.filter(key => !translations.de[key])).toEqual([]);
});
