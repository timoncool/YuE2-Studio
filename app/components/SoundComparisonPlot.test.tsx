import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { soundWords } from '../i18n/soundAnalysis';
import { soundComparisonWords } from '../i18n/soundComparisonPlot';
import type { Language } from '../i18n/translations';
import type { Report } from './SoundAnalysis';
import { SoundComparisonPlot } from './SoundComparisonPlot';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const baseline: Report = {
  version: 'Flash-Sound/1.0', masterVersion: 'Flash-Master/2.0', mixlens: 'digest', ffmpeg: 'FFmpeg', calibratedBuild: true,
  rich: 42.0138888888889, quality: 81.5068493150685, fullness: 62, motion: 30, treble: 38, space: 44,
  master: { dynamics: 74, peaks: 94, stereo: 89, tone: 69 },
  hz: 48000, lufs: -12.3332536241974, tp: 0.435388553820068, overs: 0.333333333333333, flat: 0,
  info: { balance: 0, negative: 0, bass: 0.97, sub30: -28, presDb: -1, topDb: -1 },
  m: { effectiveBands: 2.25, texture: 0.35, high: -25.93, air: -39.09, highIqr: 7.88, lra: 9.16, mono: -0.52,
    plr: 12.77, psr: 8.61, rolloff: 8203.12, side: -9.89, centroid: 3521.07, flatness: 0.14 },
  ranges: {}, ms: { width: [], quietHigh: -26.01, highDelta: null }, bands: [],
  cues: { dense: null, loud: null, peak: null, flat: null, phase: null, bright: null, texture: null },
};

type Row = React.ComponentProps<typeof SoundComparisonPlot>['rows'][number];
const rows: Row[] = [
  { id: 'first', title: 'Original', report: baseline },
  { id: 'second', title: 'Alternative', report: { ...baseline, lufs: -16, tp: -0.7, rich: 20, quality: 50 } },
  { id: 'third', title: 'Quiet', report: { ...baseline, lufs: -24, tp: -2, rich: 5, quality: 20 } },
];

let root: Root;
let host: HTMLDivElement;

const render = (selectedRows: Row[] = rows) => act(async () => {
  root.render(<I18nProvider><SoundComparisonPlot rows={selectedRows} /></I18nProvider>);
});
const chart = (key: string) => host.querySelector<HTMLElement>(`[data-metric="${key}"]`);
const point = (key: string, id: string) => chart(key)?.querySelector<HTMLButtonElement>(`[data-point="${id}"]`);
const readout = (key: string) => chart(key)?.querySelector('[data-readout]')?.textContent;
const status = () => host.querySelector('[role="status"]')?.textContent;
const toggle = (index: number) => act(() => host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index].click());
const clickGroup = (name: string) => act(() => {
  [...host.querySelectorAll<HTMLButtonElement>('[role="group"] > button')].find(button => button.textContent === name)!.click();
});

beforeEach(() => {
  localStorage.setItem('language', 'en');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
});

