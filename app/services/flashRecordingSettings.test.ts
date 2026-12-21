import { expect, test } from 'vitest';
import {
  applyFlashRecordingPreset, defaultsForFlashRecordings, flashRecordingDataset, flashRecordingSettings,
} from './flashRecordingSettings';
import { continueTarget, type DatasetItem } from './training';

const lm = defaultsForFlashRecordings('lm');
const dit = defaultsForFlashRecordings('dit');
const lokr = { ...lm, adapter_type: 'lokr' } as const;

for (const target of ['lm', 'dit'] as const) {
  test(target + ' omits inactive preparation options and supports older drafts', () => {
    const draft = defaultsForFlashRecordings(target);
    const { plan_lm, plan_depth, no_bass_patch, ...old } = draft;
    expect([plan_lm, plan_depth, no_bass_patch]).toEqual([false, 2, false]);
    const defaults = flashRecordingSettings(draft, 1);
    expect(flashRecordingSettings(old, 1)).toStrictEqual(defaults);
    expect(flashRecordingSettings({ ...draft, plan_depth: NaN }, 1)).toStrictEqual(defaults);
    expect(flashRecordingSettings({ ...old, plan_lm: true }, 1)).toMatchObject({
      ok: true, settings: { plan_lm: true, plan_depth: 2 },
    });
    if (!defaults.ok) throw new Error('Invalid defaults');
    for (const depth of [1, 3]) {
      expect(flashRecordingSettings({ ...draft, plan_lm: true, plan_depth: depth, no_bass_patch: true }, 1))
        .toStrictEqual({ ok: true, settings: {
          ...defaults.settings, plan_lm: true, plan_depth: depth, ...(target === 'dit' ? { no_bass_patch: true } : {}),
        } });
    }
    for (const depth of [0, 4, 1.5, NaN, Infinity]) {
      expect(flashRecordingSettings({ ...draft, plan_lm: true, plan_depth: depth }, 1))
        .toEqual({ ok: false, fields: ['plan_depth'] });
    }
  });

  test(target + ' uses rank as the LoKr dimension only for zero', () => {
    const draft = { ...defaultsForFlashRecordings(target), adapter_type: 'lokr', rank: 65537 } as const;
    expect(flashRecordingSettings(draft, 1)).toEqual({ ok: false, fields: ['rank'] });
    expect(flashRecordingSettings({ ...draft, rank: 65536 }, 1)).toMatchObject({
      ok: true, settings: { rank: 65536, lokr_dim: 0 },
    });
    expect(flashRecordingSettings({ ...draft, lokr_dim: 32 }, 1)).toMatchObject({
      ok: true, settings: { rank: 65537, lokr_dim: 32 },
    });
    expect(flashRecordingSettings({ ...draft, adapter_type: 'lora' }, 1).ok).toBe(true);
  });

  test.each(['lora', 'dora', 'lokr'] as const)('%s defaults: ' + target, adapter_type => {
    const draft = defaultsForFlashRecordings(target);
    expect(draft.adapter_type).toBe('lora');
    const input = Object.freeze({ ...draft, adapter_type, extra: 'ignored' });
    expect(flashRecordingSettings(input, 1)).toStrictEqual({
      ok: true,
      settings: {
        target, adapter_type, rank: 16, alpha: 16, lr: 0.0001, wd: 0,
        steps: 2000, save_every: 250, warmup: 50, seed: 1, stats_every: 0, caption_filter: '',
        ...(target === 'lm' ? {
          window: 512, holdout: 0, chunk: 1024, depth: 2, soft: false,
          abc_dropout: 0.5, score_every: 5, score_window: 256,
        } : { window: 768, accum: 1 }),
        ...(adapter_type === 'lokr' ? { lokr_dim: 0, lokr_factor: 8 } : {}),
      },
    });
  });
}

