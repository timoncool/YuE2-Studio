import type { NativeProfile } from './nativeMusicProfiles';
import type { Language } from '../i18n/translations';
import type { Song } from '../types';

/** A catalogue recipe describes controls, never executable UI, scripts or arbitrary request keys. */
export type RecipeValue = string | number | boolean;
export type RecipeParameters = Record<string, RecipeValue>;
export type RecipeField = {
  key: string;
  label: Record<string, string>;
  type: 'boolean' | 'select' | 'number' | 'integer' | 'text';
  default: RecipeValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
};

export type MusicRecipe = {
  family: string;
  title: string;
  variant: string;
  engine_title?: string;
  attribution?: { name: string; url: string; license: string };
  lyrics: boolean;
  abc: boolean;
  adapters: boolean;
  min_seconds: number;
  max_seconds: number;
  default_seconds: number;
  fields: RecipeField[];
  presets?: { label: Record<string, string>; parameters: RecipeParameters }[];
  hf_queries?: string[];
  trainer?: string | null;
};

export type RecipeEngine = 'audio.cpp' | 'hotstep';
export type RecipeProfile = NativeProfile & { recipe: MusicRecipe };
export type RecipeRoute = { key: string; engine: RecipeEngine; label: string; profiles: RecipeProfile[] };
export type RecipeFamily = { value: string; label: string; routes: RecipeRoute[]; ready: boolean; experimental: boolean };

export const recipeKey = (recipe: MusicRecipe) => 'recipe:' + recipe.family;
export const recipeEngineName = (engine: RecipeEngine, recipe: MusicRecipe) =>
  recipe.engine_title || (engine === 'audio.cpp' ? 'audio.cpp' : 'HOT-Step');

/** Saved songs retain the model and runtime name even if the catalogue changes. */
export function songRecipe(song: Song) {
  const engine = song.ditModel;
  const recipe = song.generationParams?.recipe as MusicRecipe | undefined;
  if ((engine !== 'hotstep' && engine !== 'audio.cpp') || typeof recipe?.title !== 'string'
    || typeof recipe.variant !== 'string' || !Array.isArray(recipe.fields)) return;
  const name = [recipe.title, recipeEngineName(engine, recipe)].filter(Boolean).join(' · ');
  const label = [recipe.title, recipe.variant, recipeEngineName(engine, recipe)].filter(Boolean).join(' · ');
  return { name, label, recipe };
}

/** Multiple quants are one family, not copies of the model picker entry. */
export function groupRecipes(audio: NativeProfile[], hotstep: NativeProfile[]) {
  const families = new Map<string, RecipeFamily>();
  for (const [engine, profiles] of [['audio.cpp', audio], ['hotstep', hotstep]] as const) {
    for (const profile of profiles) {
      const recipe = profile.recipe;
      if (!recipe) continue;
      const value = recipeKey(recipe);
      let family = families.get(value);
      if (!family) {
        family = { value, label: recipe.title, routes: [], ready: false, experimental: true };
        families.set(value, family);
      }
      family.ready ||= profile.ready;
      family.experimental &&= profile.status === 'experimental';
      const label = recipeEngineName(engine, recipe);
      let route = family.routes.find(r => r.engine === engine && r.label === label);
      if (!route) {
        route = { key: JSON.stringify([engine, label]), engine, label, profiles: [] };
        family.routes.push(route);
      }
      route.profiles.push({ ...profile, recipe });
    }
  }
  return families;
}

export function preferredVariant(route: RecipeRoute, remembered?: string) {
  return route.profiles.find(p => p.id === remembered)
    ?? route.profiles.find(p => p.ready && p.recommended)
    ?? route.profiles.find(p => p.ready)
    ?? route.profiles.find(p => p.recommended)
    ?? route.profiles[0];
}

export function fieldLabel(field: RecipeField, language: Language) {
  return field.label[language] || field.label.en || field.key;
}

export function parameterOptions(field: RecipeField, adapters: string[]) {
  return field.key === 'adapter' ? ['', ...adapters] : field.options ?? [];
}

export function recipeParameters(recipe: MusicRecipe, draft: RecipeParameters = {}) {
  const adapter = draft.adapter ?? recipe.fields.find(field => field.key === 'adapter')?.default;
  return Object.fromEntries(recipe.fields.flatMap(field => {
    if ((field.key === 'adapter' || field.key === 'adapter_scale') && !recipe.adapters) return [];
    if (field.key === 'adapter_scale' && !adapter) return [];
    const value = Object.hasOwn(draft, field.key) ? draft[field.key] : field.default;
    if (field.key === 'adapter' && !value) return [];
    if (field.type === 'integer' || field.type === 'number') {
      return [[field.key, value === '' ? field.default : Number(value)]];
    }
    return [[field.key, value]];
  })) as RecipeParameters;
}

export function invalidFields(recipe: MusicRecipe, parameters: RecipeParameters, adapters: string[]) {
  return recipe.fields.filter(field => {
    if (!Object.hasOwn(parameters, field.key)) return false;
    const value = parameters[field.key];
    if (field.key === 'adapter') return typeof value !== 'string' || !adapters.includes(value);
    switch (field.type) {
      case 'boolean': return typeof value !== 'boolean';
      case 'text': return typeof value !== 'string';
      case 'select': return !parameterOptions(field, adapters).includes(String(value));
      case 'integer':
      case 'number':
        return typeof value !== 'number' || !Number.isFinite(value) || (field.type === 'integer' && !Number.isInteger(value))
          || value < (field.min ?? -Infinity) || value > (field.max ?? Infinity);
    }
  });
}
