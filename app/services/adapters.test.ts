import { describe, expect, it } from 'vitest';
import { SCORE_STRENGTH_LIMIT, scoreStrength, usesFromSettings } from './adapters';

describe('restoring adapter strengths', () => {
  it('merges exact saved IDs in first-seen order, keeping the last finite value for each slot', () => {
    const settings = Object.freeze({ adapters: Object.freeze([
      Object.freeze({ id: 'voice', scales: Object.freeze({ ar: 1, nar: -2 }) }),
      Object.freeze({ name: 'Voice', ar_scale: 2 }),
      Object.freeze({ name: 'voice', ar_scale: 0, nar_scale: '7', lm_scale: false }),
      Object.freeze({ id: 'voice', scales: Object.freeze({ nar: Infinity, ar: NaN, dit: 0.25 }) }),
    ]) });
    const expected = [{ id: 'voice', scales: { ar: 0, nar: -2, dit: 0.25 } }, { id: 'Voice', scales: { ar: 2 } }];
    expect(usesFromSettings(settings)).toEqual(expected);
    expect(usesFromSettings(settings)).toEqual(expected);
    expect(usesFromSettings({ adapters: [{ id: 'single', scales: { ar: 0 } }] }))
      .toEqual([{ id: 'single', scales: { ar: 0 } }]);
    expect(usesFromSettings({})).toEqual([]);
  });

  it('preserves zero slots and signed strengths from engine and prompt requests', () => {
    expect(usesFromSettings({ adapters: [{ name: 'voice', ar_scale: 0, nar_scale: -10 }] }))
      .toEqual([{ id: 'voice', scales: { ar: 0, nar: -10 } }]);
    expect(usesFromSettings({ adapters: [{ id: 'voice', scales: { ar: 10, nar: 0 } }] }))
      .toEqual([{ id: 'voice', scales: { ar: 10, nar: 0 } }]);
  });
});

describe('the Composition strength the form warns about', () => {
  const slots = [{ id: 'ar', role: 'composition' }, { id: 'nar', role: 'sound' }];

  it('sums the composition slot of the LoRA in use, not the sound one or a switched-off LoRA', () => {
    const uses = [
      { id: 'folk', scales: { ar: 1, nar: 3 } },
      { id: 'metal', scales: { ar: 1, nar: 0 } },
      { id: 'off', scales: { ar: 5, nar: 0 }, disabled: true },
    ];
    expect(scoreStrength(uses, slots)).toBe(2);
  });

  it('warns past 1.2 and not at it', () => {
    expect(SCORE_STRENGTH_LIMIT).toBe(1.2);
    expect(scoreStrength([{ id: 'folk', scales: { ar: 1.2 } }], slots) > SCORE_STRENGTH_LIMIT).toBe(false);
    expect(scoreStrength([{ id: 'folk', scales: { ar: 1.25 } }], slots) > SCORE_STRENGTH_LIMIT).toBe(true);
    expect(scoreStrength([], slots)).toBe(0);
  });
});
