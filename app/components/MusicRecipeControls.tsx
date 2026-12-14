import { useEffect, useState } from 'react';
import type { Song } from '../types';
import { useLibrarySongs } from '../services/studioQueries';
import { fetchTraining } from '../services/training';
import { SecondaryButton } from './kit/Buttons';
import Combobox from './kit/Combobox';
import { useI18n } from '../context/I18nContext';
import { recipeText } from '../i18n/musicRecipes';
import { musicSourceStrings, nativeMusicSourceStrings } from '../i18n/musicSource';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { fieldLabel, parameterOptions, type MusicRecipe, type RecipeField, type RecipeParameters, type RecipeRoute } from '../services/musicRecipes';
import { CatalogSegments } from './kit/Catalog';
import { Select } from './kit/Select';
import { Switch } from './kit/Switch';

export function RecipeAttribution({ recipe }: { recipe: MusicRecipe }) {
  const { language } = useI18n();
  const credit = recipe.attribution;
  if (!credit) return null;
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
    {/^https:\/\//i.test(credit.url)
      ? <a className="underline" href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>
      : credit.name}
    {/^https:\/\//i.test(credit.license) && <a className="underline" href={credit.license} target="_blank" rel="noreferrer">
      {nativeMusicSourceStrings[language].modelLicense}
    </a>}
  </div>;
}

export function RecipePicker({ routes, route, selected, onSelect, control }: {
  routes: RecipeRoute[]; route: RecipeRoute; selected: string;
  onSelect: (route: RecipeRoute, profile?: string) => void; control: string;
}) {
  const { language } = useI18n();
  const text = nativeModelSetStrings[language];
  const engine = musicSourceStrings[language].engine;
  return <>
    {routes.length > 1 && <div className="space-y-1.5">
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{engine}</p>
      <CatalogSegments<string> fill label={engine} value={route.key} options={routes.map(r => ({ value: r.key, label: r.label }))}
        onChange={key => { const next = routes.find(r => r.key === key); if (next) onSelect(next); }} />
    </div>}
    <label className="block space-y-1 text-xs">
      <span>{text.quality}</span>
      <Select<string> label={text.quality} value={selected} inputClassName={control} onChange={id => onSelect(route, id)}
        options={route.profiles.map(profile => ({
          value: profile.id,
          label: [profile.recipe.variant, profile.recommended && text.recommended, profile.ready && text.ready].filter(Boolean).join(' · '),
        }))} />
    </label>
  </>;
}

export function RecipeScorePicker({ control, disabled, onPick }: {
  control: string; disabled: boolean; onPick: (score: string, song: Song) => void;
}) {
  const { language } = useI18n();
  const text = recipeText[language];
  const { data } = useLibrarySongs();
  const scores = (data ?? []).flatMap(song => {
    const settings = song.generationParams;
    const choices = [settings?.abc, settings?.input_abc];
    return choices.flatMap((score, index) =>
      typeof score === 'string' && score.trim() && (!index || score !== choices[0])
        ? [{ value: JSON.stringify([song.id, index]), song, score: score.trim(),
          label: index ? song.title + ' · ' + text.inputScore : song.title, search: song.style, cover: song.coverUrl || null }]
        : []);
  });
  if (!scores.length) return null;
  return <Combobox className="mt-2" value="" label={text.libraryScore} placeholder={text.libraryScore} options={scores}
    disabled={disabled} inputClassName={control} onChange={value => {
      const entry = scores.find(item => item.value === value);
      if (entry) onPick(entry.score, entry.song);
    }} />;
}

function AvailableTrainer({ id }: { id: string }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  useEffect(() => {
    let active = true;
    void fetchTraining().then(state => {
      if (active) setName(state.trainers?.find(trainer => trainer.id === id)?.label ?? '');
    }).catch(() => { /* No advertised trainer until the local catalogue confirms it. */ });
    return () => { active = false; };
  }, [id]);
  return name ? <p className="col-span-2 text-xs">{t('training')} · {name}</p> : null;
}

