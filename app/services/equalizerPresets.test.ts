import { describe, expect, it } from 'vitest';
import { ruFixPlayerDj } from '../i18n/ruFixPlayerDj';
import { createEqfExport, readEqf, SITUATION_PRESETS, WINAMP_PRESETS } from './equalizerPresets';

describe('equalizer preset names', () => {
  const builtIns = [...WINAMP_PRESETS, ...SITUATION_PRESETS];

  it('keeps the original identifiers and gives every built-in its own translation key', () => {
    expect(builtIns.map(({ name, labelKey }) => [name, labelKey])).toEqual([
      ['Flat', 'eqPreset_flat'],
      ['Classical', 'eqPreset_classical'],
      ['Club', 'eqPreset_club'],
      ['Dance', 'eqPreset_dance'],
      ['Full Bass', 'eqPreset_fullBass'],
      ['Full Bass & Treble', 'eqPreset_fullBassTreble'],
      ['Full Treble', 'eqPreset_fullTreble'],
      ['Laptop Speakers / Headphones', 'eqPreset_laptopSpeakers'],
      ['Large Hall', 'eqPreset_largeHall'],
      ['Live', 'eqPreset_live'],
      ['Party', 'eqPreset_party'],
      ['Pop', 'eqPreset_pop'],
      ['Reggae', 'eqPreset_reggae'],
      ['Rock', 'eqPreset_rock'],
      ['Ska', 'eqPreset_ska'],
      ['Soft', 'eqPreset_soft'],
      ['Soft Rock', 'eqPreset_softRock'],
      ['Techno', 'eqPreset_techno'],
      ['Bass Booster', 'eqPreset_bassBooster'],
      ['Bass Reducer', 'eqPreset_bassReducer'],
      ['Treble Booster', 'eqPreset_trebleBooster'],
      ['Vocal Booster', 'eqPreset_vocalBooster'],
      ['Small Speakers', 'eqPreset_smallSpeakers'],
      ['Spoken Word', 'eqPreset_spokenWord'],
      ['Loudness', 'eqPreset_loudness'],
      ['Night Listening', 'eqPreset_nightListening'],
    ]);
  });

  it('provides a nonempty label for every built-in and the untitled export in each language', () => {
    for (const labels of Object.values(ruFixPlayerDj)) {
      expect(labels.eqPresetUntitled).toMatch(/\S/);
      for (const { labelKey } of builtIns) {
        expect(labels[labelKey], labelKey).toMatch(/\S/);
      }
    }
  });

  it('round-trips a user EQF preset named like a built-in without assigning a label key', async () => {
    const userPreset = { name: 'Rock', preamp: 12, gains: [12, -12, 12, -12, 12, -12, 12, -12, 12, -12] };
    const { filename, blob } = createEqfExport(userPreset.name, ruFixPlayerDj.ru.eqPresetUntitled, userPreset);
    expect(filename).toBe('Rock.eqf');
    expect(readEqf(await blob.arrayBuffer())).toEqual([userPreset]);
  });

  it.each(Object.entries(ruFixPlayerDj))('localizes only the unnamed EQF filename in %s', async (_language, labels) => {
    const settings = { preamp: 12, gains: Array<number>(10).fill(-12) };
    const { filename, blob } = createEqfExport(null, labels.eqPresetUntitled, settings);
    expect(filename).toBe(`${labels.eqPresetUntitled}.eqf`);
    expect(readEqf(await blob.arrayBuffer())).toEqual([{ name: 'Studio', ...settings }]);
  });
});
