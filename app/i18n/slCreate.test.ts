import { describe, expect, it } from 'vitest';
import { createButtonStrings } from './createButton';
import { formCardStrings } from './formCards';
import { generationHint, randomSeedPlaceholder } from './generationHints';
import { generationPauseStrings } from './generationPause';

describe('Slovenian creation controls', () => {
  it('provides every label and pause reason', () => {
    for (const { en, sl } of [createButtonStrings, formCardStrings, generationPauseStrings, {
      en: generationPauseStrings.en.off,
      sl: generationPauseStrings.sl.off,
    }]) {
      expect(Object.keys(sl).sort()).toEqual(Object.keys(en).sort());
      for (const value of Object.values(sl)) {
        if (typeof value === 'string') expect(value.trim()).not.toBe('');
      }
    }
    expect(formCardStrings.sl.voiceMelody).toBe('Glas in melodija');
    expect(formCardStrings.sl.noBacking).toBe('Brez spremljave');
  });

  it('distinguishes an unresponsive service from missing downloads', () => {
    const button = createButtonStrings.sl;
    expect(button.serviceDown).toBe('Storitev studia se ne odziva.');
    expect(button.retry).toBe('Poskusi znova');
    expect(button.modelMissing).toBe('Model še ni prenesen.');
    expect(button.yueSetMissing).toBe('Nabor modelov YuE2 še ni prenesen.');
    expect(button.mmPartsMissing).toBe('Nekatere komponente MiniMax še manjkajo.');
    expect(button.download).toBe('Prenesi');
    expect(button.toModel).toBe('K modelu');
  });

  it('keeps dynamic values and platform shortcuts', () => {
    const button = createButtonStrings.sl;
    expect(button.loraNotReady('Jazz')).toBe('LoRA „Jazz“ še ni pripravljena.');
    expect(button.checkFields('Slog, Glas')).toBe('Preverite: Slog, Glas.');
    expect(button.inQueue(3)).toBe('V čakalni vrsti: 3');
    expect(button.shortcut(true)).toBe('⌘+Enter');
    expect(button.shortcut(false)).toBe('Ctrl+Enter');
  });

  it('translates generation hints and leaves unknown settings undefined', () => {
    expect(randomSeedPlaceholder.sl).toBe('Naključno');
    expect(generationHint('cfg_lyrics', 'sl')).toBe('Kako natančno vokal sledi besedilu. Pustite prazno, da se uporabi CFG sloga.');
    expect(generationHint('duration_seconds', 'sl')).toBe('Kako dolga je pesem. Pustite prazno za običajno dolžino modela.');
    for (const key of ['steps', 'seed', 'guidance_scale', 'lm_seed', 'lm_cfg', 'lm_top_k', 'dit_cfg', 'fade_in', 'fade_out']) {
      expect(generationHint(key, 'sl')).toMatch(/\S/);
      expect(generationHint(key, 'sl')).not.toBe(generationHint(key, 'en'));
    }
    expect(generationHint('unknown_setting', 'sl')).toBeUndefined();
  });

  it('preserves pause modes, countdown and stop reasons', () => {
    const pause = generationPauseStrings.sl;
    expect(pause.forever).toBe('Ustvarjaj brez prekinitve');
    expect([pause.none, pause.fixed, pause.random]).toEqual(['Brez premora', 'Stalen', 'Naključen']);
    expect(pause.countdown).toBe('naslednje ustvarjanje čez {time}');
    expect(pause.stop).toBe('Ustavi');
    expect(pause.offToast).toBe('Neprekinjeno ustvarjanje se je končalo: {reason}.');
    expect(pause.off).toEqual({
      failed: 'pesem ni uspela',
      cancelled: 'vse je bilo preklicano',
      changed: 'model je bil zamenjan',
    });
  });
});
