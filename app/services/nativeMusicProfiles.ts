import { useEffect, useState } from 'react';
import type { MusicEngine, NativeMusicEngine, ProfileMusicEngine, YueRequest } from '../types';
import { apiUrl } from './apiBase';
import { aceMusicEngineName } from './nativeLibrary';
import { generationSeedText, pinnedGenerationSeed, savedSongDuration } from './generationInputs';
import type { InstalledAdapter } from './adapters';
import { managedRecipe, recipeCatalogue, type MusicRecipe, type RecipeParameters } from './musicRecipes';

export const nativeEngines = { 'minimaxmusic-cpp': 'MiniMax Music3', 'acestep-cpp': 'ACE-Step', hotstep: 'HOT-Step',
  'acemusic-cpp': aceMusicEngineName, 'recipe-v1': 'Studio Runtime' } as const;
export const profileMusicEngines = { ...nativeEngines, 'audio.cpp': 'audio.cpp' } as const;
export const audioCppMiniMax = 'minimax_music3';
export const audioCppYueProfile = 'yue2';
export const isNativeMusicEngine = (value: unknown): value is NativeMusicEngine =>
  value === 'minimaxmusic-cpp' || value === 'acestep-cpp' || value === 'hotstep' || managedRecipe(value);
export const isProfileMusicEngine = (value: unknown): value is ProfileMusicEngine =>
  value === 'audio.cpp' || isNativeMusicEngine(value);
export const isMusicEngine = (value: unknown): value is MusicEngine =>
  value === 'local' || value === 'openrouter' || isProfileMusicEngine(value);

/** Archived audio.cpp weights and the Create picker's model IDs are not always the same. */
export function savedMusicProfile(engine: ProfileMusicEngine, archivedProfile: string | undefined, saved: Record<string, unknown>): string | undefined {
  const source = saved.music_source as YueRequest['music_source'] | undefined;
  if (engine === 'audio.cpp') {
    if (source?.kind === 'audio_cpp' && source.model) return source.model;
    if (saved.recipe) return typeof saved.profile_id === 'string' && saved.profile_id || archivedProfile;
    const profile = archivedProfile ?? saved.profile_id;
    if (saved.family === 'stable_audio' || profile === 'stable_audio'
      || (typeof profile === 'string' && profile.startsWith('stable_audio_3_small_music_'))) return 'stable_audio';
    if (saved.family === 'yue2' || profile === 'yue2' || profile === 'yue2-3b-q8_0-nar-v9') return 'yue2';
    if (saved.family === 'ace_step' || profile === 'ace_step' || profile === 'ace-step-1.5-turbo-q8_0') return 'ace_step';
    if (saved.family === 'heartmula' || profile === 'heartmula' || profile === 'heartmula_q8_0') return 'heartmula';
    return audioCppMiniMax;
  }
  if (source?.kind === 'native' && source.engine === engine && source.model) return source.model;
  return archivedProfile ?? (typeof saved.profile_id === 'string' && saved.profile_id || undefined);
}

export interface SetDownload {
  downloaded_bytes: number;
  total_bytes: number;
  done: boolean;
  error?: string | null;
}

export interface NativeProfile {
  flash_extra?: { id: 'hoppou_v3' | 'tokenizer'; ready: boolean; installing?: boolean; missing_bytes: number } | null;
  hissyfilter?: { ready: boolean; missing_bytes: number } | null;
  lyrics_guidance?: boolean;
  recipe?: MusicRecipe;
  install_path?: string | null;
  id: string;
  label: string;
  /** The set's name by language code, from the component catalogue. */
  labels?: Record<string, string>;
  /** The set's file for each role of its engine (`dit`, `lm`, `vae`, ...), from the component catalogue. */
  roles?: Record<string, string>;
  /** YuE2's sets: the component ids of the set's files, as the studio's setup names them. */
  components?: string[];
  vram_gb?: number;
  /** A variant for particular cards, offered under "all variants". */
  advanced?: boolean;
  /** The main set this card holds best. */
  recommended?: boolean;
  installing?: boolean;
  download?: SetDownload | null;
  total_bytes: number;
  missing_bytes?: number;
  adapters?: string[];
  adapter_slots?: Record<string, 'lm' | 'dit'>;
  native_adapters?: InstalledAdapter[];
  status?: string;
  package_url?: string;
  model_directory?: string;
  configured_directory?: string | null;
  installable?: boolean;
  license_url?: string;
  ready: boolean;
  missing: string[];
}

interface NativeProfiles {
  engine: ProfileMusicEngine;
  engine_installed: boolean;
  adapter_runtime_update?: boolean;
  profiles: NativeProfile[];
}

