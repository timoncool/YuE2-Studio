import { ruFixSettings } from '../i18n/ruFixSettings';
import { translations, type Language, type TranslationKey } from '../i18n/translations';

export type ModelComponent = {
  id: string;
  kind: string;
  filename: string;
  bytes: number;
  sha256: string;
  /** The file at its pinned revision on Hugging Face, and the same on HF-Mirror. */
  url?: string;
  mirror_url?: string;
  /** What a stopped download of it left on disk; the next download resumes it. */
  partial_bytes?: number;
};

/** What stopped downloads of the files not yet installed left on disk, and how much those files take whole. */
export function partialOnDisk(components: ModelComponent[], missing: string[]): { done: number; total: number } {
  const unfinished = components.filter((component) => missing.includes(component.id) && (component.partial_bytes ?? 0) > 0);
  return {
    done: unfinished.reduce((sum, component) => sum + (component.partial_bytes ?? 0), 0),
    total: unfinished.reduce((sum, component) => sum + component.bytes, 0),
  };
}

/** Every runnable set has one of each. */
export const REQUIRED_KINDS = ['backbone', 'vae'] as const;
/** A decoder alone that decodes in place of the VAE's own; SheetSage2, without which the studio generates but cannot transcribe covers. */
export const OPTIONAL_KINDS = ['vae-decoder', 'transcriber'] as const;
export const COMPONENT_KINDS = [...REQUIRED_KINDS, ...OPTIONAL_KINDS] as const;
/** In every set and never a choice: the decoder companion every render merges. */
export const ALWAYS_KINDS = ['companion'] as const;

/** The names of the models themselves, the same in every language. */
const modelNames: Record<'vae' | 'transcriber' | 'transcriber-base', string> = {
  vae: 'VAE',
  transcriber: 'SheetSage2',
  'transcriber-base': 'MERT-v2',
};

/** What a component is for, in the window's language; a kind the window does not know is named as an other component. */
export const componentKindLabel = (kind: string, language: Language) => {
  const words = ruFixSettings[language];
  if (Object.hasOwn(modelNames, kind)) return modelNames[kind as keyof typeof modelNames];
  switch (kind) {
    case 'backbone': return words.modelRoleBackbone;
    case 'vae-decoder': return words.modelRoleDecoder;
    case 'companion': return words.modelRoleCompanion;
    default: return words.modelRoleUnknown;
  }
};

export const isOptionalKind = (kind: string) => (OPTIONAL_KINDS as readonly string[]).includes(kind);

export const componentPrecision = (component: ModelComponent) => {
  // Ruach Studio's decoders are F32 like the set's own VAE, so they are told apart by name
  const ruach = component.filename.match(/VAE-RS-x3_(v\d+)-F32\.gguf$/i)?.[1];
  if (ruach) return `RS x3 ${ruach} · F32`;
  // the GGUF files end in -<ggml type>.gguf, the companion in _v<version>.safetensors
  const quant = component.filename.match(/-([A-Z0-9_]+)\.gguf$/i)?.[1];
  if (quant) return quant.toUpperCase();
  return component.filename.match(/_(v\d+)\.safetensors$/i)?.[1] || component.id;
};

export const componentsByKind = (components: ModelComponent[]) =>
  COMPONENT_KINDS.map((kind) => ({ kind, optional: isOptionalKind(kind), components: components.filter((component) => component.kind === kind) }));

/** The ids of a runnable set, or null while a required role is still unchosen. */
export const completeCustomComponentIds = (components: ModelComponent[], selectedByKind: Record<string, string>) => {
  const ids: string[] = [];
  for (const kind of COMPONENT_KINDS) {
    const id = selectedByKind[kind];
    if (!id) {
      if (isOptionalKind(kind)) continue;
      return null;
    }
    const component = components.find((entry) => entry.id === id);
    if (!component || component.kind !== kind) return null;
    ids.push(id);
  }
  const head = components.find((component) => component.id === selectedByKind.transcriber);
  // the transcriber head reads MERT from the file of its own precision beside it
  const base = head && components.find((component) => component.kind === 'transcriber-base' && componentPrecision(component) === componentPrecision(head));
  if (base) ids.push(base.id);
  for (const component of components) {
    if ((ALWAYS_KINDS as readonly string[]).includes(component.kind)) ids.push(component.id);
  }
  return ids;
};

export const selectedComponentBytes = (components: ModelComponent[], ids: string[] | null) =>
  ids?.reduce((total, id) => total + (components.find((component) => component.id === id)?.bytes || 0), 0) || 0;

/** The set's name in the UI language; a set the studio has no name for keeps the server's. */
export function profileLabel(t: (key: TranslationKey) => string, profile: { id: string; label: string }): string {
  const key = `profile_${profile.id}`;
  return key in translations.en ? t(key as TranslationKey) : profile.label;
}

/** What the setup status says sings: the chosen set, a set of the person's own components, or none. */
export interface SetupChoice {
  selected_profile_id?: string | null;
  selected_component_ids?: string[] | null;
  /** The person's own YuE2 file the engine runs in place of the set's backbone. */
  own_model?: string | null;
  /** The community model that file is, by language. */
  own_model_name?: Record<string, string> | null;
}

/** The set the studio sings with, as every place of the window names it; the own model is named first when it
 *  sings in place of the set's backbone. */
export function setupLabel(t: (key: TranslationKey) => string, language: string, setup: SetupChoice | null | undefined): string {
  const say = t as unknown as (key: string) => string;
  const set = setup?.selected_profile_id
    ? profileLabel(t, { id: setup.selected_profile_id, label: setup.selected_profile_id })
    : setup?.selected_component_ids?.length ? t('customSet') : t('noProfile');
  const own = setup?.own_model ? setup.own_model_name?.[language] ?? setup.own_model_name?.en ?? setup.own_model : null;
  return own ? `${say('ownModelRow')}: ${own} · ${set}` : set;
}
