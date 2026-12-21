import { useEffect, useState } from 'react';
import type { Song } from '../types';
import { useLibrarySongs } from '../services/studioQueries';
import { fetchTraining } from '../services/training';
import { SecondaryButton } from './kit/Buttons';
import Combobox from './kit/Combobox';
import { useI18n } from '../context/I18nContext';
import { offlineAdapterHint, offlineHissHint, recipeText } from '../i18n/musicRecipes';
import { musicSourceStrings, nativeMusicSourceStrings } from '../i18n/musicSource';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { activeRecipeFields, fieldLabel, flashPluginField, hissReductionUnavailable, parameterOptions, recipeDefault, recipeFieldChange, recipeValue, recipeVariantAvailable, type MusicRecipe, type RecipeField, type RecipeParameters, type RecipeRoute } from '../services/musicRecipes';
import flashPlugins from '../services/hotFlashPlugins.json';
import { Disclosure } from './kit/Disclosure';
import { CatalogSegments } from './kit/Catalog';
import { Select } from './kit/Select';
import { Switch } from './kit/Switch';
import { FieldLabel } from './kit/FieldLabel';
import { SliderField } from './kit/SliderField';
import { recipeFieldHint } from '../i18n/recipeFieldHints';
import { durationLabels } from './FlashDuration';

const pluginText = {
  en: { native: 'Native', replaces: 'This solver replaces the main sampler.' },
  ru: { native: 'Штатный', replaces: 'Этот алгоритм заменяет основной сэмплер.' },
  zh: { native: '原生', replaces: '此求解器将替代主采样器。' },
  ja: { native: '標準', replaces: 'メインサンプラーの代わりにこのソルバーを使用します。' },
  ko: { native: '기본', replaces: '이 솔버가 주 샘플러를 대체합니다.' },
  pt: { native: 'Nativo', replaces: 'Este algoritmo substitui o amostrador principal.' },
  hu: { native: 'Beépített', replaces: 'Ez az algoritmus váltja fel a fő mintavételezőt.' },
  de: { native: 'Standard', replaces: 'Dieser Solver ersetzt den Hauptsampler.' },
  sl: { native: 'Vgrajeni', replaces: 'Ta algoritem nadomesti glavni vzorčevalnik.' },
};

export function RecipeAttribution({ recipe }: { recipe: MusicRecipe }) {
  const credit = recipe.attribution;
  if (!credit) return null;
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
    {/^https:\/\//i.test(credit.url)
      ? <a className="underline" href={credit.url} target="_blank" rel="noreferrer">{credit.name}</a>
      : credit.name}
  </div>;
}

export function RecipePromptExamples({ recipe, onPick }: {
  recipe: MusicRecipe; onPick: (style: string) => void;
}) {
  const { language } = useI18n();
  const hint = recipe.prompt_guide?.[language] || recipe.prompt_guide?.en;
  if (!hint && !recipe.examples?.length) return null;
  return <div className="mt-2 space-y-2">
    {hint && <p className="text-xs text-zinc-600 dark:text-zinc-300">{hint}</p>}
    {Boolean(recipe.examples?.length) && <div className="flex flex-wrap gap-2">
      {recipe.examples?.map(example => <SecondaryButton key={example.style} title={example.style}
        onClick={() => onPick(example.style)}>
        {example.label[language] || example.label.en}
      </SecondaryButton>)}
    </div>}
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
      <CatalogSegments<string> fill label={engine} value={route.key} options={routes.map(r => {
        if (r.profiles[0].recipe.family !== 'ace_music') return { value: r.key, label: r.label };
        const available = r.profiles.filter(recipeVariantAvailable);
        const isKing = (id: string) => r.engine === 'hotstep' && id.startsWith('hotstep-flash-king-');
        const details = new Set(available.map(({ id, recipe }) => isKing(id)
          ? recipe.variant.replace(/^King (Balance|Diverse) · /, '') : recipe.variant));
        const capabilities = r.key === route.key && isKing(selected)
          ? available.filter(profile => profile.id === selected) : available;
        if (capabilities.some(profile => profile.recipe.adapters)) details.add('LoRA');
        if (capabilities.some(profile => profile.recipe.abc)) details.add('ABC');
        return {
          value: r.key,
          label: r.engine === 'hotstep' ? 'HOT-Step-CPP' : r.label,
          detail: [...details].join(' · '),
        };
      })}
        onChange={key => { const next = routes.find(r => r.key === key); if (next) onSelect(next); }} />
    </div>}
    <label className="block space-y-1 text-xs">
      <span>{text.quality}</span>
      <Select<string> label={text.quality} value={selected} inputClassName={control} onChange={id => onSelect(route, id)}
        options={route.profiles.map(profile => {
          const available = recipeVariantAvailable(profile);
          return {
            value: profile.id,
            disabled: !available,
            label: [profile.recipe.variant, available && profile.recommended && text.recommended,
              profile.ready ? text.ready : !available && nativeMusicSourceStrings[language].unavailable].filter(Boolean).join(' · '),
          };
        })} />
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