const STORAGE = 'studio.nativeMusicProfiles';
const miniMaxSampling = ['lm_cfg', 'lm_top_k', 'dit_cfg'] as const;
const miniMaxOutput = ['mp3_bitrate', 'fade_in', 'fade_out'] as const;
type Control = 'duration_seconds' | 'steps' | 'seed' | 'lm_seed' | 'guidance_scale' | 'cfg_lyrics' | 'lyrics_guidance_scale'
  | typeof miniMaxSampling[number] | typeof miniMaxOutput[number];
type Settings = Partial<Record<Control | 'output_format', string>> & { parameters?: RecipeParameters };
type Preferences = {
  selected: Partial<Record<ProfileMusicEngine, string>>;
  /** Last variant per family + runtime, independent of the last model using that protocol. */
  variants?: Record<string, string>;
  settings: Record<string, Settings>;
};

function loadPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? 'null') as Partial<Preferences> | null;
    return { selected: saved?.selected ?? {}, settings: saved?.settings ?? {}, variants: saved?.variants ?? {} };
  } catch {
    return { selected: {}, settings: {} };
  }
}

function optionalNumber(value?: string): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function nativeGenerationSettings(engine: ProfileMusicEngine, settings: Settings, lyricsGuidance = false): Partial<YueRequest> {
  const duration = optionalNumber(settings.duration_seconds);
  const steps = optionalNumber(settings.steps);
  const seed = pinnedGenerationSeed(settings.seed);
  const lmSeed = pinnedGenerationSeed(settings.lm_seed);
  const guidance = optionalNumber(settings.guidance_scale);
  const parameters: RecipeParameters = {};
  if (lyricsGuidance && engine === 'audio.cpp') {
    Object.assign(parameters, settings.parameters);
    // Archived complete takes keep their codes outside the editable settings.
    delete parameters.semantic_mode;
    delete parameters.lyrics_guidance_scale;
    delete parameters.cfg_lyrics;
    delete parameters.plan_follow_tags;
    const lyrics = optionalNumber(settings.lyrics_guidance_scale);
    if (lyrics !== undefined) parameters.lyrics_guidance_scale = lyrics;
  } else if (lyricsGuidance && engine === 'hotstep') {
    const lyrics = optionalNumber(settings.cfg_lyrics);
    if (lyrics !== undefined) parameters.cfg_lyrics = lyrics;
  }
  const miniMax = engine === 'minimaxmusic-cpp';
  const minimax = Object.fromEntries(miniMaxSampling.flatMap(key => {
    const value = miniMax ? optionalNumber(settings[key]) : undefined;
    return value === undefined ? [] : [[key, value]];
  }));
  const output = Object.fromEntries(miniMaxOutput.flatMap(key => {
    const value = miniMax && (key !== 'mp3_bitrate' || settings.output_format === 'mp3')
      ? optionalNumber(settings[key]) : undefined;
    return value === undefined ? [] : [[key, value]];
  }));
  return {
    ...(duration === undefined ? {} : { duration_seconds: duration }),
    ...(steps === undefined ? {} : { steps }),
    ...(seed === undefined ? {} : { seed }),
    ...(engine !== 'acestep-cpp' ? { output_format: miniMaxOutputFormat(settings.output_format) } : {}),
    ...(miniMax && lmSeed !== undefined ? { lm_seed: lmSeed } : {}),
    ...(Object.keys(minimax).length ? { minimax } : {}),
    ...output,
    ...(Object.keys(parameters).length ? { parameters } : {}),
    ...(engine === 'acestep-cpp' && guidance !== undefined ? { ace: { guidance_scale: guidance } } : {}),
    ...((engine === 'audio.cpp' || engine === 'hotstep') && guidance !== undefined ? { cfg_scale: guidance } : {}),
  };
}

export function miniMaxOutputFormat(value: unknown): NonNullable<YueRequest['output_format']> {
  return value === 'mp3' || value === 'wav32' ? value : 'flac';
}

