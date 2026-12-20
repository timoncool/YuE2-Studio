import { describe, expect, it } from 'vitest';
import { musicPairStrings } from './musicPair';
import { offlineAdapterHint, recipeText, useSavedScore } from './musicRecipes';
import { miDashengDurationStrings, musicSourceStrings, nativeMusicSourceStrings, savedSwitch } from './musicSource';
import { recipeFieldHint } from './recipeFieldHints';

function checkTranslation(en: unknown, sl: unknown) {
  if (typeof en === 'string') {
    expect(sl).toMatch(/\S/);
    return;
  }
  if (!en || !sl || typeof en !== 'object' || typeof sl !== 'object') {
    throw new Error('Expected matching translation tables');
  }
  expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
  for (const [key, value] of Object.entries(en)) {
    checkTranslation(value, Reflect.get(sl, key));
  }
}

describe('Slovenian music recipes', () => {
  it('covers every English label, including model hints and transfer stages', () => {
    for (const table of [
      recipeText, useSavedScore, offlineAdapterHint, musicPairStrings, savedSwitch,
      musicSourceStrings, miDashengDurationStrings, nativeMusicSourceStrings,
    ]) {
      checkTranslation(table.en, table.sl);
    }
  });

  it('distinguishes composition and sound adapters and names the preset controls', () => {
    expect(recipeText.sl.adapterSlot).toEqual({ lm: 'LM (kompozicija)', dit: 'DiT (zvok)' });
    expect(recipeText.sl.presets).toBe('Prednastavitve');
    expect(savedSwitch.sl).toEqual(['Ne', 'Da']);
    expect(useSavedScore.sl).toBe('Uporabi shranjeni notni zapis (ABC)');
    expect(offlineAdapterHint.sl).toContain('CUDA in orodja Flash');
  });

  it('localizes playback, score and render hints and resolves all sampling stages', () => {
    expect(recipeFieldHint('sl', 'stream')).toContain('lahko poslušate');
    expect(recipeFieldHint('sl', 'generate_score')).toContain('notni zapis ABC');
    expect(recipeFieldHint('sl', 'redo')).toContain('sličic prejšnjega okna');
    const temperature = recipeFieldHint('sl', 'sampling_temperature');
    expect(temperature).toContain('verjetnim žetonom');
    for (const stage of ['plan', 'abc', 'music']) {
      expect(recipeFieldHint('sl', `${stage}_sampling_temperature`)).toBe(temperature);
    }
    expect(recipeFieldHint('sl', 'unknown')).toBeUndefined();
  });
});
