import { describe, expect, it } from 'vitest';
import { generationCount, generationSeedText, pinnedGenerationSeed, reuseGenerationSettings, savedSongDuration, validGenerationSeedInput } from './generationInputs';

describe('generation inputs', () => {
  it('distinguishes an explicit random draw from an inexact manual seed', () => {
    for (const value of [null, undefined, '', ' ', -1, ' -1 ', 0, ' 42 ', Number.MAX_SAFE_INTEGER]) {
      expect(validGenerationSeedInput(value)).toBe(true);
    }
    for (const value of [-2, '1.5', '9007199254740993', '9007199254740991.1', Infinity, NaN, true]) {
      expect(validGenerationSeedInput(value)).toBe(false);
    }
    expect(generationSeedText('9007199254740993')).toBe('9007199254740993');
    expect(generationSeedText(0)).toBe('0');
    expect(generationSeedText(-1)).toBe('');
    expect(generationSeedText('Random')).toBe('');
  });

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

it('prefers the saved requested length over the recording length, using the latter only if needed', () => {
  expect(savedSongDuration({ duration_seconds: 147, duration: 149 }, 132.4)).toBe(147);
  expect(savedSongDuration({ duration_seconds: 0, duration: '147.5' }, 132.4)).toBe(147.5);
  expect(savedSongDuration({ duration_seconds: null, duration: -1 }, 132.4)).toBe(132.4);
  expect(savedSongDuration({ duration: true }, 0)).toBeUndefined();
});

it('removes score provenance when starting a new composition for a catalogue model', () => {
  const saved = { recipe: { family: 'test' }, parameters: { depth: 2 }, input_abc: 'draft', cover_of: 'original', abc: 'score', seed: 0 };
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ recipe: saved.recipe, parameters: saved.parameters });
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
});

it('releases catalogue re-render inputs and LM seed only for random reuse', () => {
  const parameters = Object.freeze({ lm_seed: 0, music_tokens: '1,2,3', plan: 'verse', steps: 15, plan_sampling_top_k: 30 });
  const recipe = { family: 'flash' };
  const saved = Object.freeze({ recipe, seed: 42, plan: 'rendered', parameters });
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ recipe, parameters: { steps: 15, plan_sampling_top_k: 30 } });
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
});

it('keeps prompt and generation options but releases the old composition for random reuse', () => {
  const saved = { style: 'folk', lyrics: 'new dawn', cot: 'melody', abc: 'X:1', abc_continue: true, transpose: 3, seed: 1, lm_seed: 2, semantic_tokens: 'old', steps: 32 };
  expect(reuseGenerationSettings(saved, 'random')).toEqual({ style: 'folk', lyrics: 'new dawn', cot: 'melody', steps: 32 });
  expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
});

it.each([
  { name: 'without a LoRA', adapters: [] },
  { name: 'with a LoRA', adapters: [{ name: 'old-voice', ar_scale: 0, nar_scale: 0.6 }] },
])(
  'keeps vocal inputs $name while dropping legacy ACE render codes only for random reuse',
  ({ adapters }) => {
    const saved = Object.freeze({
      title: 'Archived take', lyrics: '[Verso]\n¿Dónde está el niño? (Aquí)', style: 'balada en español',
      vocal_language: 'es', seed: 0, duration_seconds: 40, audio_codes: '1,2,3', adapters,
    });
    expect(reuseGenerationSettings(saved, 'same')).toEqual(saved);
    expect(reuseGenerationSettings(saved, 'random')).toEqual({
      title: saved.title, lyrics: saved.lyrics, style: saved.style, vocal_language: 'es',
      duration_seconds: 40, adapters,
    });
    expect(saved.audio_codes).toBe('1,2,3');
  },
);

it('reuses a Spanish take without reformatting its lyrics or mixing playback length into its settings', () => {
  const lyrics = '[Verso]\n¿Dónde está el niño?\n¡Aquí, en el jardín!';
  const saved = Object.freeze({ style: 'balada en español', lyrics, language: 'es', duration_seconds: 40, steps: 22, seed: 0, lm_seed: 7 });
  const first = reuseGenerationSettings(saved);
  expect(reuseGenerationSettings(first)).toEqual(saved);
  expect(savedSongDuration(first, 38.8)).toBe(40);
  expect(reuseGenerationSettings(saved, 'random')).toEqual({
    style: saved.style, lyrics, language: 'es', duration_seconds: 40, steps: 22,
  });
});

it('does not turn an intentional one-second full request into a measured duration', () => {
  expect(savedSongDuration(reuseGenerationSettings({ duration_seconds: 1 }), 47)).toBe(1);
  expect(savedSongDuration(reuseGenerationSettings({}), 47)).toBe(47);
});

it.each([
  { name: 'a legacy song', recipe: undefined },
  { name: 'a catalogue song', recipe: { family: 'flash' } },
])('isolates editable replay controls and slots from $name in both seed modes', ({ recipe }) => {
  const saved = {
    recipe, lyrics: '  [Verso]\r\n¡Sí, niño! (aquí)  ', style: '  canción íntima  ', language: 'es',
    seed: 0, duration_seconds: '', duration: '40',
    adapters: [{ id: 'voice', disabled: true, scales: { ar: 0, nar: 0.6 } }],
    parameters: { lm_seed: 0, music_tokens: '41,42', plan: 'old', steps: 16 },
  };
  const before = JSON.stringify(saved);
  for (const mode of ['same', 'random'] as const) {
    const copy = reuseGenerationSettings(saved, mode);
    expect(copy.lyrics).toBe(saved.lyrics);
    expect(copy.style).toBe(saved.style);
    expect(copy.language).toBe('es');
    expect(savedSongDuration(copy, 38.8)).toBe(40);
    expect(pinnedGenerationSeed(copy.seed)).toBe(mode === 'same' ? 0 : undefined);
    const controls = copy.parameters as Partial<typeof saved.parameters>;
    if (recipe && mode === 'random') expect(controls).toEqual({ steps: 16 });
    else expect(controls).toEqual(saved.parameters);
    controls.steps = 32;
    const adapters = copy.adapters as typeof saved.adapters;
    expect(adapters).toEqual([{ id: 'voice', disabled: true, scales: { ar: 0, nar: 0.6 } }]);
    adapters[0].id = 'another-voice';
    adapters[0].disabled = false;
    adapters[0].scales.nar = 0.125;
    expect(JSON.stringify(saved)).toBe(before);
  }
});
