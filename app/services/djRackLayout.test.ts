import { describe, expect, it } from 'vitest';
import { djRackGeometry, fitDjRack, measureDjRack } from './djRackLayout';

describe('DJ rack layout', () => {
  it.each([
    { libraryOpen: true, budget: 438, naturalHeight: 460, wheelWidth: 196, railHeight: 124 },
    { libraryOpen: false, budget: 586, naturalHeight: 520, wheelWidth: 356, railHeight: 184 },
  ])('fits compact controls at 1280×720 with libraryOpen=$libraryOpen', ({
    libraryOpen, budget, naturalHeight, wheelWidth, railHeight,
  }) => {
    const geometry = djRackGeometry(720, libraryOpen);
    expect(geometry).toMatchObject({ wheelWidth, railHeight });
    const width = 1280 - 24;
    const layout = measureDjRack(width, budget, naturalHeight, geometry.minWidth)!;
    const scale = layout.scale!;
    expect(layout.width * scale).toBeLessThanOrEqual(width);
    expect(naturalHeight * scale).toBeLessThanOrEqual(budget);
    expect(28 * scale).toBeGreaterThanOrEqual(20);
    expect(30 * scale).toBeGreaterThanOrEqual(24);
    const expanded = measureDjRack(width, budget, naturalHeight + 400, geometry.minWidth)!;
    expect(expanded.scale).toBeCloseTo(budget / (naturalHeight + 400));
    expect(measureDjRack(width, budget, naturalHeight, geometry.minWidth)).toEqual(layout);
  });

  it.each([1, 2, 3])('keeps loaded deck controls usable with %i engine action rows at 1280×720', rows => {
    const geometry = djRackGeometry(720, true);
    const budget = 438;
    // Meter shares the title row, details share the loop row.
    const titleAndSeek = 37 + 4 + 8;
    const transport = 3 * (4 + geometry.transportHeight);
    const mixer = 4 + 140 + geometry.railHeight;
    const stems = 4 + 10 + 16 + 9 + rows * 30 + (rows - 1) * 4;
    const naturalHeight = 14 + titleAndSeek + transport + mixer + stems;
    const layout = measureDjRack(1280 - 24, budget, naturalHeight, geometry.minWidth)!;
    expect(layout.scale! * geometry.transportHeight).toBeGreaterThanOrEqual(24);
    expect(layout.scale! * 28).toBeGreaterThanOrEqual(20);
    expect(layout.scale! * naturalHeight).toBeCloseTo(budget);
  });

  it.each([6, 12])('bounds the active %i-stem mixer independently of transport at 1280×720', count => {
    const geometry = djRackGeometry(720, true);
    const presetsAndSwitch = 34 + 30;
    const channels = Math.ceil(count / 2) * 52;
    const headingAndActions = 39 + 64;
    const expandedHeight = headingAndActions + presetsAndSwitch + channels;
    expect(expandedHeight).toBeGreaterThan(geometry.stemPanelMaxHeight);
    expect(djRackGeometry(720, false).stemPanelMaxHeight).toBeGreaterThan(geometry.stemPanelMaxHeight);
    const naturalHeight = 460 + Math.min(expandedHeight, geometry.stemPanelMaxHeight);
    for (const budget of [438, 414]) {
      const layout = measureDjRack(1256, budget, naturalHeight, geometry.minWidth)!;
      expect(layout.scale! * geometry.transportHeight).toBeGreaterThanOrEqual(24);
      expect(layout.scale! * 28).toBeGreaterThanOrEqual(20);
      expect(layout.scale! * naturalHeight).toBeCloseTo(budget);
    }
  });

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
