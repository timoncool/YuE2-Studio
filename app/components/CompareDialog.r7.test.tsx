import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { toolResultStrings } from '../i18n/toolResult';
import type { Song } from '../types';
import { CompareDialog } from './CompareDialog';

vi.mock('../context/I18nContext', () => ({
  useI18n: () => ({
    language: 'en',
    t: (key: string) => key === 'compareSongError' ? 'Could not open “{name}”.' : key,
  }),
}));
vi.mock('./AudioWaveform', () => ({ AudioWaveform: () => null }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it.each(['B', 'A'])('keeps the healthy take playing when %s fails', async failedSide => {
  const a = { id: 'a', title: 'Take A', audioUrl: '/a.flac', createdAt: new Date(0) } as Song;
  const b = { id: 'b', title: 'Take B', audioUrl: '/b.flac', createdAt: new Date(1) } as Song;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const { play, pause } = toolResultStrings.en;
  const transport = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  try {
    await act(async () => root.render(
      <CompareDialog request={{ a, b }} songs={[a, b]} playlists={[]}
        onLike={vi.fn()} onUnlike={vi.fn()} onRate={vi.fn()} onTrash={vi.fn()} onOpenLibrary={vi.fn()} onClose={vi.fn()} />,
    ));
    const [audioA, audioB] = document.querySelectorAll('audio');
    const [failed, healthy] = failedSide === 'B' ? [audioB, audioA] : [audioA, audioB];
    const healthySide = failedSide === 'B' ? 'A' : 'B';
    const playHealthy = vi.spyOn(healthy, 'play').mockResolvedValue();
    const pauseHealthy = vi.spyOn(healthy, 'pause').mockImplementation(() => undefined);
    vi.spyOn(failed, 'play').mockResolvedValue();
    vi.spyOn(failed, 'pause').mockImplementation(() => undefined);
    await act(async () => transport(play).click());
    Object.defineProperties(healthy, { paused: { value: false }, duration: { value: 60 } });
    healthy.currentTime = 12;
    Object.defineProperty(failed, 'error', { value: { code: 3, message: 'bad audio data' } });
    await act(async () => failed.dispatchEvent(new Event('error')));

    expect(document.querySelectorAll('audio')).toContain(healthy);
    expect(pauseHealthy).not.toHaveBeenCalled();
    expect(playHealthy).toHaveBeenCalledOnce();
    expect(healthy.currentTime).toBe(12);
    expect(healthy.muted).toBe(false);
    expect(transport(pause)).not.toBeNull();
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(healthySide);
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find(tab => tab.textContent === failedSide)?.disabled).toBe(true);
    const alerts = [...document.querySelectorAll('[role="alert"]')];
    expect(alerts.some(alert => alert.textContent?.includes(`Could not open “Take ${failedSide}”.`))).toBe(true);
    const details = document.querySelector<HTMLButtonElement>('[role="alert"] button[aria-expanded="false"]')!;
    await act(async () => details.click());
    expect(details.closest('[role="alert"]')?.textContent).toContain('cannot decode (bad audio data)');

    await act(async () => transport(pause).click());
    await act(async () => transport(play).click());
    expect(playHealthy).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
