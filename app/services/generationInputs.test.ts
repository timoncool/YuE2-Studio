import { describe, expect, it } from 'vitest';
import { generationCount, pinnedGenerationSeed, reuseGenerationSettings } from './generationInputs';

describe('generation inputs', () => {
  it.each([
    ['', 8, 1], ['7', 2, 2], ['3.9', 8, 3], ['0', 8, 1],
    ['-3', 8, 1], ['NaN', 8, 1], [undefined, 8, 1], [9, 9, 9],
    [3, 0, 1], [3, NaN, 1], ['999', 9, 9],
  ])('normalizes count %s with limit %s to %s', (value, maximum, expected) => {
    expect(generationCount(value, Number(maximum))).toBe(expected);
  });

  it.each([0, '0', 42, '42', Number.MAX_SAFE_INTEGER])('retains exact pinned seed %s', value => {
    expect(pinnedGenerationSeed(value)).toBe(Number(value));
  });

  it.each(['', ' ', '-1', -2, '1.5', Infinity, NaN, '9007199254740992', undefined, null, true])
    ('treats %s as an unpinned seed', value => {
      expect(pinnedGenerationSeed(value)).toBeUndefined();
    });
});

it('reuses the same seed, including zero, without changing the saved song', () => {
  const saved = { seed: 0, lm_seed: 42, abc: 'score', semantic_tokens: 'audio codes', style: 'folk' };
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ style: 'folk' });
  expect(saved).toEqual({ seed: 0, lm_seed: 42, abc: 'score', semantic_tokens: 'audio codes', style: 'folk' });
});

it('removes score provenance when starting a new composition for a catalogue model', () => {
  const saved = { recipe: { family: 'test' }, parameters: { depth: 2 }, input_abc: 'draft', cover_of: 'original', abc: 'score', seed: 0 };
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ recipe: saved.recipe, parameters: saved.parameters });
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
});

it('keeps prompt and generation options but releases the old composition for random reuse', () => {
  const saved = { style: 'folk', lyrics: 'new dawn', cot: 'melody', abc: 'X:1', abc_continue: true, transpose: 3, seed: 1, lm_seed: 2, semantic_tokens: 'old', steps: 32 };
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ style: 'folk', lyrics: 'new dawn', cot: 'melody', steps: 32 });
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
});
