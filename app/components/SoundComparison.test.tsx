import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { soundWords } from '../i18n/soundAnalysis';
import { soundComparisonWords } from '../i18n/soundComparison';
import type { NativeLibrarySong } from '../types';
import { fetchSoundReport, type Report } from './SoundAnalysis';
import { SoundComparison } from './SoundComparison';

vi.mock('./SoundAnalysis', () => ({ fetchSoundReport: vi.fn() }));
vi.mock('./SoundComparisonPlot', () => ({
  SoundComparisonPlot: ({ rows }: { rows: { id: string; report: Report }[] }) =>
    <output data-testid="plot">{rows.map(row => `${row.id}:${row.report.rich}`).join(', ')}</output>,
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const w = soundComparisonWords.en;
const request = vi.mocked(fetchSoundReport);
const track = (id: string, title: string): NativeLibrarySong => ({
  id, title, audio_path: `${id}.wav`, caption: '', lyrics: '', engine_id: '', created_at: '2026-12-15',
});
const first = track('first', 'Northern Wind');
const second = track('second', 'Southern Wind');
const third = track('third', 'Nocturne');
const versioned = {
  ...second, audio_path: 'master.wav',
  metadata: { active_version: 'master-1', original_audio_path: second.audio_path,
    audio_versions: [{ id: 'master-1', label: 'Master', file: 'master.wav' }] },
};
const report = (rich: number): Report => ({
  version: 'Flash-Sound/1.0', masterVersion: 'Flash-Master/2.0', mixlens: 'mixlens', ffmpeg: 'ffmpeg',
  calibratedBuild: true, rich, quality: 75, fullness: 60, motion: 70, treble: 80, space: 50,
  master: { dynamics: 80, peaks: 75, stereo: 70, tone: 75 },
  hz: 48000, lufs: -14, tp: -1, flat: 0, overs: 0,
  info: { balance: 0, negative: 0, bass: 1, sub30: -25, presDb: -1, topDb: -2 },
  m: {}, ranges: {}, ms: { width: [], quietHigh: null, highDelta: null }, bands: [],
  cues: { dense: null, loud: null, peak: null, flat: null, phase: null, bright: null, texture: null },
});

let host: HTMLDivElement;
let root: Root;
const mount = async (songs = [first, second, third], songId = first.id) => {
  await act(async () => root.render(<I18nProvider><SoundComparison songs={songs} songId={songId} /></I18nProvider>));
};
const button = (name: string) => Array.from(host.querySelectorAll('button')).find(el =>
  (el.getAttribute('aria-label') ?? el.textContent?.trim()) === name)!;
const checkbox = (song: NativeLibrarySong) => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
  .find(el => el.closest('label')?.textContent?.trim() === song.title)!;
const click = async (element: HTMLElement) => { await act(async () => element.click()); };
const plot = () => host.querySelector('[data-testid="plot"]')?.textContent;
const calls = () => request.mock.calls.map(([id, version]) => [id, version]);
const searchFor = async (value: string) => {
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setInputValue.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const deferredReport = () => {
  let resolve!: (report: Report) => void;
  request.mockImplementationOnce(() => new Promise<Report>(finish => { resolve = finish; }));
  return async (rich: number) => { await act(async () => resolve(report(rich))); };
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  localStorage.setItem('language', 'en');
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
  request.mockReset();
});

describe('SoundComparison', () => {
  it('finds library tracks and adds the current track once, then measures two selections in order', async () => {
    const finishFirst = deferredReport();
    request.mockResolvedValueOnce(report(62));
    await mount([first, versioned, third, first, { ...track('missing', 'Missing'), audio_path: null }]);
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
    expect(button(w.compare).disabled).toBe(true);
    await click(button(w.addCurrent));
    expect(checkbox(first).checked).toBe(true);
    expect(button(w.addCurrent).disabled).toBe(true);
    expect(button(w.compare).disabled).toBe(true);
    await searchFor(' SOUTHERN ');
    expect(host.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    await click(checkbox(second));
    expect(request).not.toHaveBeenCalled();
    await click(button(w.compare));
    expect(calls()).toEqual([['first', 'original']]);
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toContain('Northern Wind · 1/2');
    await finishFirst(53);
    expect(calls()).toEqual([['first', 'original'], ['second', 'master-1']]);
    expect(plot()).toBe('first:53, second:62');
  });

  it('cancels the current request and the rest of the queue, resuming without remeasuring completed tracks', async () => {
    request.mockResolvedValueOnce(report(53));
    const finishCancelled = deferredReport();
    request.mockResolvedValueOnce(report(63)).mockResolvedValueOnce(report(73));
    await mount();
    await click(button(w.addCurrent));
    await click(checkbox(second));
    await click(checkbox(third));
    await click(button(w.compare));
    expect(calls()).toEqual([['first', 'original'], ['second', 'original']]);
    await click(button('Cancel'));
    expect(request.mock.calls[1][2].aborted).toBe(true);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(plot()).toBe('first:53');
    await click(button(w.compare));
    await finishCancelled(93);
    expect(calls()).toEqual([
      ['first', 'original'], ['second', 'original'], ['second', 'original'], ['third', 'original'],
    ]);
    expect(plot()).toBe('first:53, second:63, third:73');
  });

  it('cancels an obsolete queue when a track is replaced and does not admit its late report', async () => {
    request.mockResolvedValueOnce(report(53));
    const finishRemoved = deferredReport();
    request.mockResolvedValueOnce(report(73));
    await mount();
    await click(checkbox(first));
    await click(checkbox(second));
    await click(button(w.compare));
    await click(button(`${w.remove}: ${second.title}`));
    expect(checkbox(second).checked).toBe(false);
    expect(request.mock.calls[1][2].aborted).toBe(true);
    expect(plot()).toBeUndefined();
    await mount([first, second, third], third.id);
    await click(button(w.addCurrent));
    await click(button(w.compare));
    await finishRemoved(92);
    expect(calls()).toEqual([['first', 'original'], ['second', 'original'], ['third', 'original']]);
    expect(plot()).toBe('first:53, third:73');
  });

  it('drops reports when the active or explicitly chosen audio version changes', async () => {
    request.mockResolvedValueOnce(report(53)).mockResolvedValueOnce(report(63))
      .mockResolvedValueOnce(report(67)).mockResolvedValueOnce(report(65));
    await mount([first, versioned]);
    await click(checkbox(first));
    await click(checkbox(second));
    await click(button(w.compare));
    expect(plot()).toBe('first:53, second:63');

    const changed = { ...versioned, audio_path: 'master2.wav', metadata: { ...versioned.metadata,
      active_version: 'master-2', audio_versions: [...versioned.metadata.audio_versions,
        { id: 'master-2', label: 'Second master', file: 'master2.wav' }] } };
    await mount([first, changed]);
    expect(plot()).toBe('first:53');
    await click(button(w.compare));
    expect(plot()).toBe('first:53, second:67');

    const picker = host.querySelector<HTMLInputElement>(`[role="combobox"][aria-label="${w.version}: ${second.title}"]`)!;
    expect(picker.value).toBe(`${w.activeVersion} · Second master`);
    await click(picker);
    const list = document.getElementById(picker.getAttribute('aria-controls')!)!;
    const original = Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'))
      .find(option => option.textContent?.trim() === w.original)!;
    await click(original);
    expect(picker.value).toBe(w.original);
    expect(plot()).toBe('first:53');
    await click(button(w.compare));
    expect(calls()).toEqual([['first', 'original'], ['second', 'master-1'], ['second', 'master-2'], ['second', 'original']]);
    expect(plot()).toBe('first:53, second:65');
  });

  it('retains successful rows across a partial failure and retries only the failed recording', async () => {
    request.mockResolvedValueOnce(report(53))
      .mockRejectedValueOnce(Object.assign(new Error('Expected stereo'), { code: 'sound_format' }))
      .mockResolvedValueOnce(report(73)).mockResolvedValueOnce(report(63));
    await mount();
    await click(checkbox(first));
    await click(checkbox(second));
    await click(checkbox(third));
    await click(button(w.compare));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(soundWords.en.format);
    expect(plot()).toBe('first:53, third:73');
    await click(button(w.retry));
    expect(calls()).toEqual([
      ['first', 'original'], ['second', 'original'], ['third', 'original'], ['second', 'original'],
    ]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(plot()).toBe('first:53, second:63, third:73');
  });
});
