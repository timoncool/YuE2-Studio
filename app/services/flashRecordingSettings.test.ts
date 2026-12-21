import { expect, test } from 'vitest';
import {
  applyFlashRecordingPreset, defaultsForFlashRecordings, flashRecordingSettings,
} from './flashRecordingSettings';

const lm = defaultsForFlashRecordings('lm');
const dit = defaultsForFlashRecordings('dit');
const lokr = { ...lm, adapter_type: 'lokr' } as const;

for (const target of ['lm', 'dit'] as const) {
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
test.each([0, -1, 1.5, NaN, Infinity, max + 1])('invalid track count %s', tracks => {
  expect(flashRecordingSettings(dit, tracks)).toEqual({ ok: false, fields: ['tracks'] });
});

test.each([
  ['rank', 1, max], ['steps', 1, max], ['save_every', 1, max], ['warmup', 0, max],
  ['stats_every', 0, max], ['seed', 0, Number.MAX_SAFE_INTEGER], ['window', 2, max],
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

test('LM presets use current budget and leave unrelated settings intact', () => {
  const draft = Object.freeze({ ...lokr, window: 256, score_every: 2, lr: 0.001 });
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
