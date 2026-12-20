import { describe, expect, it } from 'vitest';
import { persistentLibraryStrings } from '../services/libraryBrowsePreferences';
import { albumPageStrings } from './album';
import { djStemName, djStrings } from './dj';
import { playlistReorderStrings } from './playlistReorder';
import { preferredTakeStrings } from './preferredTake';
import { songListBadges } from './songListBadges';
import { reuseSeedStrings, songIdStrings, songMenuStrings } from './songMenu';
import { windowAudioStrings } from './windowAudio';

describe('Slovenian DJ and library', () => {
  it.each([
    [1, 'posnetek'], [2, 'posnetka'], [3, 'posnetki'], [5, 'posnetkov'],
    [101, 'posnetek'], [102, 'posnetka'],
  ] as const)('uses the correct form for %i tracks', (count, form) => {
    expect(djStrings.sl.tracks(count)).toBe(`${count} ${form} · povlecite na A ali B`);
  });

  it('names all DeFormer channels and uses the dual for two stems', () => {
    expect(djStrings.sl.separatedChannels(2)).toBe('2 ločeni stezi');
    const labels = {
      vocals: 'Vokal', drums: 'Bobni', bass: 'Bas', other: 'Drugo',
      ac_guitar: 'Akustična kitara', e_guitar: 'Električna kitara', wind: 'Pihala in trobila',
      pitched_perc: 'Uglašena tolkala', keys: 'Tipke', sitar: 'Sitar', sfx: 'Zvočni učinki', strings: 'Godala',
      guitar: 'Kitara', piano: 'Klavir', instrumental: 'Instrumental',
    };
    for (const [id, label] of Object.entries(labels)) {
      expect(djStemName(djStrings.sl, id), id).toBe(label);
    }
  });

  it('explains startup page restoration and identifies the engine setup button', () => {
    expect(persistentLibraryStrings.sl.hint).toContain('Ob zagonu znova odpre zadnjo obiskano stran (Ustvari ali Knjižnica)');
    expect(djStrings.sl.engineNotInstalled).toContain(djStrings.sl.installEngine('…'));
  });

  it('preserves playlist titles, DJ values and the filter reset action', () => {
    expect(playlistReorderStrings.sl.upLabel).toBe('Premakni navzgor: {title}');
    expect(playlistReorderStrings.sl.downLabel).toBe('Premakni navzdol: {title}');
    expect(djStrings.sl.pitchValue('1.1', 10, '1.65')).toBe('1.1-kratna hitrost; 10 %; 1.65 poltonov');
    expect(persistentLibraryStrings.sl.reset).toBe('Ponastavi filtre in iskanje');
  });

  const dj = djStrings.sl;
  const djLabels = {
    ...dj,
    turntable: dj.turntable('A'),
    scratchDeck: dj.scratchDeck('B'),
    eq: dj.eq(dj.low),
    resetEq: dj.resetEq(dj.low),
    deck: dj.deck('A'),
    dragSong: dj.dragSong('B'),
    seekDeck: dj.seekDeck('A'),
    originalBpm: dj.originalBpm('120'),
    semitones: dj.semitones('1.65'),
    gainOf: dj.gainOf('A'),
    filterOf: dj.filterOf('B'),
    echoOf: dj.echoOf('A'),
    engineDownloadFailed: dj.engineDownloadFailed('HTTP 503'),
    tracks: dj.tracks(12),
    separatedChannels: dj.separatedChannels(6),
    mixPreset: dj.mixPreset(dj.presets.vocals),
    separate: dj.separate('DeFormer'),
    installEngine: dj.installEngine('DeFormer'),
    installing: dj.installing('DeFormer'),
    currentBpm: dj.currentBpm('B'),
    pitchFader: dj.pitchFader('A'),
    pitchValue: dj.pitchValue('1.1', 10, '1.65'),
    speedPresets: dj.speedPresets('B'),
  } satisfies Record<Exclude<keyof typeof dj, 'presets' | 'stemNames'>, string>;

  const catalogues = {
    albumPageStrings, playlistReorderStrings, preferredTakeStrings, songListBadges,
    reuseSeedStrings, songIdStrings, songMenuStrings, windowAudioStrings, persistentLibraryStrings,
    djStrings: { en: djStrings.en, sl: djLabels },
    presets: { en: djStrings.en.presets, sl: djStrings.sl.presets },
    stemNames: { en: djStrings.en.stemNames, sl: djStrings.sl.stemNames },
  };
  for (const [name, { en, sl }] of Object.entries(catalogues)) {
    it(`has a nonblank Slovenian translation for every ${name} key`, () => {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      for (const [key, value] of Object.entries(sl)) {
        if (name === 'djStrings' && (key === 'presets' || key === 'stemNames')) continue;
        expect(value, key).toMatch(/\S/);
      }
    });
  }
});
