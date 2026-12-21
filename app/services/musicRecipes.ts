import type { NativeProfile } from './nativeMusicProfiles';
import type { Language } from '../i18n/translations';
import type { Song } from '../types';

/** A catalogue recipe describes controls, never executable UI, scripts or arbitrary request keys. */
export type RecipeValue = string | number | boolean;
export type RecipeParameters = Record<string, RecipeValue>;
export type RecipeField = {
  key: string;
  label: Record<string, string>;
  hint?: Record<string, string>;
  type: 'boolean' | 'select' | 'number' | 'integer' | 'text' | 'multiline';
  control?: 'slider';
  default: RecipeValue;
  default_when?: { key: string; equals: RecipeValue; value: RecipeValue };
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  group?: string;
  when?: RecipeParameters;
};

export type MusicRecipe = {
  family: string;
  title: string;
  variant: string;
  groups?: Record<string, Record<string, string>>;
  prompt_guide?: Record<string, string>;
  examples?: { label: Record<string, string>; style: string }[];
  default_for_family?: boolean;
  engine_title?: string;
  engine_key?: string;
  attribution?: { name: string; url: string; license: string };
  lyrics: boolean;
  abc: boolean;
  adapters: boolean;
  adapter_runtime?: string;
  dit_adapter_format?: string;
  min_seconds: number;
  max_seconds: number;
  default_seconds: number;
  fields: RecipeField[];
  presets?: { label: Record<string, string>; parameters: RecipeParameters }[];
  hf_queries?: string[];
  trainer?: string | null;
};

export type RecipeEngine = 'audio.cpp' | 'hotstep' | 'acemusic-cpp' | 'recipe-v1';
export const managedRecipe = (id: unknown): id is 'acemusic-cpp' | 'recipe-v1' =>
  id === 'acemusic-cpp' || id === 'recipe-v1';
export const recipeCatalogue = (id: 'acemusic-cpp' | 'recipe-v1') => `/v1/music/recipes/${id}/profiles`;
export type RecipeProfile = NativeProfile & { recipe: MusicRecipe };
export type RecipeRoute = { key: string; engine: RecipeEngine; label: string; profiles: RecipeProfile[] };
export type RecipeFamily = { value: string; label: string; routes: RecipeRoute[]; ready: boolean; experimental: boolean };

export const recipeKey = (recipe: MusicRecipe) => 'recipe:' + recipe.family;
// Routes without engine_key persist the original catalogue label in preferences.
const catalogueEngineName = (engine: RecipeEngine, recipe: MusicRecipe) =>
  recipe.engine_title || recipe.engine_key || (engine === 'hotstep' ? 'HOT-Step' : engine);
export const recipeEngineName = (engine: RecipeEngine, recipe: MusicRecipe) =>
  engine === 'acemusic-cpp' ? 'acemusic.cpp' : catalogueEngineName(engine, recipe);

/** Saved songs retain the model and runtime name even if the catalogue changes. */
export function songRecipe(song: Song) {
  const engine = song.ditModel;
  const recipe = song.generationParams?.recipe as MusicRecipe | undefined;
  if ((engine !== 'hotstep' && engine !== 'audio.cpp' && !managedRecipe(engine)) || typeof recipe?.title !== 'string'
    || typeof recipe.variant !== 'string' || !Array.isArray(recipe.fields)) return;
  const name = [recipe.title, recipeEngineName(engine, recipe)].filter(Boolean).join(' · ');
  const label = [recipe.title, recipe.variant, recipeEngineName(engine, recipe)].filter(Boolean).join(' · ');
  return { name, label, recipe };
}

// CreatePanel groups the catalogue before building requests, even with controls
// folded. Keep runtime slot metadata off the recipe persisted with a song.
const flashSlots = new WeakMap<MusicRecipe, NativeProfile['adapter_slots']>();

/** Multiple quants are one family, not copies of the model picker entry. */
export function groupRecipes(audio: NativeProfile[], hotstep: NativeProfile[], acemusic: NativeProfile[] = [], bridge: NativeProfile[] = []) {
  const families = new Map<string, RecipeFamily>();
  for (const [engine, profiles] of [['audio.cpp', audio], ['hotstep', hotstep], ['acemusic-cpp', acemusic], ['recipe-v1', bridge]] as const) {
    for (const profile of profiles) {
      const recipe = profile.recipe;
      if (!recipe) continue;
      if (engine === 'hotstep' && nativeFlash(recipe)) flashSlots.set(recipe, profile.adapter_slots);
      const value = recipeKey(recipe);
      let family = families.get(value);
      if (!family) {
        family = { value, label: recipe.title, routes: [], ready: false, experimental: true };
        families.set(value, family);
      }
      family.ready ||= profile.ready;
      family.experimental &&= profile.status === 'experimental';
      const label = recipeEngineName(engine, recipe);
      const key = JSON.stringify([engine, recipe.engine_key || catalogueEngineName(engine, recipe)]);
      let route = family.routes.find(r => r.key === key);
      if (!route) {
        route = { key, engine, label, profiles: [] };
        family.routes.push(route);
      }
      route.profiles.push({ ...profile, recipe });
    }
  }
  return families;
}

