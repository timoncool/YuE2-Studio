// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useNativeMusicProfiles } from './nativeMusicProfiles';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

test.each([
  { engine: 'acestep-cpp', recommendedReady: true, selected: '', expected: 'quality' },
  { engine: 'minimaxmusic-cpp', recommendedReady: true, selected: '', expected: 'quality' },
  { engine: 'acestep-cpp', recommendedReady: false, selected: '', expected: 'fast' },
  { engine: 'minimaxmusic-cpp', recommendedReady: false, selected: '', expected: 'fast' },
  { engine: 'minimaxmusic-cpp', recommendedReady: true, selected: 'fast', expected: 'fast' },
] as const)('$engine selects $expected (recommended installed: $recommendedReady, explicit: "$selected")',
  async ({ engine, recommendedReady, selected, expected }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        engine,
        engine_installed: true,
        profiles: [
          { id: 'fast', ready: true, recommended: false, advanced: false },
          { id: 'quality', ready: recommendedReady, recommended: true },
          { id: 'advanced', ready: true, advanced: true },
        ],
      }),
    }));
    if (selected) {
      localStorage.setItem('studio.nativeMusicProfiles', JSON.stringify({ selected: { [engine]: selected } }));
    }

    let profiles: ReturnType<typeof useNativeMusicProfiles> | undefined;
    function Probe() {
      profiles = useNativeMusicProfiles(engine);
      return null;
    }

    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(profiles?.profile?.id).toBe(expected);
      expect(profiles?.ready).toBe(true);
    } finally {
      await act(async () => root.unmount());
    }
  });