describe('SoundComparisonPlot', () => {
  it('puts several tracks on one metric scale and selects the same track in all charts', async () => {
    await render();
    expect(point('loudness', 'third')?.style.left).toBe('0%');
    expect(point('loudness', 'first')?.style.left).toBe('100%');
    expect(parseFloat(point('loudness', 'second')!.style.left)).toBeCloseTo(68.57095, 4);
    expect(point('loudness', 'first')?.getAttribute('aria-label')).toContain('-12.3332536241974 LUFS');
    expect(point('loudness', 'first')?.getAttribute('aria-pressed')).toBe('true');
    expect(readout('loudness')).toBe('-12.3332536241974 LUFS');

    act(() => point('loudness', 'second')!.click());
    expect(readout('truePeak')).toBe('-0.7 dBTP');
    expect(point('truePeak', 'second')?.getAttribute('aria-pressed')).toBe('true');
    expect(point('truePeak', 'first')?.getAttribute('aria-pressed')).toBe('false');
    expect(status()).toBe('Selected track: Alternative');
    clickGroup('Spectrum and timbre');
    expect(point('centroid', 'second')?.getAttribute('aria-pressed')).toBe('true');
    expect(readout('variation')).toBe('0.35 bit');
  });

  it('gives coincident points distinct focus targets without changing their numeric positions', async () => {
    await render();
    const first = point('side', 'first')!;
    const second = point('side', 'second')!;
    const third = point('side', 'third')!;
    expect([first.style.left, second.style.left, third.style.left]).toEqual(['50%', '50%', '50%']);
    expect(new Set([first.parentElement, second.parentElement, third.parentElement]).size).toBe(3);
    expect(second.tabIndex).toBe(0);

    act(() => second.focus());
    expect(document.activeElement).toBe(second);
    expect(host.querySelector('[data-preview]')?.textContent).toBe('Preview:Alternative');
    expect(readout('loudness')).toBe('-16 LUFS');
    expect(status()).toBe('Selected track: Original');
    act(() => second.blur());
    expect(readout('loudness')).toBe('-12.3332536241974 LUFS');
    act(() => third.click());
    expect(status()).toBe('Selected track: Quiet');
  });

  it('keeps the scale when hiding an endpoint and recovers when all tracks are hidden', async () => {
    await render();
    const initialScale = chart('loudness')?.querySelector('[data-scale]')?.textContent;
    const alternativePosition = point('loudness', 'second')?.style.left;
    toggle(0);
    expect(point('loudness', 'first')).toBeNull();
    expect(point('loudness', 'second')?.style.left).toBe(alternativePosition);
    expect(chart('loudness')?.querySelector('[data-scale]')?.textContent).toBe(initialScale);
    expect(status()).toBe('Selected track: Alternative');
    expect(host.textContent).toContain('Visible tracks: 2 / 3');

    toggle(1);
    toggle(2);
    expect(chart('loudness')).toBeNull();
    expect(host.textContent).toContain(soundComparisonWords.en.hidden);
    toggle(2);
    expect(point('loudness', 'third')?.style.left).toBe('0%');
    expect(status()).toBe('Selected track: Quiet');
  });

  it('compares the existing indices on a fixed 0–100 scale only for the same calibration', async () => {
    const changed = { ...rows[1], report: { ...rows[1].report, masterVersion: 'Flash-Master/3.0' } };
    await render([rows[0], changed]);
    expect(chart('richness')).toBeNull();
    expect(chart('mastering')).toBeNull();
    expect(host.textContent).toContain(soundComparisonWords.en.indicesUnavailable);
    expect(point('loudness', 'second')).toBeTruthy();

    toggle(1);
    expect(host.textContent).toContain(soundWords.en.scope);
    expect(point('richness', 'first')?.style.left).toBe('42.0138888888889%');
    expect(readout('mastering')).toBe('81.5068493150685');
    expect(chart('richness')?.querySelector('[data-scale]')?.textContent).toBe('050100');
  });

  it('handles empty, incomplete and non-finite measurements without losing zeros or duplicate titles', async () => {
    await render([]);
    expect(host.textContent).toContain(soundComparisonWords.en.empty);
    const incomplete = { lufs: NaN, tp: 0, overs: Infinity, ms: { quietHigh: null } } as Report;
    await render([
      { id: 'a', title: 'Same', report: incomplete },
      { id: 'b', title: 'Same', report: { ...incomplete, lufs: -9 } },
      { id: 'c', title: ' ', report: {} as Report },
    ]);
    expect(point('loudness', 'a')).toBeNull();
    expect(point('loudness', 'b')?.getAttribute('aria-label')).toBe('Same (2) · Integrated loudness: -9 LUFS');
    expect(point('truePeak', 'a')?.getAttribute('aria-label')).toBe('Same (1) · True peak: 0 dBTP');
    expect(readout('loudness')).toBe('—');
    expect(host.textContent).toContain('Track 3');
    clickGroup('Stereo and dynamics');
    expect(chart('overs')?.textContent).toContain(soundComparisonWords.en.unavailable);
    expect(host.textContent).not.toMatch(/NaN|Infinity/);
  });

  it('scales extreme finite values and preserves close measurements even when tick labels would round together', async () => {
    await render([
      { ...rows[0], report: { ...baseline, lufs: -Number.MAX_VALUE, tp: 1 } },
      { ...rows[1], report: { ...baseline, lufs: 0, tp: 1 + Number.EPSILON } },
      { ...rows[2], report: { ...baseline, lufs: Number.MAX_VALUE, tp: 1 } },
    ]);
    expect(rows.map(row => point('loudness', row.id)?.style.left)).toEqual(['0%', '50%', '100%']);
    expect(point('truePeak', 'second')?.style.left).toBe('100%');
    expect(chart('truePeak')?.querySelector('[data-scale]')?.textContent).toContain('1.0000000000000002');
  });

  it.each(Object.keys(soundComparisonWords) as Language[])('uses the Studio language and number format (%s)', async language => {
    localStorage.setItem('language', language);
    await render();
    expect(host.textContent).toContain(soundComparisonWords[language].title);
    expect(host.textContent).toContain(soundWords[language].scope);
    const loudness = new Intl.NumberFormat(language, { maximumSignificantDigits: 21 }).format(baseline.lufs);
    expect(readout('loudness')).toBe(`${loudness} LUFS`);
  });
});
