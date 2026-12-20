import { describe, expect, it } from 'vitest';
import { sl } from './sl';
import { trainingPanelStrings } from './training';
import { translations, type Language, type TranslationKey } from './translations';

describe('translations', () => {
  const keys = Object.keys(translations.en) as TranslationKey[];

  it.each(['ru', 'zh', 'ja', 'ko', 'pt'] as Language[])('%s has every English key', language => {
    const missing = keys.filter(key => !translations[language][key]);
    expect(missing).toEqual([]);
  });

  it('has a nonblank Slovenian translation for every English key', () => {
    expect(Object.keys(sl).sort()).toEqual([...keys].sort());
    expect(keys.filter(key => !sl[key].trim())).toEqual([]);
  });

  it('keeps all counter forms in every language, including staged Slovenian', () => {
    const counters = ['tracksReady', 'songCount', 'scoreBars', 'midiInOctaves'] as const;
    const forms = ['one', 'two', 'few', 'many', 'other'] as const;
    for (const [language, dictionary] of Object.entries({ ...translations, sl })) {
      for (const counter of counters) {
        for (const form of forms) {
          const key = `${counter}_${form}` as const;
          expect(dictionary[key]?.trim(), `${language}.${key}`).toBeTruthy();
          if (form === 'two') {
            expect(dictionary[key], `${language}.${key}`).toContain('{count}');
          }
        }
      }
    }
  });

  it('uses Slovenian dual forms for two and distinguishes them from one bar', () => {
    expect(sl.tracksReady_two).toBe('{count} posnetka pripravljena');
    expect(sl.songCount_two).toBe('{count} pesmi');
    expect(sl.scoreBars_one).toBe('{count} takt');
    expect(sl.scoreBars_two).toBe('{count} takta');
    expect(sl.midiInOctaves_two).toBe('{count} oktavi');
  });

  it('keeps the driver version in the Slovenian training panel', () => {
    expect(Object.keys(trainingPanelStrings.sl).sort()).toEqual(Object.keys(trainingPanelStrings.en).sort());
    expect(trainingPanelStrings.sl.needsDriver).toBe('Za treniranje je potreben gonilnik NVIDIA {driver} ali novejši.');
  });
});
