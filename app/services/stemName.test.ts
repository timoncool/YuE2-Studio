import { describe, expect, it } from 'vitest';
import { translations } from '../i18n/translations';
import { knownStemKey, stemNameKey } from './stemName';

describe('stem names', () => {
  it('names the short id of an older separation like the long one', () => {
    expect(stemNameKey('voc')).toBe('stem_vocals');
    expect(translations.ru[stemNameKey('voc')]).toBe('Вокал');
  });

  it('never answers with the raw id of a stem it has no word for', () => {
    expect(knownStemKey('strings')).toBeNull();
    expect(stemNameKey('strings')).toBe('stem_unknown');
    expect(translations.ru.stem_unknown).toBe('Дорожка');
  });

  it.each(['vocals', 'drums', 'bass', 'guitar', 'piano', 'other', 'instrumental'])('has %s in every language', stem => {
    for (const language of Object.keys(translations) as (keyof typeof translations)[]) {
      expect(translations[language][stemNameKey(stem)], `${language} ${stem}`).toBeTruthy();
    }
  });
});