export function MusicRecipeControls({ recipe, draft, adapters, invalid, onChange, control, directory, onRefresh }: {
  recipe: MusicRecipe; draft: RecipeParameters; adapters: string[]; invalid: RecipeField[];
  onChange: (parameters: RecipeParameters) => void; control: string; directory?: string; onRefresh: () => void;
}) {
  const { language, t } = useI18n();
  const adapter = draft.adapter ?? recipe.fields.find(field => field.key === 'adapter')?.default;
  const optionText = (key: string, value: string) => {
    if (key === 'adapter' && !value) return recipeText[language].noAdapter;
    if (value === 'auto') return t('auto');
    if (key === 'language' && /^[a-z]{2,3}$/i.test(value) && typeof Intl.DisplayNames === 'function') {
      return new Intl.DisplayNames([language], { type: 'language' }).of(value) ?? value;
    }
    return value;
  };
  return <div className="mb-3 grid grid-cols-2 items-end gap-3">
    {Boolean(recipe.presets?.length) && <div className="col-span-2 flex flex-wrap items-center gap-2" role="group"
      aria-label={recipeText[language].presets}>
      {recipe.presets.map((preset, index) => <SecondaryButton key={index} onClick={() => onChange(preset.parameters)}>
        {preset.label[language] || preset.label.en}
      </SecondaryButton>)}
    </div>}
    {recipe.fields.map(field => {
      const { key, type } = field;
      if ((key === 'adapter' || key === 'adapter_scale') && (!recipe.adapters || (!adapters.length && !adapter))) return null;
      if (key === 'adapter_scale' && !adapter) return null;
      const label = fieldLabel(field, language);
      const value = draft[key] ?? field.default;
      const set = (next: string | boolean) => onChange({ [key]: next });
      if (type === 'boolean') return <div className="col-span-2" key={key}>
        <Switch label={label} checked={value === true} onChange={set} />
      </div>;
      const options = parameterOptions(field, adapters);
      const choice = type === 'select' || key === 'adapter';
      return <label key={key} className="min-w-0 space-y-1 text-xs">
        <span>{label}</span>
        {choice ? <Select<string> label={label} inputClassName={control} value={String(value)}
          options={[
            ...(!options.includes(String(value)) ? [{ value: String(value), label: String(value), disabled: true }] : []),
            ...options.map(next => ({ value: next, label: optionText(key, next) })),
          ]}
          onChange={next => set(next)} />
          : <input type={type === 'text' ? 'text' : 'number'} className={control}
              aria-invalid={invalid.includes(field) || undefined} value={String(value)}
              min={field.min} max={field.max} step={field.step ?? (type === 'integer' ? 1 : 'any')}
              placeholder={String(field.default)} onChange={event => set(event.target.value)} />}
      </label>;
    })}
    {recipe.adapters && <div className="col-span-2 space-y-2 text-xs text-zinc-600 dark:text-zinc-300">
      {directory && <p>{recipeText[language].adapterFolder} <code className="block select-text break-all">
        {directory.replace(/[\\/]+$/, '')}{directory.includes('\\') ? '\\' : '/'}adapters
      </code></p>}
      <div className="flex flex-wrap items-center gap-2">
        <SecondaryButton onClick={onRefresh}>{t('refresh')}</SecondaryButton>
        {Boolean(recipe.hf_queries?.length) && <span>{recipeText[language].search}:</span>}
        {recipe.hf_queries?.map(query => <a key={query} target="_blank" rel="noreferrer" className="underline"
          href={'https://huggingface.co/models?search=' + encodeURIComponent(query)}>{query} ↗</a>)}
      </div>
    </div>}
    {recipe.trainer && <AvailableTrainer key={recipe.trainer} id={recipe.trainer} />}
  </div>;
}
