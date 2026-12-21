import { describe, expect, it } from 'vitest';
import { trainingAssetLabel } from './trainingAssets';
import { LANGUAGE_NAMES, translations, type Language } from './translations';

describe('training and provider labels', () => {
  it('explains memory saving and the planner window in every language', () => {
    const keys = [
      'trainingField_low_vram',
      'trainingHint_low_vram',
      'trainingField_ar_crop_frames',
      'trainingHint_ar_crop_frames',
      'trainingPlannerTimingConflict',
    ] as const;
    for (const language of Object.keys(LANGUAGE_NAMES) as Language[]) {
      const labels = translations[language];
      for (const key of keys) {
        expect(labels[key], `${language}: ${key}`).toMatch(/\S/);
        expect(labels[key]).not.toBe(key);
        if (language !== 'en') expect(labels[key]).not.toBe(translations.en[key]);
      }
      expect(labels.trainingHint_ar_crop_frames).toContain('0');
      expect(labels.trainingPlannerTimingConflict).toContain('0');
    }
    expect(translations.ru.trainingField_low_vram).toBe('Экономить видеопамять');
    expect(translations.ru.trainingField_ar_crop_frames).toBe('Окно планировщика, кадров');
    expect(translations.en.trainingField_low_vram).toBe('Save video memory');
    expect(translations.en.trainingField_ar_crop_frames).toBe('Planner window (frames)');
  });

  it('names a training component in the window language, without the build revision', () => {
    const installed = { id: 'music-train', label: 'Trainer (HOT-Step 75923e70)' };
    expect(trainingAssetLabel('ru', installed)).toBe('Тренер');
    expect(trainingAssetLabel('ja', installed)).toBe('トレーナー');
    expect(trainingAssetLabel('ru', { id: 'yue2-convrot-base', label: 'YuE2 base for training (INT8 ConvRot)' })).toBe('Базовая модель YuE2 для обучения');
    expect(trainingAssetLabel('pt', { id: 'extension', label: 'Custom trainer' })).toBe('Custom trainer');
  });

  it('provides visibility controls and an asset translation in all six languages', () => {
    for (const language of Object.keys(LANGUAGE_NAMES) as Language[]) {
      const { providerKeyShow, providerKeyHide, providerKeyReplace } = translations[language];
      expect(providerKeyShow).toBeTruthy();
      expect(providerKeyHide).toBeTruthy();
      expect(providerKeyReplace).toBeTruthy();
      expect(providerKeyHide).not.toBe(providerKeyShow);
      const label = trainingAssetLabel(language, { id: 'yue2-lyric-aligner', label: 'untranslated legacy label' });
      expect(label).toContain('MMS');
    }
  });
});