test('switching recipes ignores stale fields only while hidden', () => {
  const stale = Object.freeze({
    ...lokr, holdout: 1, chunk: NaN, depth: 4, soft: true, abc_dropout: -1,
    score_every: 1, score_window: 1, lokr_dim: -1, lokr_factor: 0,
  });
  expect(flashRecordingSettings(stale, 1)).toEqual({
    ok: false,
    fields: ['holdout', 'chunk', 'depth', 'abc_dropout', 'score_every', 'score_window', 'lokr_dim', 'lokr_factor'],
  });
  for (const adapter_type of ['lora', 'dora'] as const) {
    expect(flashRecordingSettings({ ...stale, target: 'dit', adapter_type }, 1))
      .toStrictEqual(flashRecordingSettings({ ...dit, window: 512, adapter_type }, 1));
  }
  expect(flashRecordingSettings({ ...lm, accum: NaN }, 1)).toStrictEqual(flashRecordingSettings(lm, 1));
});

test('uses filtered track count and preserves whitespace, false and zero', () => {
  const draft = { ...lm, caption_filter: '  голос ', holdout: 1, seed: 0, score_every: 0, abc_dropout: 0 };
  expect(flashRecordingSettings(draft, 1)).toEqual({ ok: false, fields: ['holdout'] });
  expect(flashRecordingSettings(draft, 2)).toMatchObject({
    ok: true, settings: { caption_filter: '  голос ', holdout: 1, seed: 0, score_every: 0, abc_dropout: 0, soft: false },
  });
});

const max = 2147483647;
test.each([lm, dit])('$target sends only a valid pause before the last step', draft => {
  const { pause_at, ...old } = draft;
  expect(pause_at).toBe(0);
  const defaults = flashRecordingSettings(old, 1);
  expect(defaults).toStrictEqual(flashRecordingSettings(draft, 1));
  if (!defaults.ok) throw new Error('Invalid defaults');
  expect(defaults.settings).not.toHaveProperty('pause_at');
  for (const value of [1, draft.steps - 1]) {
    expect(flashRecordingSettings({ ...draft, pause_at: value }, 1))
      .toStrictEqual({ ok: true, settings: { ...defaults.settings, pause_at: value } });
  }
  for (const value of [-1, 1.5, NaN, Infinity, draft.steps, draft.steps + 1, null as never]) {
    expect(flashRecordingSettings({ ...draft, pause_at: value }, 1))
      .toEqual({ ok: false, fields: ['pause_at'] });
  }
  expect(flashRecordingSettings({ ...draft, steps: max }, 1).ok).toBe(true);
  expect(flashRecordingSettings({ ...draft, steps: max, pause_at: 1 }, 1))
    .toEqual({ ok: false, fields: ['steps'] });
  expect(flashRecordingSettings({ ...draft, steps: max - 1, pause_at: max - 2 }, 1).ok).toBe(true);
});

test('only scheduled pauses on Flash recordings keep an unreached goal among cancelled runs', () => {
  const flash_settings = { profile: 'flash', source: 'recordings', settings: { target: 'lm' } } as const;
  const run = {
    status: 'cancelled', code: 'flash_paused', engine: 'hotstep', flash_settings,
    recipe: { steps: 2000, save_every: 250 },
  } as const;
  expect(continueTarget(run, 750)).toBe(2000);
  expect(continueTarget(run, 2000)).toBe(3000);
  expect(continueTarget(run, 2100)).toBe(3100);
  for (const change of [
    { status: 'done' }, { code: null }, { code: 'cancelled' }, { engine: 'other' },
    { flash_settings: undefined }, { flash_settings: { ...flash_settings, source: 'prompts' } },
    { flash_settings: { profile: 'flash', settings: flash_settings.settings } },
  ] as const) {
    expect(continueTarget({ ...run, ...change }, 750)).toBe(1750);
  }
});

