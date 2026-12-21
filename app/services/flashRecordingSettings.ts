import { flashPresetEdits, type FlashPresetId } from './flashTrainingPresets';
import type { DatasetItem, TrainingState } from './training';

type Target = 'lm' | 'dit';
type Adapter = 'lora' | 'dora' | 'lokr';

export interface FlashRecordingDraft {
  target: Target;
  adapter_type: Adapter;
  rank: number;
  alpha: number;
  lr: number;
  wd: number;
  steps: number;
  save_every: number;
  pause_at?: number;
  warmup: number;
  window: number;
  seed: number;
  stats_every: number;
  caption_filter: string;
  plan_lm?: boolean;
  plan_depth?: number;
  no_bass_patch?: boolean;
  holdout: number;
  chunk: number;
  depth: number;
  soft: boolean;
  abc_dropout: number;
  score_every: number;
  score_window: number;
  accum: number;
  lokr_dim: number;
  lokr_factor: number;
}

export function defaultsForFlashRecordings(target: Target): FlashRecordingDraft {
  return {
    target, adapter_type: 'lora', rank: 16, alpha: 16, lr: 0.0001, wd: 0,
    steps: 2000, save_every: 250, pause_at: 0, warmup: 50, window: target === 'lm' ? 512 : 768,
    seed: 1, stats_every: 0, caption_filter: '',
    plan_lm: false, plan_depth: 2, no_bass_patch: false,
    holdout: 0, chunk: 1024, depth: 2, soft: false, abc_dropout: 0.5,
    score_every: 5, score_window: 256, accum: 1, lokr_dim: 0, lokr_factor: 8,
  };
}

export function applyFlashRecordingPreset(
  draft: FlashRecordingDraft, id: FlashPresetId, tokens: number,
): FlashRecordingDraft {
  if (draft.target !== 'lm') return draft;
  return { ...draft, ...flashPresetEdits(id, tokens, draft.window, draft.score_every) };
}

function integer(value: number, min = 0, max = 2147483647): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function positiveFloat(value: number): boolean {
  return Number.isFinite(value) && Math.fround(value) > 0 && Number.isFinite(Math.fround(value));
}

export function flashRecordingDataset(
  items: DatasetItem[], limits: NonNullable<TrainingState['flash_limits']>, draft: FlashRecordingDraft,
): { tracks: number; tokens: number; invalid: DatasetItem | null } {
  const selected = items.filter(item => item.style.includes(draft.caption_filter));
  const tracks = selected.length;
  const minimum = draft.target === 'lm' ? draft.window : limits.dit_min_frames;
  const trainingTracks = draft.target === 'lm' && integer(draft.holdout) && draft.holdout < tracks
    ? tracks - draft.holdout : 0;
  let tokens = 0;
  for (const [index, item] of selected.entries()) {
    const frames = Math.floor(item.seconds * limits.frames_per_second);
    if (!item.style.trim() || (!item.instrumental && !item.lyrics.trim())
      || !Number.isFinite(item.seconds) || item.seconds <= 0 || item.seconds > limits.max_seconds
      || !(frames >= minimum) || !/^[^/\\:\0]+\.wav$/i.test(item.file)) {
      return { tracks, tokens: 0, invalid: item };
    }
    if (index < trainingTracks) tokens += frames;
  }
  return { tracks, tokens, invalid: null };
}

export function flashRecordingSettings(draft: FlashRecordingDraft, tracks: number) {
  const {
    target, adapter_type, rank, alpha, lr, wd, steps, save_every, pause_at = 0, warmup, window,
    seed, stats_every, caption_filter, holdout, chunk, depth, soft, abc_dropout,
    score_every, score_window, accum, lokr_dim, lokr_factor,
    plan_lm = false, plan_depth = 2, no_bass_patch = false,
  } = draft;
  const fields: string[] = [];
  if (target !== 'lm' && target !== 'dit') fields.push('target');
  if (adapter_type !== 'lora' && adapter_type !== 'dora' && adapter_type !== 'lokr') fields.push('adapter_type');
  if (!integer(tracks, 1)) fields.push('tracks');
  const rankIsLokrDimension = adapter_type === 'lokr' && lokr_dim === 0;
  if (!integer(rank, 1, rankIsLokrDimension ? 65536 : 2147483647)) fields.push('rank');
  if (!positiveFloat(alpha)) fields.push('alpha');
  if (!positiveFloat(lr)) fields.push('lr');
  if (wd !== 0 && !positiveFloat(wd)) fields.push('wd');
  if (!integer(steps, 1, pause_at > 0 ? 2147483646 : 2147483647)) fields.push('steps');
  if (!integer(save_every, 1)) fields.push('save_every');
  if (!integer(pause_at) || (pause_at > 0 && pause_at >= steps)) fields.push('pause_at');
  if (!integer(warmup)) fields.push('warmup');
  if (!integer(window, target === 'lm' ? 2 : 8)) fields.push('window');
  if (!integer(seed, 0, 4294967295)) fields.push('seed');
  if (!integer(stats_every)) fields.push('stats_every');
  if (typeof caption_filter !== 'string' || caption_filter.includes('\0')) fields.push('caption_filter');

  if (typeof plan_lm !== 'boolean') fields.push('plan_lm');
  if (plan_lm === true && !integer(plan_depth, 1, 3)) fields.push('plan_depth');
  if (target === 'dit' && typeof no_bass_patch !== 'boolean') fields.push('no_bass_patch');

  if (target === 'lm') {
    if (!integer(holdout) || (integer(tracks, 1) && holdout >= tracks)) fields.push('holdout');
    if (!integer(chunk, 1)) fields.push('chunk');
    if (!integer(depth, 1, 3)) fields.push('depth');
    if (typeof soft !== 'boolean') fields.push('soft');
    if (!Number.isFinite(abc_dropout) || abc_dropout < 0 || abc_dropout > 1) fields.push('abc_dropout');
    if (score_every !== 0 && !integer(score_every, 2)) fields.push('score_every');
    if (!integer(score_window, 2)) fields.push('score_window');
  } else if (target === 'dit' && !integer(accum, 1)) {
    fields.push('accum');
  }
  if (adapter_type === 'lokr') {
    if (!integer(lokr_dim, 0, 65536)) fields.push('lokr_dim');
    if (lokr_factor !== -1 && !integer(lokr_factor, 1, 65536)) fields.push('lokr_factor');
  }
  if (fields.length) return { ok: false as const, fields };

  const recipe = target === 'lm'
    ? { target, holdout, chunk, depth, soft, abc_dropout, score_every, score_window } as const
    : { target, accum, ...(no_bass_patch ? { no_bass_patch } : {}) } as const;
  const adapter = adapter_type === 'lokr'
    ? { adapter_type, lokr_dim, lokr_factor } as const
    : { adapter_type } as const;
  const settings = {
    ...recipe, ...adapter, rank, alpha, lr, wd, steps, save_every, warmup, window,
    seed, stats_every, caption_filter,
    ...(pause_at > 0 ? { pause_at } : {}),
    ...(plan_lm ? { plan_lm, plan_depth } : {}),
  };
  return { ok: true as const, settings };
}
