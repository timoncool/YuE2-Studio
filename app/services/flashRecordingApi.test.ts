import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelFlashRecordings, continueRun, installFlashRecordings, startFlashRecordings, startFlashTraining,
  type Dataset, type FlashRecordingSettings,
} from './training';

const dataset: Dataset = {
  id: 'tracks', name: 'Studio takes', trigger: 'private', created_at: '2026-12-20',
  items: [{
    id: 'take', title: 'Demo', artist: 'Artist', lyrics_source: '', style: '', lyrics: 'private lyrics',
    instrumental: false, file: 'take.wav', seconds: 60, source: 'local', lyrics_state: 'done', style_state: 'done',
    flash_meta: { language: 'en', bpm: 90, keyscale: 'C', timesignature: '4/4', abc: 'ABC' },
  }],
};
const settingsByTarget: FlashRecordingSettings[] = [
  { target: 'lm', soft: false, seed: 0, window: null, caption_filter: '', abc_dropout: 0, adapter_type: 'lora' },
  { target: 'dit', soft: false, wd: 0, window: 64, adapter_type: 'lokr', lokr_dim: 8, lokr_factor: 2 },
];
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', request);
});

afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
});

function expectPost(url: string, body?: unknown) {
  expect(request).toHaveBeenCalledTimes(1);
  const [path, init] = request.mock.calls[0];
  expect(path).toBe(url);
  expect(init?.method).toBe('POST');
  if (body === undefined) {
    expect(init?.body).toBeUndefined();
  } else {
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toStrictEqual(body);
  }
}

describe('Flash recording requests', () => {
  it.each(['lm', 'dit'] as const)('installs only the %s recording pack', async target => {
    request.mockResolvedValueOnce(Response.json({ started: true }));
    await expect(installFlashRecordings(target)).resolves.toEqual({ started: true });
    expectPost(`/v1/training/hotstep-flash/install?recordings=${target}`);
  });

  it('cancels only the recording download', async () => {
    request.mockResolvedValueOnce(Response.json({ cancelled: false }));
    await expect(cancelFlashRecordings()).resolves.toEqual({ cancelled: false });
    expectPost('/v1/training/pack/cancel?recordings=true');
  });

  it.each(settingsByTarget)('starts $target without sending tracks or metadata', async settings => {
    const run = { id: 'run', flash_settings: { profile: 'custom', source: 'recordings', settings: { ...settings } } };
    request.mockResolvedValueOnce(Response.json(run));
    await expect(startFlashRecordings(dataset, 'custom', settings)).resolves.toEqual(run);
    expectPost('/v1/training/hotstep-flash', {
      dataset_id: 'tracks', name: 'Studio takes', flash: run.flash_settings, generate_from_prompts: false,
    });
  });

  it.each([
    { action: 'install', send: () => installFlashRecordings('lm') },
    { action: 'cancel', send: cancelFlashRecordings },
    { action: 'start', send: () => startFlashRecordings(dataset, 'custom', { target: 'dit' }) },
  ])('propagates the $action error code without retrying', async ({ send }) => {
    request.mockResolvedValueOnce(Response.json({ error: 'Busy', code: 'busy' }, { status: 409 }));
    await expect(send()).rejects.toMatchObject({ message: 'Busy', code: 'busy' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps the original prompt request without a source field', async () => {
    request.mockResolvedValueOnce(Response.json({ id: 'prompt' }));
    await startFlashTraining(dataset, 'custom', { target: 'lm', steps: 10 }, true);
    expectPost('/v1/training/hotstep-flash', {
      dataset_id: 'tracks', name: 'Studio takes', generate_from_prompts: true,
      flash: { profile: 'custom', settings: { target: 'lm', steps: 10 } },
    });
  });

  it('continues on the shared run endpoint', async () => {
    request.mockResolvedValueOnce(Response.json({ id: 'run' }));
    await continueRun('run', 500);
    expectPost('/v1/training/runs/run/continue', { steps: 500 });
  });
});