test.each([0, -1, 1.5, NaN, Infinity, max + 1])('invalid track count %s', tracks => {
  expect(flashRecordingSettings(dit, tracks)).toEqual({ ok: false, fields: ['tracks'] });
});

test.each([
  ['rank', 1, max], ['steps', 1, max], ['save_every', 1, max], ['warmup', 0, max],
  ['stats_every', 0, max], ['seed', 0, 4294967295], ['window', 2, max],
  ['chunk', 1, max], ['depth', 1, 3], ['score_window', 2, max], ['score_every', 2, max],
  ['accum', 1, max], ['lokr_dim', 0, 65536], ['lokr_factor', 1, 65536],
] as const)('integer bounds for %s', (field, min, limit) => {
  const draft = field === 'accum' ? dit : { ...lokr, lokr_dim: 32 };
  for (const value of [min, limit]) {
    expect(flashRecordingSettings({ ...draft, [field]: value }, 1).ok).toBe(true);
  }
  for (const value of [min - 1, limit + 1, min + 0.5, NaN, Infinity, '2']) {
    expect(flashRecordingSettings({ ...draft, [field]: value }, 1)).toEqual({ ok: false, fields: [field] });
  }
});

test('target and adapter exceptions', () => {
  expect(flashRecordingSettings({ ...dit, window: 7 }, 1)).toEqual({ ok: false, fields: ['window'] });
  expect(flashRecordingSettings({ ...lokr, target: 'dit', window: 8, lokr_factor: -1 }, 1).ok).toBe(true);
  expect(flashRecordingSettings({ ...lokr, lokr_factor: -2 }, 1).ok).toBe(false);
  expect(flashRecordingSettings({ ...lm, abc_dropout: 1 }, 1).ok).toBe(true);
  for (const value of [NaN, -1, 1.1]) {
    expect(flashRecordingSettings({ ...lm, abc_dropout: value }, 1).ok).toBe(false);
    expect(flashRecordingSettings({ ...lm, holdout: value }, 3).ok).toBe(false);
  }
});

test('invalid runtime types and NUL do not get replaced with defaults', () => {
  expect(flashRecordingSettings({ ...dit, plan_lm: 1 as never, no_bass_patch: null as never }, 1))
    .toEqual({ ok: false, fields: ['plan_lm', 'no_bass_patch'] });
  expect(flashRecordingSettings({ ...lm, target: 'other' as never, adapter_type: null as never }, 1))
    .toEqual({ ok: false, fields: ['target', 'adapter_type'] });
  expect(flashRecordingSettings({ ...lm, caption_filter: 'a\0b', soft: 0 as never }, 1))
    .toEqual({ ok: false, fields: ['caption_filter', 'soft'] });
});

test.each(['lr', 'alpha', 'wd'])('float32 range for %s', field => {
  for (const value of [-1, NaN, Infinity, Number.MAX_VALUE, Number.MIN_VALUE, '1']) {
    expect(flashRecordingSettings({ ...lm, [field]: value }, 1)).toEqual({ ok: false, fields: [field] });
  }
  expect(flashRecordingSettings({ ...lm, [field]: 0 }, 1).ok).toBe(field === 'wd');
  expect(flashRecordingSettings({ ...lm, [field]: 2 ** -149 }, 1).ok).toBe(true);
});

const limits = { max_seconds: 120, frames_per_second: 10, dit_min_frames: 8 };
const recording: DatasetItem = Object.freeze({
  id: '1', title: 'River', artist: 'Singer', lyrics_source: '', style: 'slow Folk song',
  lyrics: 'By the river', instrumental: false, file: 'River.WaV', seconds: 51.2,
  source: 'River.mp3', lyrics_state: 'done', style_state: 'done',
} as const);