export function recipeVariantAvailable(profile: RecipeProfile) {
  return profile.ready || profile.installable !== false;
}

export function preferredRoute(routes: RecipeRoute[], remembered?: string) {
  return routes.find(route => route.key === remembered && route.profiles.some(recipeVariantAvailable))
    ?? routes.find(route => route.profiles.some(p => p.recipe.default_for_family && recipeVariantAvailable(p)))
    ?? routes.find(route => route.profiles.some(p => p.ready))
    ?? routes.find(route => route.profiles.some(recipeVariantAvailable))
    ?? routes[0];
}

export function preferredVariant(route: RecipeRoute, remembered?: string) {
  return route.profiles.find(p => p.id === remembered && recipeVariantAvailable(p))
    ?? route.profiles.find(p => p.recipe.default_for_family && recipeVariantAvailable(p))
    ?? route.profiles.find(p => p.ready && p.recommended)
    ?? route.profiles.find(p => p.recommended && recipeVariantAvailable(p))
    ?? route.profiles.find(p => p.ready)
    ?? route.profiles.find(recipeVariantAvailable)
    ?? route.profiles[0];
}

export function fieldLabel(field: RecipeField, language: Language) {
  return field.label[language] || field.label.en || field.key;
}

export function parameterOptions(field: RecipeField, adapters: string[]) {
  return field.key === 'adapter' ? ['', ...adapters] : field.options ?? [];
}

function controllingValue(recipe: MusicRecipe, draft: RecipeParameters, key: string) {
  const source = recipe.fields.find(field => field?.key === key);
  return source && recipeValue(source, draft[key] ?? source.default);
}

export function hissReductionUnavailable(recipe: MusicRecipe, draft: RecipeParameters) {
  return recipe.family === 'ace_music' && recipe.adapter_runtime === 'flash-corpus' && recipe.adapters
    && Boolean(controllingValue(recipe, draft, 'adapter'))
    && recipe.fields.some(field => field?.key === 'hissy_strength');
}

function nativeFlash(recipe: MusicRecipe) {
  return recipe.family === 'ace_music' && recipe.adapter_runtime === 'flash-server';
}

export function flashPluginField(recipe: MusicRecipe, field: RecipeField) {
  return nativeFlash(recipe) && field.group === 'flash_plugins';
}

function hiddenPlanStrength(recipe: MusicRecipe, adapter: RecipeValue | undefined) {
  return flashSlots.has(recipe) && (typeof adapter !== 'string' || flashSlots.get(recipe)?.[adapter] !== 'lm');
}

export function activeRecipeFields(recipe: MusicRecipe, draft: RecipeParameters) {
  const flashCorpus = recipe.adapter_runtime === 'flash-corpus';
  const rendersOffline = flashCorpus && Boolean(draft.adapter);
  const adapter = recipe.adapters && controllingValue(recipe, draft, 'adapter');
  return recipe.fields.filter(field => {
    if (!field) return false;
    if (field.key === 'flash_shift' && flashPluginField(recipe, field)) {
      const scheduler = controllingValue(recipe, draft, 'flash_scheduler');
      if (!scheduler || scheduler === 'native') return false;
    }
    if (nativeFlash(recipe) && field.group === 'adapter_mix'
      && (!adapter || (field.key === 'adapter_plan' && hiddenPlanStrength(recipe, adapter)))) return false;
    if (field.key === 'hissy_strength' && hissReductionUnavailable(recipe, draft)) return false;
    if (field.key === 'auto_duration' && (recipe.family !== 'ace_music' || field.type !== 'boolean')) return false;
    if (field.key === 'stream' && rendersOffline) return false;
    if (field.key === 'redo' && (flashCorpus || recipe.family === 'ace_music')
      && (rendersOffline || controllingValue(recipe, draft, 'stream') !== true)) return false;
    return !field.when || Object.entries(field.when).every(([key, expected]) =>
      controllingValue(recipe, draft, key) === expected);
  });
}

export function recipeDefault(field: RecipeField, recipe: MusicRecipe, draft: RecipeParameters) {
  const rule = field.default_when;
  if (rule && controllingValue(recipe, draft, rule.key) === rule.equals) {
    return rule.value;
  }
  return field.default;
}

