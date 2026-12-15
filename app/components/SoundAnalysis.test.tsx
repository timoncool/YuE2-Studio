import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { soundWords } from '../i18n/soundAnalysis';
import { apiUrl } from '../services/apiBase';
import type { Song } from '../types';
import { SoundAnalysis } from './SoundAnalysis';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const song: Song = {
  id: 'take/1', title: 'First', createdAt: new Date(), style: '', lyrics: '', tags: [],
  coverUrl: '', duration: '1:12', audioUrl: '/v1/library/media/take%2F1',
};
const report = {
  version: 'Flash-Sound/1.0', masterVersion: 'Flash-Master/2.0', mixlens: 'digest', ffmpeg: 'FFmpeg',
  calibratedBuild: true, rich: 55.67, quality: 74.55, fullness: 33, motion: 94, treble: 84, space: 9,
  master: { dynamics: 100, peaks: 50, stereo: 82, tone: 66 },
  hz: 48000, lufs: -12.57, tp: 0.57, overs: 2, flat: 0,
  info: { balance: -1, negative: 3, bass: 0.9, sub30: -24, presDb: -1, topDb: -1 },
  ms: { width: [-9, -8, -5, -7, -8, -7], quietHigh: -27, highDelta: 4 },
  bands: [-2, -4, -12, -17, -23, -36],
  ranges: { centroid: [903.596, 7425] }, m: { centroid: 4147.2 },
  cues: { dense: 16, loud: 23, peak: 15.1, flat: null, phase: null, bright: 27, texture: 0 },
};

let root: Root;
let host: HTMLDivElement;
const cue = vi.fn();
const fetcher = vi.fn();
const mount = async (track: Song) => {
  await act(async () => root.render(<I18nProvider><SoundAnalysis song={track} onCue={cue} /></I18nProvider>));
};
const click = async (selector = 'button') => {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
};

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  localStorage.setItem('language', 'en');
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('language');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('sound analysis', () => {
  it.each([true, false])('measures an imported or generated recording only on request (imported: %s)', async fromPerson => {
    const track = { ...song, fromPerson };
    fetcher.mockResolvedValueOnce(Response.json(report));
    await mount(track);
    expect(fetcher).not.toHaveBeenCalled();
    await click();
    expect(fetcher).toHaveBeenCalledWith(
      apiUrl('/v1/library/songs/take%2F1/sound-analysis?audioVersion=original'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(host.textContent).toContain('55.67');
    expect(host.textContent).toContain('74.55');
    expect(host.textContent).toContain('0.57 dBTP');
    expect(host.textContent).toContain('903.596');
    expect(host.textContent).toContain('16000–20000');
    expect(host.textContent).not.toContain(soundWords.en.phase);
    await click('button[aria-label="Highest peak 0:15.1"]');
    expect(cue).toHaveBeenCalledWith(track, 15.1);
    await click('button[aria-label="Largest timbre change 0:00.0"]');
    expect(cue).toHaveBeenCalledWith(track, 0);
  });

  it('stops after one automatic retry if the installed FFmpeg still fails', async () => {
    const failure = () => Response.json({ code: 'sound_ffmpeg', error: 'broken' }, { status: 503 });
    fetcher.mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(Response.json({ installed: true, mixlens: true }))
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(Response.json(report));
    await mount(song);
    await click();
    expect(fetcher).toHaveBeenCalledTimes(3);
    await click();
    expect(host.textContent).toContain('55.67');
    await mount({ ...song, audioUrl: 'replacement.wav' });
    expect(host.textContent).not.toContain('55.67');
  });

  it('clears the old take and warns about different tool versions', async () => {
    fetcher.mockResolvedValueOnce(Response.json(report)).mockResolvedValueOnce(Response.json({ ...report, calibratedBuild: false }));
    await mount(song);
    await click();
    await mount({ ...song, activeVersion: 'v 1/2' });
    expect(host.textContent).not.toContain('55.67');
    await click();
    expect(fetcher.mock.calls[1][0]).toBe(apiUrl('/v1/library/songs/take%2F1/sound-analysis?audioVersion=v%201%2F2'));
    expect(host.textContent).toContain(soundWords.en.different);
  });

  it('cancels on version change and when requested; a stale response cannot replace the new take', async () => {
    let finish: (response: Response) => void;
    fetcher.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
    await mount(song);
    await click();
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    const first = fetcher.mock.calls[0][1].signal;
    await mount({ ...song, activeVersion: 'new' });
    expect(first.aborted).toBe(true);
    await act(async () => finish(Response.json(report)));
    expect(host.textContent).not.toContain('55.67');
    await click();
    await click();
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('asks before installing FFmpeg and retries the selected recording only after verification', async () => {
    const info = { bytes: 257736868, free: 1048576000, installed: false, mixlens: true };
    fetcher.mockResolvedValueOnce(Response.json({ code: 'sound_ffmpeg', error: 'missing' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(info))
      .mockResolvedValueOnce(Response.json({ started: true }))
      .mockResolvedValueOnce(Response.json({ ...info, installed: true }))
      .mockResolvedValueOnce(Response.json(report));
    await mount(song);
    await click();
    expect(host.textContent).toContain('Download FFmpeg');
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => Array.from(host.querySelectorAll('button')).find(el => el.textContent?.includes('Download FFmpeg'))!.click());
    expect(fetcher.mock.calls[2][1]?.method).toBe('POST');
    expect(fetcher.mock.calls[4][0]).toBe(fetcher.mock.calls[0][0]);
    expect(host.textContent).toContain('55.67');
  });

  it('explains missing native tools in the selected language without showing a fake score', async () => {
    localStorage.setItem('language', 'ru');
    fetcher.mockResolvedValueOnce(Response.json({ code: 'sound_tools', error: 'MixLens' }, { status: 503 }));
    await mount(song);
    await click();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(soundWords.ru.tools);
    expect(host.textContent).not.toContain('/ 100');
    fetcher.mockResolvedValueOnce(Response.json(report));
    await click();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('55,67');
  });

  it.each([
    ['sound_busy', 429, soundWords.en.busy],
    ['sound_audio', 404, soundWords.en.missing],
    ['sound_changed', 409, soundWords.en.changed],
    ['sound_format', 422, soundWords.en.format],
    ['sound_failed', 422, soundWords.en.failed],
  ] as const)('shows a localised refusal for %s and clears it on changing songs', async (code, status, message) => {
    fetcher.mockResolvedValueOnce(Response.json({ code, error: 'detail' }, { status }));
    await mount(song);
    await click();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
    await mount({ ...song, id: 'next' });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('accepts an immediate retry and ignores the cancelled request even if it finishes last', async () => {
    let finish: (result: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(Response.json({ ...report, rich: 89.1 }));
    await mount(song);
    await click();
    await click();
    await click();
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);
    await act(async () => finish(Response.json(report)));
    expect(host.textContent).not.toContain('55.67');
    expect(host.textContent).toContain('89.1');
  });

  it('does not analyse a job, a failed card or a song without a recording', async () => {
    for (const state of [{ isGenerating: true }, { streaming: true }, { failure: 'failed' }, { audioUrl: undefined }]) {
      await mount({ ...song, ...state });
      expect(host.childElementCount).toBe(0);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
