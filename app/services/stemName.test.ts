import { describe, expect, it } from 'vitest';
import { djStemName, djStrings } from '../i18n/dj';
import { toolsPageStrings } from '../i18n/toolsPage';
import { translations } from '../i18n/translations';
import { knownStemKey, stemNameKey } from './stemName';

describe('separation settings', () => {
  const units = {
    de: '(s)', sl: '(s)', en: '(s)', ru: ', с', zh: '（秒）', ja: '（秒）', ko: '(초)', pt: '(s)', hu: '(mp)',
  } satisfies Record<keyof typeof toolsPageStrings, string>;

  it.each(Object.keys(units) as (keyof typeof units)[])('distinguishes model sizes and explains overlap in %s', language => {
    const { sepSmallHint, sepMediumHint, sepOverlap, sepOverlapHint } = toolsPageStrings[language];
    for (const hint of [sepSmallHint, sepMediumHint]) {
      expect(hint).toMatch(/(?<!\d)12(?!\d)/);
      expect(hint).toMatch(/\p{L}/u);
      expect(hint).not.toMatch(/DeFormer/i);
      expect(hint.length).toBeLessThanOrEqual(48);
    }
    expect(sepSmallHint.trim()).not.toBe(sepMediumHint.trim());
    const unit = units[language];
    expect(sepOverlap.endsWith(unit)).toBe(true);
    expect(sepOverlap.slice(0, -unit.length).trim()).not.toBe('');
    expect(sepOverlapHint.match(/\d+/g)).toEqual(expect.arrayContaining(['0', '2', '4']));
  });
});

describe('stem names', () => {
  it('names the short id of an older separation like the long one', () => {
    expect(stemNameKey('voc')).toBe('stem_vocals');
    expect(translations.ru[stemNameKey('voc')]).toBe('Вокал');
  });

  it('never answers with the raw id of a stem it has no word for', () => {
    expect(knownStemKey('unlisted_channel')).toBeNull();
    expect(stemNameKey('unlisted_channel')).toBe('stem_unknown');
    expect(translations.ru.stem_unknown).toBe('Дорожка');
  });

  const shared = ['drums', 'bass', 'vocals', 'piano'];
  const additional = ['ac_guitar', 'e_guitar', 'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings'];
  it.each(Object.keys(translations) as (keyof typeof translations)[])('distinguishes all DeFormer channels in %s', language => {
    const labels = translations[language];
    const studio = new Set<string>();
    const dj = new Set<string>();
    for (const stem of [...shared, ...additional]) {
      expect(knownStemKey(stem)).toBe(`stem_${stem}`);
      const key = stemNameKey(stem);
      expect(key).toBe(`stem_${stem}`);
      const label = labels[key];
      const deckLabel = djStemName(djStrings[language], stem);
      expect(label).toBeTruthy();
      expect(deckLabel).toBeTruthy();
      expect([stem, key, labels.stem_unknown]).not.toContain(label);
      expect([stem, key, labels.stem_unknown]).not.toContain(deckLabel);
      if (additional.includes(stem)) expect(deckLabel).toBe(label);
      studio.add(label!);
      dj.add(deckLabel);
    }
    expect(studio.size).toBe(12);
    expect(dj.size).toBe(12);
  });

  it.each(['vocals', 'drums', 'bass', 'guitar', 'piano', 'other', 'instrumental'])('has %s in every language', stem => {
    expect(stemNameKey(stem)).toBe(`stem_${stem}`);
    for (const language of Object.keys(translations) as (keyof typeof translations)[]) {
      expect(translations[language][stemNameKey(stem)], `${language} ${stem}`).toBeTruthy();
    }
  });
});