/** A preset may have materialised the old default. Keep explicit edits (numeric
 * inputs are strings), but let unchanged values follow the new mode. */
export function recipeFieldChange(recipe: MusicRecipe, draft: RecipeParameters, key: string, value: RecipeValue) {
  const change: RecipeParameters = { [key]: value };
  const updated = { ...draft, ...change };
  for (const field of recipe.fields) {
    if (field.default_when?.key !== key || field.key === key || !Object.hasOwn(draft, field.key)) continue;
    const previous = recipeDefault(field, recipe, draft);
    const next = recipeDefault(field, recipe, updated);
    if (draft[field.key] === previous && previous !== next) change[field.key] = next;
  }
  return change;
}

// Older installed recipes persisted boolean choices; a new select must keep an explicit off.
export function recipeValue(field: RecipeField, value: RecipeValue): RecipeValue {
  if (field.type === 'select' && typeof value === 'boolean'
    && field.options?.includes('on') && field.options.includes('off')) return value ? 'on' : 'off';
  return value;
}

export function recipeParameters(recipe: MusicRecipe, draft: RecipeParameters = {}) {
  const adapter = draft.adapter ?? recipe.fields.find(field => field.key === 'adapter')?.default;
  return Object.fromEntries(activeRecipeFields(recipe, draft).flatMap(field => {
    if ((field.key === 'adapter' || field.key === 'adapter_scale') && !recipe.adapters) return [];
    if (field.key === 'adapter_scale' && !adapter) return [];
    const fallback = recipeDefault(field, recipe, draft);
    const value = recipeValue(field, Object.hasOwn(draft, field.key) ? draft[field.key] : fallback);
    if (field.key === 'adapter' && !value) return [];
    if (field.type === 'integer' || field.type === 'number') {
      return [[field.key, value === '' ? fallback : Number(value)]];
    }
    return [[field.key, value]];
  })) as RecipeParameters;
}

const portableRecipeKeys = new Set([
  'auto_duration', 'generate_score', 'bpm', 'keyscale', 'timesignature', 'language', 'lm_seed', 'steps', 'sampler_mode', 'depth',
]);

const nativePlanKeys = new Set(['plan_caption', 'plan_caption_prompt', 'plan_trigger_1', 'plan_trigger_2']);

type RecipeTransferOptions = { legacy?: Record<string, unknown>; outputFormat?: string };

// Transfer musical choices, not backend flags or model-specific render data.
export function reuseRecipeInputs(target: MusicRecipe, source: MusicRecipe | undefined,
  values: RecipeParameters | undefined, duration: string | undefined, seed: string | undefined,
  options: RecipeTransferOptions = {}) {
  const parameters: RecipeParameters = {};
  const draft = values ?? {};
  const matching = source?.family === target.family ? source : undefined;
  const activeSource = new Map(matching ? activeRecipeFields(matching, draft).map(field => [field.key, field] as const) : []);
  const legacy = target.family === 'ace_music' ? options.legacy : undefined;
  const legacyMeter = typeof legacy?.timesignature === 'string' ? legacy.timesignature.trim() : '';
  const legacyValues: Record<string, unknown> = {
    bpm: legacy?.bpm, keyscale: legacy?.keyscale, language: legacy?.vocal_language, lm_seed: legacy?.lm_seed,
    timesignature: /^[1-9]\d*\/[1-9]\d*$/.test(legacyMeter) ? legacyMeter : undefined,
  };
  for (const field of target.fields) {
    const key = field.key;
    if (flashPluginField(target, field)) {
      const sourceField = activeSource.get(key);
      if (!matching || !sourceField || !flashPluginField(matching, sourceField)) continue;
      // Plugin indices can change between catalogues; match the controlling name too.
      if (sourceField.when?.flash_solver !== field.when?.flash_solver
        || sourceField.when?.flash_scheduler !== field.when?.flash_scheduler) continue;
    } else if (nativePlanKeys.has(key)) {
      if (!matching || !nativeFlash(matching) || !nativeFlash(target)) continue;
    } else if (key === 'duration_mode') {
      if (matching?.family !== 'ace_music' || field.type !== 'select'
        || (draft[key] !== 'target' && draft[key] !== 'limit')) continue;
    } else if (!portableRecipeKeys.has(key) && !/^(plan|abc|music)_sampling_/.test(key)) continue;
    const declared = matching?.fields.some(candidate => candidate.key === key);
    if (declared) {
      const sourceField = activeSource.get(key);
      if (!sourceField || !Object.hasOwn(draft, key)) continue;
      if (sourceField.type !== field.type) {
        if (target.family !== 'ace_music') continue;
        const types = [sourceField.type, field.type];
        const compatible = (key === 'bpm' && types.includes('integer') && types.includes('number'))
          || (key === 'language' && types.includes('select') && types.includes('text'));
        if (!compatible) continue;
      }
    }
    const raw = declared ? draft[key] : legacyValues[key];
    const numeric = field.type === 'number' || field.type === 'integer';
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') continue;
    if (typeof raw === 'string' && !raw.trim() && (numeric || !declared)) continue;
    const value = numeric && typeof raw === 'string' ? Number(raw) : raw;
    const entry: RecipeParameters = { [key]: value };
    if (key === 'plan_caption_prompt' && value === true && typeof draft.plan_caption === 'string') {
      entry.plan_caption = draft.plan_caption;
    }
    if (declared && matching && invalidFields(matching, entry, []).length) continue;
    if (!invalidFields(target, entry, []).length) parameters[key] = value;
  }
  const activeKeys = new Set(activeRecipeFields(target, parameters).map(field => field.key));
  for (const key of Object.keys(parameters)) {
    if (!activeKeys.has(key)) delete parameters[key];
  }
  if (parameters.plan_caption_prompt === true && !parameters.plan_caption) delete parameters.plan_caption_prompt;
  const seconds = Number(duration);
  const format = options.outputFormat;
  return {
    duration_seconds: Number.isFinite(seconds) && seconds >= target.min_seconds && seconds <= target.max_seconds
      ? duration : String(target.default_seconds),
    seed: seed ?? '',
    parameters,
    ...(format === 'flac' || format === 'mp3' || format === 'wav32' ? { output_format: format } : {}),
  };
}

