import { describe, expect, it } from 'vitest';
import { sl } from './sl';
import { translations, type TranslationKey } from './translations';

describe('Slovenian base dictionary', () => {
  const keys = Object.keys(translations.en) as TranslationKey[];

  it('has a nonempty translation for every English key', () => {
    expect(keys.filter(key => !sl[key]?.trim())).toEqual([]);
  });

  it('preserves interpolation parameters regardless of word order', () => {
    const parameters = (value: string) => Array.from(value.matchAll(/\{\w+\}/g), match => match[0]).sort();
    for (const key of keys) {
      expect(parameters(sl[key]), key).toEqual(parameters(translations.en[key]!));
    }
  });

  it('includes the Slovenian dual forms with the count parameter', () => {
    expect(sl).toMatchObject({
      tracksReady_two: '{count} posnetka pripravljena',
      songCount_two: '{count} pesmi',
      scoreBars_two: '{count} takta',
      midiInOctaves_two: '{count} oktavi',
    });
  });

  it('uses Slovenian DeFormer stem labels', () => {
    expect(sl).toMatchObject({
      stem_ac_guitar: 'Akustična kitara',
      stem_e_guitar: 'Električna kitara',
      stem_wind: 'Pihala in trobila',
      stem_pitched_perc: 'Uglašena tolkala',
      stem_keys: 'Tipke',
      stem_sitar: 'Sitar',
      stem_sfx: 'Zvočni učinki',
      stem_strings: 'Godala',
    });
  });
});
