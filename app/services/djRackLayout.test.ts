import { describe, expect, it } from 'vitest';
import { fitDjRack } from './djRackLayout';

describe('DJ rack layout', () => {
  it('does not enlarge a rack that already fits', () => {
    expect(fitDjRack(1800, 650, 420)).toEqual({ width: 1800, height: 420, scale: 1 });
  });
  it('keeps the bottom of both decks visible on a short desktop', () => {
    const fit = fitDjRack(1600, 440, 720);
    expect(fit.scale * 720).toBeLessThanOrEqual(440.0001);
    expect(fit.width * fit.scale).toBeLessThanOrEqual(1600);
  });
  it('fits narrower windows without cropping the sides', () => {
    const fit = fitDjRack(1100, 580, 660);
    expect(fit.width * fit.scale).toBeLessThanOrEqual(1100.0001);
    expect(fit.scale * 660).toBeLessThanOrEqual(580);
  });
  it('handles more stem controls without moving the library over the rack', () => {
    const before = fitDjRack(1600, 460, 490);
    const after = fitDjRack(1600, 460, 740);
    expect(after.scale).toBeLessThan(before.scale);
    expect(after.scale * 740).toBeLessThanOrEqual(460.0001);
  });
});
