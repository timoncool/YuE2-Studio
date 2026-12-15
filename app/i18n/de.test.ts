import { expect, it } from 'vitest';
import { translations, type TranslationKey } from './translations';
import { minimaxCaptionStrings } from './minimaxCaption';

it('has a German translation for every English key', () => {
  const keys = Object.keys(translations.en) as TranslationKey[];
  expect(keys.filter(key => !translations.de[key])).toEqual([]);
});

it('has the nested German MiniMax dictionary used when restoring a saved engine', () => {
  const { de, en } = minimaxCaptionStrings;
  expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
  expect(de.captionStructured).toBe('Strukturierte Beschreibung');
  expect(de.componentOverride).not.toBe(en.componentOverride);
  expect(de.componentOverridePartial).toContain('fünf');
});

it('describes the assistant as a lyrics and style writer, separately from the score tool', () => {
  expect(translations.de.assistantOptionalPurpose).toMatch(/Stilbeschreibung.*Songtext/);
  expect(translations.de.assistantHint).toMatch(/Stilbeschreibung.*Songtext/);
  expect(translations.en.assistantOptionalPurpose).toMatch(/description and lyrics/);
    expect(translations.en.assistantHint).toMatch(/YuE2 composes the music.*style description and lyrics/);
  expect([
    translations.de.assistantOptionalPurpose, translations.de.assistantHint,
    translations.en.assistantOptionalPurpose, translations.en.assistantHint,
  ].join(' ')).not.toMatch(/partitur|score/i);
});
