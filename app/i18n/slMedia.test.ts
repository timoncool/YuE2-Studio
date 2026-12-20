import { describe, expect, it } from 'vitest';
import { ruFixPlayerDj } from './ruFixPlayerDj';
import { ruFixVideoStrings } from './ruFixVideo';
import { studioAdditions } from './studioAdditions';

describe('Slovenian media translations', () => {
  it('matches every English key and supplies nonblank text', () => {
    for (const { en, sl } of [ruFixPlayerDj, ruFixVideoStrings, studioAdditions]) {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      for (const value of Object.values(sl)) {
        const text = typeof value === 'function' ? value('', '', '', '') : value;
        expect(text.trim()).not.toBe('');
      }
    }
  });

  it('names equalizer presets and explains Winamp startup failure', () => {
    expect(ruFixPlayerDj.sl.eqPreset_flat).toBe('Nevtralno');
    expect(ruFixPlayerDj.sl.eqPreset_bassReducer).toBe('Zmanjšanje basov');
    expect(ruFixPlayerDj.sl.eqPreset_nightListening).toBe('Nočno poslušanje');
    expect(ruFixPlayerDj.sl.winampStartFailed).toBe('Winampa ni bilo mogoče zagnati');
  });

  it('localizes visualizer controls and loading and rendering errors', () => {
    expect(studioAdditions.sl.effects).toBe('Vizualni učinki');
    expect(studioAdditions.sl.searchPreset).toBe('Iskanje prednastavitev vizualizatorja');
    expect(studioAdditions.sl.fullVisualizer).toBe('Vizualizator čez celo okno');
    expect(studioAdditions.sl.presetError).toBe('Prednastavitev MilkDrop ni bilo mogoče naložiti.');
    expect(ruFixPlayerDj.sl.vizShaderFailed).toBe('Senčilnika za vizualizacijo ni bilo mogoče pripraviti');
    expect(ruFixPlayerDj.sl.vizProgramFailed).toBe('Programa WebGL za vizualizacijo ni bilo mogoče pripraviti');
  });

  it('keeps the song details and complete listening URL in the email', () => {
    const url = 'https://example.org/listen?id=42&mix=a%2Bb';
    const body = ruFixVideoStrings.sl.shareEmailBody('Noč na jezeru', 'Žiga Šček', '\nŽanr: šanson', url);
    expect(body).toContain('„Noč na jezeru“, avtor Žiga Šček\nŽanr: šanson');
    expect(body).toContain(`Poslušajte tukaj: ${url}\n\nNarejeno z Ultimate Music Studio.`);
  });
});