export function MusicRecipeControls({ recipe, draft, adapters, adapterSlots, invalid, onChange, control, directory, onRefresh, separateDuration }: {
  separateDuration?: boolean;
  recipe: MusicRecipe; draft: RecipeParameters; adapters: string[]; adapterSlots?: Record<string, 'lm' | 'dit'>; invalid: RecipeField[];
  onChange: (parameters: RecipeParameters) => void; control: string; directory?: string; onRefresh: () => void;
}) {
  const { language, t } = useI18n();
  const adapter = draft.adapter ?? recipe.fields.find(field => field.key === 'adapter')?.default;
  const hideAdapterPlan = recipe.family === 'ace_music' && recipe.adapter_runtime === 'flash-server'
    && (typeof adapter !== 'string' || adapterSlots?.[adapter] !== 'lm');
  const optionText = (field: RecipeField, value: string) => {
    const { key } = field;
    if (flashPluginField(recipe, field) && (key === 'flash_solver' || key === 'flash_scheduler')) {
      if (value === 'native') return pluginText[language].native;
      const plugins = key === 'flash_solver' ? flashPlugins.solvers : flashPlugins.schedulers;
      return plugins.find(plugin => plugin.name === value)?.display ?? value;
    }
    if (key === 'sampler_mode') {
      if (value === 'midpoint') return 'Midpoint (Mid)';
      if (value === 'ab3') return 'AB3';
      if (value === 'euler') return 'Euler';
      return value;
    }
    if (key === 'adapter') {
      if (!value) return recipeText[language].noAdapter;
      const slot = adapterSlots?.[value];
      return slot === 'lm' || slot === 'dit' ? value + ' · ' + recipeText[language].adapterSlot[slot] : value;
    }
    if (recipe.family === 'ace_music' && key === 'duration_mode' && (value === 'target' || value === 'limit')) {
      return durationLabels[language][value];
    }
    if (key === 'low_vram' && (value === 'on' || value === 'off')) {
      const modes = { en: ['On', 'Off'], ru: ['Вкл.', 'Выкл.'], zh: ['开启', '关闭'], ja: ['オン', 'オフ'],
        ko: ['켜기', '끄기'], pt: ['Ativado', 'Desativado'], hu: ['Be', 'Ki'], de: ['Ein', 'Aus'], sl: ['Vklopljeno', 'Izklopljeno'] };
      return modes[language][value === 'on' ? 0 : 1];
    }
    if (value === 'auto') return t('auto');
    if (key === 'language' && /^[a-z]{2,3}$/i.test(value) && typeof Intl.DisplayNames === 'function') {
      return new Intl.DisplayNames([language], { type: 'language' }).of(value) ?? value;
    }
    return value;
  };
  const fields = activeRecipeFields(recipe, draft).filter(field =>
    !(hideAdapterPlan && field.key === 'adapter_plan')
    && (!separateDuration || (field.key !== 'auto_duration' && field.key !== 'duration_mode')));
  const renderField = (field: RecipeField) => {
      const { key, type } = field;
      if ((key === 'adapter' || key === 'adapter_scale') && (!recipe.adapters || (!adapters.length && !adapter))) return null;
      if (key === 'adapter_scale' && !adapter) return null;
      const label = fieldLabel(field, language);
      const hint = field.hint?.[language] || field.hint?.en ||
        (recipe.family === 'ace_music' ? recipeFieldHint(language, key) : undefined);
      const fallback = recipeDefault(field, recipe, draft);
      const value = recipeValue(field, draft[key] ?? fallback);
      const set = (next: string | boolean) => onChange(recipeFieldChange(recipe, draft, key, next));
      if (field.control === 'slider' && field.min != null && field.max != null && field.step != null) {
        return <div key={key} className="col-span-2 min-w-0">
          <SliderField label={label} hint={hint} value={String(value)} fallback={Number(fallback)}
            min={field.min} max={field.max} step={field.step} onChange={set} />
        </div>;
      }
      if (type === 'multiline') return <label key={key} className="col-span-2 min-w-0 space-y-1 text-xs">
        <FieldLabel hint={hint}>{label}</FieldLabel>
        <textarea aria-label={label} aria-invalid={invalid.includes(field) || undefined} rows={3} spellCheck={false}
          value={String(value)} className={`${control} min-h-20 resize-y font-mono`}
          onChange={event => set(event.target.value)} />
      </label>;
      if (type === 'boolean') return <div className="col-span-2" key={key}>
        <Switch label={label} hintMore={hint} checked={value === true} onChange={set} />
      </div>;
      const options = parameterOptions(field, adapters);
      const choice = type === 'select' || key === 'adapter';
      return <label key={key} className="min-w-0 space-y-1 text-xs">
        <FieldLabel hint={hint}>{label}</FieldLabel>
        {choice ? <Select<string> label={label} inputClassName={control} value={String(value)}
          options={[
            ...(!options.includes(String(value)) ? [{ value: String(value), label: String(value), disabled: true }] : []),
            ...options.map(next => ({ value: next, label: optionText(field, next) })),
          ]}
          onChange={next => set(next)} />
          : <input aria-label={label} type={type === 'text' ? 'text' : 'number'} className={control}
              aria-invalid={invalid.includes(field) || undefined} value={String(value)}
              min={field.min} max={field.max} step={field.step ?? (type === 'integer' ? 1 : 'any')}
              placeholder={String(fallback)} onChange={event => set(event.target.value)} />}
        {key === 'flash_solver' && flashPluginField(recipe, field) && value !== 'native'
          && <span className="block text-zinc-600 dark:text-zinc-300">{pluginText[language].replaces}</span>}
      </label>;
  };
  return <div className="mb-3 grid grid-cols-2 items-end gap-3">
    {Boolean(recipe.presets?.length) && <div className="col-span-2 flex flex-wrap items-center gap-2" role="group"
      aria-label={recipeText[language].presets}>
      {recipe.presets?.map((preset, index) => {
        const label = preset.label[language] || preset.label.en;
        return <SecondaryButton key={index} onClick={() => onChange(preset.parameters)}>
          {recipe.family === 'ace_music' ? label.replace(/^Serveurperso · /, 'acemusic.cpp · ') : label}
        </SecondaryButton>;
      })}
    </div>}
    {fields.filter(field => !field.group).map(renderField)}
    {[...new Set(fields.map(field => field.group))].map(group => {
      if (!group) return null;
      const labels = recipe.groups?.[group];
      const members = fields.filter(field => field.group === group);
      return <Disclosure key={group} title={labels?.[language] || labels?.en || group} className="col-span-2"
        open={members.some(field => invalid.includes(field)) || undefined}>
        <div className="grid grid-cols-2 items-end gap-3">{members.map(renderField)}</div>
      </Disclosure>;
    })}
    {(recipe.adapters || Boolean(recipe.hf_queries?.length)) && <div className="col-span-2 space-y-2 text-xs text-zinc-600 dark:text-zinc-300">
      {recipe.adapter_runtime === 'flash-corpus' && !adapters.length && <p>{offlineAdapterHint[language]}</p>}
      {hissReductionUnavailable(recipe, draft) && <p>{offlineHissHint[language]}</p>}
      {recipe.adapters && directory && <p>{recipeText[language].adapterFolder} <code className="block select-text break-all">
        {directory.replace(/[\\/]+$/, '')}{directory.includes('\\') ? '\\' : '/'}adapters
      </code></p>}
      <div className="flex flex-wrap items-center gap-2">
        {recipe.adapters && <SecondaryButton onClick={onRefresh}>{t('refresh')}</SecondaryButton>}
        {Boolean(recipe.hf_queries?.length) && <span>{recipeText[language].search}:</span>}
        {recipe.hf_queries?.map(query => <a key={query} target="_blank" rel="noreferrer" className="underline"
          href={'https://huggingface.co/models?search=' + encodeURIComponent(query)}>{query} ↗</a>)}
      </div>
    </div>}
    {recipe.trainer && <AvailableTrainer key={recipe.trainer} id={recipe.trainer} />}
  </div>;
}
