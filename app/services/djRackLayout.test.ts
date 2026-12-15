import { describe, expect, it } from 'vitest';
import { fitDjRack, measureDjRack } from './djRackLayout';

describe('DJ rack layout', () => {
  it('does not enlarge a rack that already fits', () => {
    expect(fitDjRack(1800, 650, 420)).toEqual({ width: 1800, height: 420, scale: 1 });
  });
  it('keeps the bottom of both decks visible on a short desktop', () => {
    const fit = fitDjRack(1600, 440, 720);
    expect(fit.height).toBe(440);
    expect(fit.scale * 720).toBeLessThanOrEqual(440.0001);
    expect(fit.width * fit.scale).toBeLessThanOrEqual(1600);
  });
  it('fits narrower windows without cropping the sides', () => {
    const fit = fitDjRack(1100.5, 580, 660);
    expect(fit.width * fit.scale).toBeCloseTo(1100.5);
    expect(fit.scale * 660).toBeLessThanOrEqual(580);
    expect(fit.height).toBe(466);
  });
  it('handles more stem controls without moving the library over the rack', () => {
    const before = fitDjRack(1600, 460, 490);
    const after = fitDjRack(1600, 460, 740);
    expect(after.scale).toBeLessThan(before.scale);
    expect(after.scale * 740).toBeLessThanOrEqual(460.0001);
    expect(after.height).toBe(460);
  });
  it.each([[1600, 440, 720], [1100.5, 580, 660], [1600, 460, 740]])(
    'does not compound scaling when the observer remeasures the fitted host (%i×%i, rack %i)',
    (width, height, naturalHeight) => {
      const fitted = fitDjRack(width, height, naturalHeight);
      expect(fitDjRack(width, fitted.height, naturalHeight)).toEqual(fitted);
    },
  );
  it('has no fitted surface when either viewport dimension is zero', () => {
    expect(fitDjRack(0, 500, 720)).toEqual({ width: 1560, height: 0, scale: 0 });
    expect(fitDjRack(1600, 0, 720)).toEqual({ width: 1600, height: 0, scale: 0 });
    expect(fitDjRack(0, 0, 0)).toEqual({ width: 1560, height: 0, scale: 0 });
  });

  it('asks flex for the natural height again after a shrink and after showing stems', () => {
    // The host never asks for its previously allocated height. The rest of
    // the available budget belongs to the existing browser and crossfader.
    let layout = measureDjRack(1600, 0, 720)!;
    expect(layout).toEqual({ width: 1600, preferredHeight: 720, scale: null });
    const remeasure = (budget: number, naturalHeight: number) => {
      layout = measureDjRack(1600, Math.min(layout.preferredHeight, budget), naturalHeight)!;
      return layout;
    };
    expect(remeasure(440, 720)).toMatchObject({ preferredHeight: 720, scale: 440 / 720 });
    expect(remeasure(800, 720)).toMatchObject({ preferredHeight: 720, scale: 1 });
    expect(remeasure(800, 880)).toMatchObject({ preferredHeight: 880, scale: 720 / 880 });
    expect(remeasure(800, 880)).toMatchObject({ preferredHeight: 880, scale: 800 / 880 });
    expect(remeasure(950, 880)).toMatchObject({ preferredHeight: 880, scale: 1 });
    expect(measureDjRack(0, 0, 0)).toBeNull();
  });
});
