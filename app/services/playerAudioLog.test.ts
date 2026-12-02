import { afterEach, expect, it, vi } from 'vitest';
import { reportPlayerAudio } from './playerAudioLog';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('writes a note to the studio log and bounds the notes of each kind, not of all kinds together', () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
  vi.stubGlobal('fetch', fetchMock);
  for (let note = 0; note < 60; note += 1) reportPlayerAudio('graph-fed', { note });
  expect(fetchMock).toHaveBeenCalledTimes(10);
  reportPlayerAudio('context-state', {});
  expect(fetchMock).toHaveBeenCalledTimes(11);
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('/v1/diagnostics/player-audio');
  expect(JSON.parse(String(init.body))).toEqual({ event: 'graph-fed', detail: { note: 0 } });
});