test('LM counts exact caption matches and sums floored lengths before holdout in dataset order', () => {
  const items = [
    recording,
    { ...recording, id: '2', style: 'slow folk song', seconds: NaN },
    { ...recording, id: '3', style: 'Folk song', seconds: 0 },
    { ...recording, id: '4', seconds: 60.19 },
    { ...recording, id: '5', seconds: limits.max_seconds },
  ];
  const draft = { ...lm, caption_filter: ' Folk ' };
  expect(flashRecordingDataset(items, limits, draft)).toEqual({ tracks: 3, tokens: 2313, invalid: null });
  expect(flashRecordingDataset(items, limits, { ...draft, holdout: 1 }))
    .toEqual({ tracks: 3, tokens: 1113, invalid: null });
  expect(flashRecordingDataset(items, limits, { ...draft, caption_filter: 'rock' }))
    .toEqual({ tracks: 0, tokens: 0, invalid: null });
});

test.each([-1, 0.5, NaN, 1, 2])('invalid holdout %s leaves no token budget', holdout => {
  expect(flashRecordingDataset([recording], limits, { ...lm, holdout }))
    .toEqual({ tracks: 1, tokens: 0, invalid: null });
});

test('reports the first invalid recording even in holdout and counts all matches', () => {
  const blank = { ...recording, id: '2', lyrics: ' \n ' };
  const items = [recording, blank, { ...recording, id: '3', seconds: -1 }];
  const result = flashRecordingDataset(items, limits, { ...lm, holdout: 2 });
  expect(result).toEqual({ tracks: 3, tokens: 0, invalid: blank });
  expect(result.invalid).toBe(blank);
  expect(flashRecordingDataset([{ ...blank, instrumental: true }], limits, lm))
    .toEqual({ tracks: 1, tokens: 512, invalid: null });
});

test.each([NaN, Infinity, -1, 0, 51.199, 120.001])('rejects LM duration %s without clipping', seconds => {
  const item = { ...recording, seconds };
  expect(flashRecordingDataset([item], limits, lm)).toEqual({ tracks: 1, tokens: 0, invalid: item });
});

test('DiT uses its own frame minimum, ignores LM holdout and never budgets tokens', () => {
  const item = { ...recording, seconds: 0.8 };
  expect(flashRecordingDataset([item], limits, { ...dit, holdout: 1 }))
    .toEqual({ tracks: 1, tokens: 0, invalid: null });
  const short = { ...item, seconds: 0.799 };
  expect(flashRecordingDataset([short], limits, dit).invalid).toBe(short);
  const blank = { ...recording, style: ' \t ', instrumental: true };
  expect(flashRecordingDataset([blank], limits, dit).invalid).toBe(blank);
});

test.each(['', '.wav', 'song.mp3', 'x.wav.txt', 'a/b.wav', 'a\\b.wav', 'c:x.wav', 'a\0b.wav'])(
  'rejects invalid recording name %s', file => {
    const item = { ...recording, file };
    expect(flashRecordingDataset([item], limits, lm).invalid).toBe(item);
  },
);

test('LM presets use current budget and leave unrelated settings intact', () => {
  const draft = Object.freeze({ ...lokr, window: 256, score_every: 2, lr: 0.001, plan_lm: true, plan_depth: 3 });
  expect(applyFlashRecordingPreset(draft, 'fast', 25600)).toEqual({ ...draft, steps: 1000, save_every: 250 });
  expect(applyFlashRecordingPreset(draft, 'balanced', 0)).toEqual(draft);
  expect(applyFlashRecordingPreset(draft, 'hot-approved', 0)).toEqual({
    ...draft, rank: 64, alpha: 64, steps: 2000, save_every: 200,
  });
  expect(applyFlashRecordingPreset(draft, 'base', 0)).toMatchObject({ window: 512, lr: 0.00008, score_every: 2 });
  const switched = Object.freeze({ ...draft, target: 'dit' as const });
  for (const id of ['base', 'hot-approved', 'fast', 'balanced', 'thorough'] as const) {
    expect(applyFlashRecordingPreset(switched, id, 25600)).toEqual(switched);
  }
});
