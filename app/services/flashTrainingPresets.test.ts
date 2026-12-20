import { expect, test } from 'vitest';
import { flashPassesForSteps, flashPresetEdits } from './flashTrainingPresets';

test('fixed presets apply exactly their own fields without prepared tokens', () => {
  expect(flashPresetEdits('base', 0, 0)).toEqual({
    steps: 1000, save_every: 250, rank: 32, alpha: 32, lr: 0.00008, wd: 0,
    warmup: 25, window: 512, depth: 2, seed: 1, holdout: 0,
  });
  expect(flashPresetEdits('hot-approved', 0, 0)).toEqual({
    steps: 2000, save_every: 200, rank: 64, alpha: 64,
  });
});

test.each([
  ['fast', 51200, 512, 0, 500, 125],
  ['balanced', 51200, 512, 0, 1000, 250],
  ['thorough', 51200, 512, 0, 1500, 375],
  ['balanced', 51200, 512, 5, 1250, 325],
  ['fast', 51200, 512, 1, 500, 125],
  ['fast', 1, 512, 2, 300, 75],
  ['thorough', 102400, 512, 2, 3000, 750],
  ['fast', 3494, 50, 0, 349, 75],
  ['fast', 3495, 50, 0, 350, 100],
  ['fast', 3495, 50, 5, 437, 100],
  ['thorough', 19299, 600, 0, 482, 125],
  ['thorough', 19300, 600, 0, 483, 125],
  ['thorough', 19301, 600, 0, 483, 125],
] as const)('%s: tokens=%i window=%i scoreEvery=%i', (id, tokens, window, scoreEvery, steps, save_every) => {
  expect(flashPresetEdits(id, tokens, window, scoreEvery)).toEqual({ steps, save_every });
});

test.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '512', null])(
  'rejects invalid counts: %s', input => {
    const value = input as number;
    expect(flashPresetEdits('fast', value, 512)).toEqual({});
    expect(flashPresetEdits('balanced', 51200, value)).toEqual({});
    expect(flashPassesForSteps(value, 512, 500)).toBeNull();
    expect(flashPassesForSteps(51200, value, 500)).toBeNull();
    expect(flashPassesForSteps(51200, 512, value)).toBeNull();
    if (value !== 0) {
      expect(flashPresetEdits('thorough', 51200, 512, value)).toEqual({});
      expect(flashPassesForSteps(51200, 512, 500, value)).toBeNull();
    }
  },
);

test('a one-token window cannot be used for a budget', () => {
  expect(flashPresetEdits('balanced', 51200, 1)).toEqual({});
  expect(flashPassesForSteps(51200, 1, 500)).toBeNull();
});

test.each([
  [500, 0, 5],
  [500, 1, 5],
  [1250, 5, 10],
  [1254, 5, 10.04],
  [301, 2, 1.51],
])('estimates passes for %i steps with scoreEvery=%i', (steps, scoreEvery, expected) => {
  expect(flashPassesForSteps(51200, 512, steps, scoreEvery)).toBeCloseTo(expected, 10);
});
