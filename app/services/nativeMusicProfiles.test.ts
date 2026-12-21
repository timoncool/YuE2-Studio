// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ProfileMusicEngine } from '../types';
import { nativeMusicEngineName } from './nativeLibrary';
import { nativeGenerationSettings, profileMusicEngines, savedMusicProfile, useNativeMusicProfiles } from './nativeMusicProfiles';
import { generationSeedText, reuseGenerationSettings, savedSongDuration } from './generationInputs';
import { reuseRecipeInputs, type MusicRecipe } from './musicRecipes';

test.each([
  ['acemusic-cpp', 'acemusic.cpp'],
  ['audio.cpp', 'audio.cpp'],
  ['acestep-cpp', 'ACE-Step'],
] as const)('library and profiles display %s as %s', (engine, name) => {
  expect(nativeMusicEngineName(engine)).toBe(name);
  expect(profileMusicEngines[engine]).toBe(name);
});

test('separate lyric guidance is opt-in and scoped to supported HOT-Step requests', () => {
  const settings = { guidance_scale: '1.6', cfg_lyrics: '0' };
  expect(nativeGenerationSettings('hotstep', settings, true)).toMatchObject({ cfg_scale: 1.6, parameters: { cfg_lyrics: 0 } });
  expect(nativeGenerationSettings('hotstep', settings).parameters).toBeUndefined();
  expect(nativeGenerationSettings('audio.cpp', settings, true).parameters).toBeUndefined();
  expect(nativeGenerationSettings('hotstep', { cfg_lyrics: '' }, true).parameters).toBeUndefined();
});

test('audio.cpp YuE2 keeps zero lyric guidance separate from CFG and clears saved guidance on blank input', () => {
  const parameters = Object.freeze({ lyrics_guidance_scale: 4, other: false });
  const settings = { guidance_scale: '1.5', lyrics_guidance_scale: '0', parameters };
  expect(nativeGenerationSettings('audio.cpp', settings, true)).toMatchObject({
    cfg_scale: 1.5, parameters: { lyrics_guidance_scale: 0, other: false },
  });
  expect(nativeGenerationSettings('audio.cpp', { ...settings, lyrics_guidance_scale: '' }, true).parameters)
    .toEqual({ other: false });
  expect(nativeGenerationSettings('audio.cpp', settings).parameters).toBeUndefined();
  expect(nativeGenerationSettings('hotstep', settings, true).parameters).toBeUndefined();
  expect(nativeGenerationSettings('acestep-cpp', settings, true).parameters).toBeUndefined();
});

test('audio.cpp editable settings do not replay the archive-only semantic mode', () => {
  const parameters = Object.freeze({ semantic_mode: 'complete', lyrics_guidance_scale: 0 });
  expect(nativeGenerationSettings('audio.cpp', { parameters, lyrics_guidance_scale: '0' }, true).parameters)
    .toEqual({ lyrics_guidance_scale: 0 });
  expect(nativeGenerationSettings('audio.cpp', { parameters }, true)).not.toHaveProperty('parameters');
});

test('audio.cpp keeps explicit 20s and 40s native requests distinct and omits an unset duration', () => {
  expect(nativeGenerationSettings('audio.cpp', { duration_seconds: '20', seed: '0' })).toMatchObject({ duration_seconds: 20, seed: 0 });
  expect(nativeGenerationSettings('audio.cpp', { duration_seconds: '40', seed: '0' })).toMatchObject({ duration_seconds: 40, seed: 0 });
  expect(nativeGenerationSettings('audio.cpp', { duration_seconds: '' })).not.toHaveProperty('duration_seconds');
});

test('legacy packed YuE2 and ACE resolve to picker model IDs instead of MiniMax', () => {
  expect(savedMusicProfile('audio.cpp', 'yue2-3b-q8_0-nar-v9', {})).toBe('yue2');
  expect(savedMusicProfile('audio.cpp', undefined, { family: 'ace_step' })).toBe('ace_step');
  expect(savedMusicProfile('audio.cpp', 'ace-step-1.5-turbo-q8_0', {})).toBe('ace_step');
  expect(savedMusicProfile('audio.cpp', undefined, { recipe: { family: 'ace_music' }, profile_id: 'ace_music_f16' })).toBe('ace_music_f16');
  expect(savedMusicProfile('audio.cpp', 'yue2-3b-q8_0-nar-v9', { music_source: { kind: 'audio_cpp', model: 'ace_music_f16' } })).toBe('ace_music_f16');
  expect(savedMusicProfile('hotstep', undefined, { profile_id: 'hotstep-yue2-q4-k-m' })).toBe('hotstep-yue2-q4-k-m');
});

