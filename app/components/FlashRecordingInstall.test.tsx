import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flashRecordingWords } from '../i18n/flashRecordingWords';
import { formatSize } from '../services/fileSize';
import type { FlashRecordingTarget, TrainingState } from '../services/training';
import { FlashRecordingInstall } from './FlashRecordingInstall';

const words = flashRecordingWords.en;
const downloading = { downloaded_bytes: 2048, total_bytes: 8192, done: false };
const recordings = {
  lm: { ready: false, missing_bytes: 4096 },
  dit: { ready: false, missing_bytes: 16384 },
};
const limits = { max_seconds: 60, frames_per_second: 25, dit_min_frames: 8, recordings };
const state: TrainingState = {
  pack: [], pack_ready: true, separator_ready: true, recipe_defaults: {}, recipe_fields: [],
  min_vram_gb: 8, card_trains: true, item_style: 'style', download: downloading,
  prepare: null, datasets: [], runs: [], active: null, flash_trainer_ready: true, flash_limits: limits,
};
const request = vi.fn<typeof fetch>();
const refresh = vi.fn<() => void | Promise<void>>();
const failed = vi.fn();
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;

const render = (target: FlashRecordingTarget, changes: Partial<TrainingState> = {}, busy = false) => act(async () => {
  root.render(<FlashRecordingInstall state={{ ...state, ...changes }} target={target} language="en"
    busy={busy} primary="primary" onRefresh={refresh} onError={failed} />);
});
const button = () => host.querySelector('button')!;
const click = () => act(async () => button().click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('requires a recording entry for the selected target even on a prompt-ready installation', async () => {
  await render('lm', { flash_limits: undefined });
  expect(host.textContent).toBe(words.missing);
  await render('dit', { flash_limits: { ...limits, recordings: { lm: recordings.lm } } });
  expect(host.textContent).toBe(words.missing);
  expect(button()).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it.each(['lm', 'dit'] as const)('installs only %s on explicit click and locks through refresh', async target => {
  let finish!: () => void;
  refresh.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  request.mockResolvedValueOnce(Response.json({ started: true }));
  await render(target, {}, true);
  expect(button().disabled).toBe(true);
  await click();
  await render(target);
  expect(request).not.toHaveBeenCalled();
  expect(button().type).toBe('button');
  expect(button().className).toBe('primary');
  expect(button().textContent).toContain(words.install);
  expect(button().textContent).toContain(target === 'lm' ? 'LM' : 'DiT');
  expect(button().textContent).toContain(formatSize(recordings[target].missing_bytes, 'en'));
  await act(async () => { button().click(); button().click(); });
  expect(button().disabled).toBe(true);
  await click();
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('/v1/training/hotstep-flash/install?recordings=' + target, { method: 'POST' });
  expect(refresh).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(button().disabled).toBe(false);
});

it('cancels only the recording download even when busy and the selected target is ready', async () => {
  request.mockResolvedValueOnce(Response.json({ cancelled: true }));
  const ready = { ...limits, recordings: { dit: { ready: true, missing_bytes: 0 } } };
  await render('dit', { flash_limits: ready, flash_recording_download: downloading }, true);
  expect(host.textContent).toContain(words.downloading);
  expect(host.textContent).toContain(formatSize(2048, 'en') + ' / ' + formatSize(8192, 'en'));
  expect(host.textContent).not.toMatch(/LM|DiT/);
  await render('lm', { flash_recording_download: { ...downloading, total_bytes: 0 } }, true);
  expect(host.textContent).not.toContain('/');
  expect(button().type).toBe('button');
  expect(button().textContent).toBe(words.cancel);
  await click();
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('/v1/training/pack/cancel?recordings=true', { method: 'POST' });
  expect(refresh).toHaveBeenCalledOnce();
  await render('lm', { flash_recording_download: { ...downloading, done: true, error: 'cancelled' } });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button().textContent).toContain(words.install);
});

it.each([200, 409])('keeps cancellation locked but ignores its late HTTP %i response after switching targets', async status => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const active = { flash_recording_download: downloading };
  await render('lm', active);
  await click();
  await render('dit', active);
  expect(button().textContent).toBe(words.cancel);
  expect(button().disabled).toBe(true);
  await click();
  expect(request).toHaveBeenCalledOnce();

  const body = status === 200 ? { cancelled: true } : { error: 'Busy' };
  await act(async () => finish(Response.json(body, { status })));
  expect(refresh).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
});

it('shows download failures, permits retry after HTTP failure and hides old errors when ready', async () => {
  const completed = { ...downloading, done: true, error: 'Disk full' };
  await render('lm', { flash_recording_download: completed });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Disk full');
  request.mockResolvedValueOnce(Response.json({ error: 'Busy' }, { status: 409 }));
  await click();
  expect(failed).toHaveBeenCalledWith('Busy');
  expect(button().disabled).toBe(false);
  request.mockResolvedValueOnce(Response.json({ started: true }));
  await click();
  expect(request).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
  await render('lm', {
    flash_trainer_ready: false, flash_recording_download: completed,
    flash_limits: { ...limits, recordings: { lm: { ready: true, missing_bytes: 0 } } },
  });
  expect(host.childElementCount).toBe(0);
});

it('keeps the original installation locked across LM → DiT → LM until its request settles', async () => {
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render('lm');
  await click();
  await render('dit');
  expect(button().disabled).toBe(false);
  await render('lm');
  expect(button().disabled).toBe(true);
  await click();
  expect(request).toHaveBeenCalledOnce();

  await act(async () => finish(Response.json({ error: 'Old error' }, { status: 409 })));
  expect(failed).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
  request.mockResolvedValueOnce(Response.json({ started: true }));
  await click();
  expect(request).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledOnce();
});

it('resets on target change without letting stale responses unlock another action or notify after unmount', async () => {
  let first!: (response: Response) => void;
  let second!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { first = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { second = resolve; }));
  await render('lm');
  await click();
  expect(button().disabled).toBe(true);
  await render('dit');
  expect(button().disabled).toBe(false);
  await click();
  await act(async () => first(Response.json({ error: 'Old error' }, { status: 400 })));
  expect(button().disabled).toBe(true);
  await act(async () => root.render(null));
  await act(async () => second(Response.json({ started: true })));
  expect(request).toHaveBeenCalledTimes(2);
  expect(failed).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