export function useProfileCatalog(engine: ProfileMusicEngine | undefined, refreshCount: number | string) {
  const [response, setResponse] = useState<{ engine: ProfileMusicEngine; data?: NativeProfiles; error?: boolean }>();
  useEffect(() => {
    if (!engine) return;
    let controller = new AbortController();
    setResponse(undefined);
    const load = async (signal: AbortSignal) => {
      try {
        const url = engine === 'audio.cpp' ? '/v1/music/audio-cpp/models' : managedRecipe(engine) ? recipeCatalogue(engine) : `/v1/music/native/${engine}/profiles`;
        const reply = await fetch(apiUrl(url), { signal });
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        const body = await reply.json();
        const data: NativeProfiles = engine === 'audio.cpp' && body.engine === engine && Array.isArray(body.models)
          ? { engine, engine_installed: body.engine_installed !== false, profiles: body.models
              .map((model: Omit<NativeProfile, 'label' | 'total_bytes'> & { name?: string; profile_id: string; quantization: string; bytes?: number; total_bytes?: number }) => ({
                id: model.id, label: model.recipe ? [model.recipe.title, model.recipe.variant].join(' · ') : [model.name ?? model.id, model.profile_id, model.quantization].filter(Boolean).join(' · '), total_bytes: model.total_bytes ?? model.bytes ?? 0,
                recipe: model.recipe, flash_extra: model.flash_extra, install_path: model.install_path, installable: model.installable, adapters: model.adapters, adapter_slots: model.adapter_slots, recommended: model.recommended,
                ready: model.ready, missing: model.missing, status: model.status, missing_bytes: model.missing_bytes,
                package_url: model.package_url, model_directory: model.model_directory,
                configured_directory: model.configured_directory,
                license_url: model.license_url,
              })) }
          : body;
        if (data.engine !== engine || !Array.isArray(data.profiles)) throw new Error('Invalid native profile response');
        if (!signal.aborted) setResponse({ engine, data });
      } catch {
        if (!signal.aborted) setResponse({ engine, error: true });
      }
    };
    void load(controller.signal);
    const refreshAdapters = () => {
      controller.abort();
      controller = new AbortController();
      void load(controller.signal);
    };
    const nativeAdapters = engine === 'acestep-cpp' || engine === 'minimaxmusic-cpp';
    if (nativeAdapters) window.addEventListener('yue:adapters-changed', refreshAdapters);
    return () => {
      if (nativeAdapters) window.removeEventListener('yue:adapters-changed', refreshAdapters);
      controller.abort();
    };
  }, [engine, refreshCount]);
  return response?.engine === engine ? response : undefined;
}

export const MUSIC_CATALOGUE_CHANGED = 'studio:music-catalogue-changed';

/** Refresh panels that read one catalogue directly rather than via the engine picker. */
export function useCatalogueRevision() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(current => current + 1);
    window.addEventListener(MUSIC_CATALOGUE_CHANGED, refresh);
    return () => window.removeEventListener(MUSIC_CATALOGUE_CHANGED, refresh);
  }, []);
  return revision;
}