export function invalidFields(recipe: MusicRecipe, parameters: RecipeParameters, adapters: string[]) {
  return recipe.fields.filter(field => {
    if (!Object.hasOwn(parameters, field.key)) return false;
    if (nativeFlash(recipe) && field.group === 'adapter_mix' && (!recipe.adapters || !parameters.adapter)) return false;
    if (field.key === 'adapter_plan' && hiddenPlanStrength(recipe, parameters.adapter)) return false;
    const value = parameters[field.key];
    if (recipe.family === 'ace_music') {
      if (field.key === 'pipeline_overlap' && value === 'on' && parameters.stage_release === true) return true;
      if (nativeFlash(recipe) && field.group === 'arrangement') {
        if (field.key === 'bpm' && typeof value === 'number' && value !== -1 && (value < 0.08 || value > 300)) return true;
        if (typeof value === 'string' && ['plan_caption', 'keyscale', 'timesignature'].includes(field.key)
          && (value.includes('<think>') || value.includes('</think>') || value.includes('<|'))) return true;
        if (typeof value === 'string' && ['keyscale', 'language', 'timesignature'].includes(field.key)) {
          if (/[\r\n\u0085\u2028\u2029]/.test(value) || new TextEncoder().encode(value).length > 512) return true;
          if (field.key === 'language' && value !== '' && !/^[a-zA-Z]{2,3}$/.test(value)) return true;
        }
        if (field.key === 'plan_caption_prompt' && value === true
          && (typeof parameters.plan_caption !== 'string' || !parameters.plan_caption.trim())) return true;
        if (field.key === 'plan_caption' && typeof value === 'string') {
          const caption = value.trim();
          if (Array.from(value).length > 2048 || /^(n\/a|none|null|~|-1)$/i.test(caption)) return true;
        }
      }
      if (parameters.auto_duration === true && (field.key === 'plan' || field.key === 'music_tokens')
        && typeof value === 'string' && value.trim()
        && recipe.fields.some(candidate => candidate.key === 'auto_duration' && candidate.type === 'boolean')) return true;
      if (field.key === 'bpm' && value === 0) return true;
      if (field.key === 'music_tokens' && typeof value === 'string' && value.trim()) {
        const codes = value.trim().split(',');
        if (codes.length > 15000 || codes.some(code => !/^\+?\d+$/.test(code.trim()) || Number(code) >= 32768)) return true;
      }
      if (field.key === 'plan' && typeof parameters.music_tokens === 'string'
        && parameters.music_tokens.trim() && (typeof value !== 'string' || !value.trim())) return true;
    }
    if (field.key === 'adapter') return typeof value !== 'string' || !adapters.includes(value);
    switch (field.type) {
      case 'boolean': return typeof value !== 'boolean';
      case 'text':
      case 'multiline': return typeof value !== 'string' || value.includes('\0')
        || new TextEncoder().encode(value).length > (field.type === 'text' ? 4096 : 98304);
      case 'select': return !parameterOptions(field, adapters).includes(String(value));
      case 'integer':
      case 'number':
        return typeof value !== 'number' || !Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))
          || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity);
    }
  });
}