test('an archived SA3 Small artifact resolves to the audio.cpp route, not MiniMax or HOT-Step Medium', () => {
  expect(savedMusicProfile('audio.cpp', 'stable_audio_3_small_music_q8_0', {})).toBe('stable_audio');
  expect(savedMusicProfile('audio.cpp', undefined, { family: 'stable_audio' })).toBe('stable_audio');
  expect(savedMusicProfile('hotstep', 'stable-audio-3-medium', {})).toBe('stable-audio-3-medium');
  expect(savedMusicProfile('audio.cpp', 'stable_audio_3_small_music_q8_0', {
    music_source: { kind: 'audio_cpp', model: 'minimax_music3' },
  })).toBe('minimax_music3');
});

test.each([
  ['audio.cpp', 'ace_music_f16'],
  ['hotstep', 'hotstep-flash-bf16'],
  ['acemusic-cpp', 'acemusic-flash-bf16'],
] as const)('serializes reuse inputs for %s without carrying a different engine’s adapter or filling a blank seed', (engine, profile) => {
  const manifest = JSON.parse(readFileSync('../docs/components/1/components.json', 'utf8')) as
    { sets: Record<string, { id: string; recipe: MusicRecipe }[]> };
  const target = manifest.sets[engine].find(row => row.id === profile)!.recipe;
  const recorded = Object.freeze({
    lyrics: '[Verso]\n¿Dónde está el niño? (Aquí)\n¡Mi corazón!', style: 'balada en español',
    seed: 0, duration_seconds: 120, instrumental_only: false, vocal_language: 'es',
    adapters: Object.freeze([{ name: 'legacy-voice', dit_scale: 0 }]), audio_codes: 'old render',
  });
  const before = JSON.stringify(recorded);
  const saved = reuseGenerationSettings(recorded);
  const select = (inputs: Record<string, unknown>) => reuseRecipeInputs(
    target, undefined, undefined, String(savedSongDuration(inputs)), generationSeedText(inputs.seed), { legacy: inputs },
  );
  const settings = select(saved);
  expect(nativeGenerationSettings(engine, settings)).toMatchObject({ duration_seconds: 120, seed: 0 });
  if (engine === 'audio.cpp') expect(settings.parameters.language).toBe('es');
  else expect(settings.parameters).not.toHaveProperty('language');
  expect(JSON.stringify(settings)).not.toMatch(/legacy-voice|old render/);
  expect(nativeGenerationSettings(engine, select(reuseGenerationSettings(recorded, 'random')))).not.toHaveProperty('seed');
  expect(saved).toMatchObject({ lyrics: recorded.lyrics, style: recorded.style, instrumental_only: false });
  expect(JSON.stringify(recorded)).toBe(before);
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

test.each(['acestep-cpp', 'minimaxmusic-cpp'] as const)(
  '%s refreshes only its native adapters and keeps the selected draft across overlapping requests',
  async engine => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const catalogue = (adapter: string) => Response.json({
      engine, engine_installed: true,
      profiles: [
        { id: 'default', ready: true, recommended: true },
        { id: 'chosen', ready: true, native_adapters: [{ id: adapter }] },
      ],
    });
    const requests = vi.fn(async (url: string, _options: RequestInit) => {
      if (url.endsWith('/' + engine + '/profiles')) return catalogue('original');
      if (url.endsWith('/audio-cpp/models')) return Response.json({ engine: 'audio.cpp', models: [] });
      return Response.json({ engine: url.split('/').at(-2), profiles: [] });
    });
    vi.stubGlobal('fetch', requests);
    let profiles!: ReturnType<typeof useNativeMusicProfiles>;
    function Probe({ current }: { current: ProfileMusicEngine }) {
      profiles = useNativeMusicProfiles(current, true);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    const render = (current: ProfileMusicEngine) => act(async () => root.render(createElement(Probe, { current })));
    const changed = () => act(async () => { window.dispatchEvent(new CustomEvent('yue:adapters-changed')); });
    try {
      await render(engine);
      await act(async () => profiles.select('chosen'));
      await act(async () => profiles.set('seed', '42'));
      expect(profiles.profile?.native_adapters).toEqual([{ id: 'original' }]);
      requests.mockClear();
      let resolveLate!: (reply: Response) => void;
      requests.mockImplementationOnce(() => new Promise<Response>(resolve => { resolveLate = resolve; }));
      await changed();
      expect(profiles.profile?.id).toBe('chosen');
      expect(profiles.settings.seed).toBe('42');
      requests.mockResolvedValueOnce(catalogue('latest'));
      await changed();
      expect(requests).toHaveBeenCalledTimes(2);
      for (const [url] of requests.mock.calls) expect(url).toContain('/native/' + engine + '/profiles');
      expect(requests.mock.calls[0][1].signal?.aborted).toBe(true);
      expect(profiles.profile?.native_adapters).toEqual([{ id: 'latest' }]);
      await act(async () => resolveLate(catalogue('stale')));
      expect(profiles.profile?.native_adapters).toEqual([{ id: 'latest' }]);
      expect(profiles.selectedId).toBe('chosen');
      expect(profiles.settings).toEqual({ seed: '42' });

      requests.mockResolvedValueOnce(new Response(null, { status: 500 }));
      await changed();
      expect(profiles.error).toBe(true);
      await changed();
      expect(profiles.error).toBe(false);
      expect(profiles.profile?.id).toBe('chosen');
      expect(profiles.settings.seed).toBe('42');

      requests.mockImplementationOnce(() => new Promise<Response>(resolve => { resolveLate = resolve; }));
      await changed();
      const pending = requests.mock.calls.at(-1)![1].signal;
      await render('hotstep');
      expect(pending?.aborted).toBe(true);
      await act(async () => resolveLate(catalogue('stale')));
      requests.mockClear();
      await changed();
      expect(requests).not.toHaveBeenCalled();
      await render(engine);
      await changed();
    } finally {
      await act(async () => root.unmount());
    }
    expect(requests.mock.calls.at(-1)![1].signal?.aborted).toBe(true);
    requests.mockClear();
    await changed();
    expect(requests).not.toHaveBeenCalled();
  });

test('switching to a Flash profile and back keeps the original ACE draft separate', async () => {
  const ace = 'acestep-cpp';
  const flash = 'acemusic-cpp';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const engine = url.includes(flash) ? flash : ace;
    return Response.json({ engine, engine_installed: true, profiles: [{ id: engine, ready: true, recommended: true }] });
  }));
  let profiles!: ReturnType<typeof useNativeMusicProfiles>;
  function Probe({ engine }: { engine: ProfileMusicEngine }) {
    profiles = useNativeMusicProfiles(engine);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const render = (engine: ProfileMusicEngine) => act(async () => root.render(createElement(Probe, { engine })));
  const original = Object.freeze({ duration: '147.5', seed: '0', inference_steps: 12, guidance_scale: 7 });
  try {
    await render(ace);
    await act(async () => profiles.restore(ace, ace, original));
    expect(profiles.settings).toEqual({ duration_seconds: '147.5', seed: '0', steps: '12', guidance_scale: '7' });
    await act(async () => profiles.select(flash, flash, undefined, {
      duration_seconds: profiles.settings.duration_seconds, seed: profiles.settings.seed, parameters: { bpm: 90 },
    }));
    await render(flash);
    expect(profiles.settings).toEqual({ duration_seconds: '147.5', seed: '0', parameters: { bpm: 90 } });
    await act(async () => profiles.set('duration_seconds', '160'));
    await act(async () => profiles.select(ace, ace));
    await render(ace);
    expect(profiles.selectedId).toBe(ace);
    expect(profiles.selectedByEngine[flash]).toBe(flash);
    expect(profiles.settings).toEqual({ duration_seconds: '147.5', seed: '0', steps: '12', guidance_scale: '7' });
    expect(original).toEqual({ duration: '147.5', seed: '0', inference_steps: 12, guidance_scale: 7 });
  } finally {
    await act(async () => root.unmount());
  }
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