export function useNativeMusicProfiles(engine: ProfileMusicEngine | undefined, listModels = false) {
  const [preferences, setPreferences] = useState(loadPreferences);
  const [legacyAce, setLegacyAce] = useState<{ models: string[]; settings: Settings }>();
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    const refresh = () => setRefreshCount(count => count + 1);
    window.addEventListener('focus', refresh);
    window.addEventListener(MUSIC_CATALOGUE_CHANGED, refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener(MUSIC_CATALOGUE_CHANGED, refresh);
    };
  }, []);
  const native = useProfileCatalog(engine === 'audio.cpp' || engine === 'hotstep' || managedRecipe(engine) ? undefined : engine, refreshCount);
  const audio = useProfileCatalog(engine === 'audio.cpp' || listModels ? 'audio.cpp' : undefined, refreshCount);
  const hotstep = useProfileCatalog(engine === 'hotstep' || listModels ? 'hotstep' : undefined, refreshCount);
  const acemusic = useProfileCatalog(engine === 'acemusic-cpp' || listModels ? 'acemusic-cpp' : undefined, refreshCount);
  const bridge = useProfileCatalog(engine === 'recipe-v1' || listModels ? 'recipe-v1' : undefined, refreshCount);
  const result = engine === 'audio.cpp' ? audio : engine === 'hotstep' ? hotstep :
    engine === 'acemusic-cpp' ? acemusic : engine === 'recipe-v1' ? bridge : native;
  const profiles = result?.data?.profiles ?? [];
  const remembered = engine ? preferences.selected[engine] ?? (engine === 'audio.cpp' ? audioCppMiniMax : engine === 'hotstep' ? 'heartmula-mulacover' : undefined) : undefined;
  const pending = engine === 'acestep-cpp' ? legacyAce : undefined;
  const profile = pending ? undefined : profiles.find(entry => entry.id === remembered)
    ?? (engine && !preferences.selected[engine]
      ? profiles.find(entry => entry.ready && entry.recommended)
        ?? profiles.find(entry => entry.ready && !entry.advanced)
        ?? profiles.find(entry => entry.ready)
        ?? profiles.find(entry => entry.recommended)
      : undefined);
  const pair = profile && engine ? JSON.stringify([engine, profile.id]) : undefined;
  const update = (next: Preferences) => {
    setPreferences(next);
    try { localStorage.setItem(STORAGE, JSON.stringify(next)); } catch { /* Keep this session's choice. */ }
  };
  return {
    profiles,
    audioProfiles: audio?.data?.profiles ?? [],
    hotstepProfiles: hotstep?.data?.profiles ?? [],
    acemusicProfiles: acemusic?.data?.profiles ?? [],
    bridgeProfiles: bridge?.data?.profiles ?? [],
    profile,
    selectedId: profile?.id ?? remembered,
    selectedByEngine: preferences.selected,
    error: result?.error === true,
    loading: Boolean(engine && !result),
    installed: profile?.recipe ? profile.ready === true : result?.data?.engine_installed === true,
    adapterRuntimeUpdate: result?.data?.adapter_runtime_update === true,
    ready: profile?.ready === true && (Boolean(profile.recipe) || result?.data?.engine_installed === true),
    variants: preferences.variants ?? {},
    originalModels: pending?.models,
    settings: pending?.settings ?? (pair ? preferences.settings[pair] ?? {} : {}),
    refresh: () => setRefreshCount(count => count + 1),
    restore: (source: ProfileMusicEngine, id: string, saved: Record<string, unknown>) => {
      const controls: Settings = {};
      const number = (key: Control, raw: unknown) => {
        if (typeof raw === 'number' && Number.isFinite(raw)) controls[key] = String(raw);
      };
      const duration = savedSongDuration(saved);
      number('duration_seconds', duration);
      number('steps', saved.steps ?? saved.inference_steps);
      const seed = typeof saved.seed === 'string' || (typeof saved.seed === 'number' && Number.isFinite(saved.seed))
        ? generationSeedText(saved.seed) : '';
      if (seed) controls.seed = seed;
      if (source === 'minimaxmusic-cpp') {
        number('lm_seed', saved.lm_seed);
        for (const key of [...miniMaxSampling, ...miniMaxOutput]) number(key, saved[key]);
        controls.output_format = miniMaxOutputFormat(saved.output_format);
      }
      if (source === 'audio.cpp' || source === 'hotstep' || managedRecipe(source)) {
        number('guidance_scale', saved.guidance_scale ?? saved.cfg_scale);
        if (saved.parameters && typeof saved.parameters === 'object' && !Array.isArray(saved.parameters)) {
          if (source === 'hotstep' && 'cfg_lyrics' in saved.parameters) number('cfg_lyrics', saved.parameters.cfg_lyrics);
          controls.parameters = Object.fromEntries(Object.entries(saved.parameters)
            .filter(([, value]) => ['number', 'boolean', 'string'].includes(typeof value)));
        }
        if (source === 'audio.cpp' && id === audioCppYueProfile) {
          number('lyrics_guidance_scale', controls.parameters?.lyrics_guidance_scale ?? saved.lyrics_guidance_scale);
          // A complete render can be shorter than the one-second minimum for a new performance.
          if (controls.parameters?.semantic_mode === 'complete' && duration !== undefined && duration < 1
            && !(typeof saved.semantic_tokens === 'string' && saved.semantic_tokens.trim())) {
            delete controls.duration_seconds;
          }
        }
        controls.output_format = miniMaxOutputFormat(saved.output_format);
      }
      if (source === 'acestep-cpp') {
        number('guidance_scale', saved.guidance_scale);
        const models = [saved.synth_model, saved.lm_model, saved.vae]
          .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
        if (!id && models.length) {
          setLegacyAce({ models, settings: controls });
          return;
        }
      }
      setLegacyAce(undefined);
      update({
        ...preferences,
        selected: { ...preferences.selected, [source]: id },
        settings: id ? { ...preferences.settings, [JSON.stringify([source, id])]: controls } : preferences.settings,
      });
    },
    select: (id: string, target = engine, variantKey?: string, reuse?: Settings) => {
      const legacy = engine === target ? pending : undefined;
      if (!target || (legacy && !id)) return;
      if (legacy) setLegacyAce(undefined);
      update({
        variants: variantKey ? { ...preferences.variants, [variantKey]: id } : preferences.variants,
        selected: { ...preferences.selected, [target]: id },
        settings: legacy || reuse
          ? { ...preferences.settings, [JSON.stringify([target, id])]: legacy?.settings ?? reuse! }
          : preferences.settings,
      });
    },
    resetSettings: () => {
      if (pending) {
        setLegacyAce(undefined);
        return;
      }
      if (!pair || !preferences.settings[pair]) return;
      const settings = { ...preferences.settings };
      delete settings[pair];
      update({ ...preferences, settings });
    },
    setParameters: (values: RecipeParameters) => {
      if (!pair) return;
      const previous = preferences.settings[pair];
      update({ ...preferences, settings: { ...preferences.settings, [pair]: {
        ...previous, parameters: { ...previous?.parameters, ...values },
      } } });
    },
    set: (key: Control | 'output_format', value: string) => {
      if (pending) setLegacyAce({ ...pending, settings: { ...pending.settings, [key]: value } });
      else if (pair) update({ ...preferences, settings: { ...preferences.settings, [pair]: { ...preferences.settings[pair], [key]: value } } });
    },
  };
}
