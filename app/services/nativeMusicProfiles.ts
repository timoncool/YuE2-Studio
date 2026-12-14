import { useEffect, useState } from 'react';
import type { MusicEngine, NativeMusicEngine, ProfileMusicEngine, YueRequest } from '../types';
import { apiUrl } from './apiBase';
import { pinnedGenerationSeed } from './generationInputs';
import type { InstalledAdapter } from './adapters';
import type { MusicRecipe, RecipeParameters } from './musicRecipes';

export const nativeEngines = { 'minimaxmusic-cpp': 'MiniMax Music3', 'acestep-cpp': 'ACE-Step', hotstep: 'HOT-Step' } as const;
export const profileMusicEngines = { ...nativeEngines, 'audio.cpp': 'audio.cpp' } as const;
export const audioCppMiniMax = 'minimax_music3';
export const isNativeMusicEngine = (value: unknown): value is NativeMusicEngine =>
  value === 'minimaxmusic-cpp' || value === 'acestep-cpp' || value === 'hotstep';
export const isProfileMusicEngine = (value: unknown): value is ProfileMusicEngine =>
  value === 'audio.cpp' || isNativeMusicEngine(value);
export const isMusicEngine = (value: unknown): value is MusicEngine =>
  value === 'local' || value === 'openrouter' || isProfileMusicEngine(value);

export interface SetDownload {
  downloaded_bytes: number;
  total_bytes: number;
  done: boolean;
  error?: string | null;
}

export interface NativeProfile {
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
type Control = 'duration_seconds' | 'steps' | 'seed' | 'lm_seed' | 'guidance_scale'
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

export function nativeGenerationSettings(engine: ProfileMusicEngine, settings: Settings): Partial<YueRequest> {
  const duration = optionalNumber(settings.duration_seconds);
  const steps = optionalNumber(settings.steps);
  const seed = pinnedGenerationSeed(settings.seed);
  const lmSeed = pinnedGenerationSeed(settings.lm_seed);
  const guidance = optionalNumber(settings.guidance_scale);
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
    ...(engine === 'acestep-cpp' && guidance !== undefined ? { ace: { guidance_scale: guidance } } : {}),
    ...((engine === 'audio.cpp' || engine === 'hotstep') && guidance !== undefined ? { cfg_scale: guidance } : {}),
  };
}

export function miniMaxOutputFormat(value: unknown): NonNullable<YueRequest['output_format']> {
  return value === 'mp3' || value === 'wav32' ? value : 'flac';
}

function useProfileCatalog(engine: ProfileMusicEngine | undefined, refreshCount: number) {
  const [response, setResponse] = useState<{ engine: ProfileMusicEngine; data?: NativeProfiles; error?: boolean }>();
  useEffect(() => {
    if (!engine) return;
    const controller = new AbortController();
    setResponse(undefined);
    void (async () => {
      try {
        const url = engine === 'audio.cpp' ? '/v1/music/audio-cpp/models' : `/v1/music/native/${engine}/profiles`;
        const reply = await fetch(apiUrl(url), { signal: controller.signal });
        if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
        const body = await reply.json();
        const data: NativeProfiles = engine === 'audio.cpp' && body.engine === engine && Array.isArray(body.models)
          ? { engine, engine_installed: body.engine_installed !== false, profiles: body.models
              .map((model: Omit<NativeProfile, 'label' | 'total_bytes'> & { name?: string; profile_id: string; quantization: string; bytes?: number; total_bytes?: number }) => ({
                id: model.id, label: model.recipe ? [model.recipe.title, model.recipe.variant].join(' · ') : [model.name ?? model.id, model.profile_id, model.quantization].filter(Boolean).join(' · '), total_bytes: model.total_bytes ?? model.bytes ?? 0,
                recipe: model.recipe, install_path: model.install_path, adapters: model.adapters, recommended: model.recommended,
                ready: model.ready, missing: model.missing, status: model.status, missing_bytes: model.missing_bytes,
                package_url: model.package_url, model_directory: model.model_directory,
                configured_directory: model.configured_directory,
                installable: model.installable, license_url: model.license_url,
              })) }
          : body;
        if (data.engine !== engine || !Array.isArray(data.profiles)) throw new Error('Invalid native profile response');
        if (!controller.signal.aborted) setResponse({ engine, data });
      } catch {
        if (!controller.signal.aborted) setResponse({ engine, error: true });
      }
    })();
    return () => controller.abort();
  }, [engine, refreshCount]);
  return response?.engine === engine ? response : undefined;
}

export function useNativeMusicProfiles(engine: ProfileMusicEngine | undefined, listModels = false) {
  const [preferences, setPreferences] = useState(loadPreferences);
  const [legacyAce, setLegacyAce] = useState<{ models: string[]; settings: Settings }>();
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    const refresh = () => setRefreshCount(count => count + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const native = useProfileCatalog(engine === 'audio.cpp' || engine === 'hotstep' ? undefined : engine, refreshCount);
  const audio = useProfileCatalog(engine === 'audio.cpp' || listModels ? 'audio.cpp' : undefined, refreshCount);
  const hotstep = useProfileCatalog(engine === 'hotstep' || listModels ? 'hotstep' : undefined, refreshCount);
  const result = engine === 'audio.cpp' ? audio : engine === 'hotstep' ? hotstep : native;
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
    profile,
    selectedId: profile?.id ?? remembered,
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
      number('duration_seconds', saved.duration_seconds ?? saved.duration);
      number('steps', saved.steps ?? saved.inference_steps);
      number('seed', saved.seed);
      if (source === 'minimaxmusic-cpp') {
        number('lm_seed', saved.lm_seed);
        for (const key of [...miniMaxSampling, ...miniMaxOutput]) number(key, saved[key]);
        controls.output_format = miniMaxOutputFormat(saved.output_format);
      }
      if (source === 'audio.cpp' || source === 'hotstep') {
        number('guidance_scale', saved.guidance_scale ?? saved.cfg_scale);
        if (saved.parameters && typeof saved.parameters === 'object' && !Array.isArray(saved.parameters)) {
          controls.parameters = Object.fromEntries(Object.entries(saved.parameters)
            .filter(([, value]) => ['number', 'boolean', 'string'].includes(typeof value)));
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
    select: (id: string, target = engine, variantKey?: string) => {
      const legacy = engine === target ? pending : undefined;
      if (!target || (legacy && !id)) return;
      if (legacy) setLegacyAce(undefined);
      update({
        variants: variantKey ? { ...preferences.variants, [variantKey]: id } : preferences.variants,
        selected: { ...preferences.selected, [target]: id },
        settings: legacy
          ? { ...preferences.settings, [JSON.stringify([target, id])]: legacy.settings }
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
