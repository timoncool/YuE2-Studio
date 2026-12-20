import { describe, expect, it } from 'vitest';
import { restoreToolStrings } from './restoreTool';
import { sidebarBadgeStrings } from './sidebarBadges';

describe('Slovenian restoration and sidebar badges', () => {
  const restore = restoreToolStrings.sl;
  const badges = sidebarBadgeStrings.sl;

  it('covers all English keys with matching types and nonblank translations', () => {
    for (const { en, sl } of [restoreToolStrings, sidebarBadgeStrings]) {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      const english = new Map(Object.entries(en));
      for (const [key, value] of Object.entries(sl)) {
        expect(typeof value, key).toBe(typeof english.get(key));
        if (typeof value === 'string') {
          expect(value.trim(), key).not.toBe('');
          expect(value, key).not.toBe(english.get(key));
        }
      }
    }
  });

  it('distinguishes MP3 compression artefacts from gaps left by separation', () => {
    expect(restore.modelHint).toBe('Za stisnjene datoteke MP3');
    expect(restore.description).toContain('odstrani artefakte stiskanja');
    expect(restore.description).toContain('Vrzeli zaradi ločevanja na steze se ne zapolnijo');
    expect(restore.description).toContain('nov posnetek poleg izvirnika');
  });

  it('warns about named and unnamed stems and recommends restoring the original first', () => {
    expect(restore.stemTitle('Glavni vokal')).toBe('To je steza: Glavni vokal');
    expect(restore.stemTitleNoName).toBe('To je steza');
    expect(restore.stemText).toBe('Obnova ne zapolni vrzeli, nastalih pri ločevanju, in lahko poslabša zvok.');
    expect(restore.stemAdvice).toBe('Če je bila pesem datoteka MP3, jo obnovite in nato znova ločite.');
    expect(restore.chooseSource).toBe('Izberite izvirno pesem');
  });

  it.each([0, 1, 2, 5, 101])('announces %i in both sidebar badges', count => {
    expect(badges.updates(count)).toBe(`Za posodobitev: ${count}`);
    expect(badges.news(count)).toBe(`Novo: ${count}`);
  });
});
