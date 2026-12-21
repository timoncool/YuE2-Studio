import { useId } from 'react';
import { useI18n } from '../context/I18nContext';
import type { MusicRecipe, RecipeParameters, RecipeValue } from '../services/musicRecipes';

export function supportsFlashDuration(recipe: MusicRecipe): boolean {
  if (recipe.family !== 'ace_music') return false;
  const auto = recipe.fields.find(field => field.key === 'auto_duration');
  const mode = recipe.fields.find(field => field.key === 'duration_mode');
  return auto?.type === 'boolean' && !auto.when && mode?.type === 'select'
    && mode.when?.auto_duration === false && Object.keys(mode.when).length === 1
    && mode.options?.length === 2 && mode.options.includes('target') && mode.options.includes('limit');
}

export function flashDurationDraft(draft: RecipeParameters, seconds?: string): RecipeParameters {
  if (typeof draft.auto_duration === 'boolean') return draft;
  const manual = Boolean(seconds?.trim()) || draft.duration_mode === 'target' || draft.duration_mode === 'limit'
    || [draft.plan, draft.music_tokens].some(value => typeof value === 'string' && value.trim());
  return { ...draft, auto_duration: !manual };
}

export const durationLabels = {
  en: { title: 'Duration', seconds: 'Seconds', auto: 'Auto', target: 'About', limit: 'At most' },
  ru: { title: 'Длительность', seconds: 'Секунды', auto: 'Авто', target: 'Примерно', limit: 'Не дольше' },
  zh: { title: '时长', seconds: '秒数', auto: '自动', target: '约', limit: '最多' },
  ja: { title: '長さ', seconds: '秒数', auto: '自動', target: '約', limit: '最大' },
  ko: { title: '길이', seconds: '초', auto: '자동', target: '약', limit: '최대' },
  pt: { title: 'Duração', seconds: 'Segundos', auto: 'Automático', target: 'Cerca de', limit: 'No máximo' },
  hu: { title: 'Időtartam', seconds: 'Másodperc', auto: 'Automatikus', target: 'Kb.', limit: 'Legfeljebb' },
  de: { title: 'Dauer', seconds: 'Sekunden', auto: 'Auto', target: 'Etwa', limit: 'Höchstens' },
  sl: { title: 'Trajanje', seconds: 'Sekunde', auto: 'Samodejno', target: 'Približno', limit: 'Največ' },
};

const hints = {
  en: { auto: 'The model decides when to end the song.', target: 'A guide only. The song may end earlier or later.',
    limit: 'A hard limit. The music may cut off abruptly.' },
  ru: { auto: 'Модель решает, когда закончить песню.', target: 'Время — ориентир. Трек может закончиться раньше или позже.',
    limit: 'Жёсткая граница. Музыка может оборваться.' },
  zh: { auto: '模型决定歌曲何时结束。', target: '时间仅供参考，歌曲可能提前或延后结束。', limit: '严格上限，音乐可能突然中断。' },
  ja: { auto: '曲の終わりはモデルが決めます。', target: '時間は目安です。曲は早く終わることも長くなることもあります。',
    limit: '上限を超えません。音楽が突然途切れる場合があります。' },
  ko: { auto: '모델이 곡을 끝낼 시점을 정합니다.', target: '대략적인 시간입니다. 곡이 더 일찍 또는 늦게 끝날 수 있습니다.',
    limit: '엄격한 상한입니다. 음악이 갑자기 끊길 수 있습니다.' },
  pt: { auto: 'O modelo decide quando terminar a música.', target: 'Tempo aproximado. A música pode terminar antes ou depois.',
    limit: 'Limite rígido. A música pode ser cortada de repente.' },
  hu: { auto: 'A modell dönti el, mikor ér véget a dal.', target: 'Irányadó idő. A dal korábban vagy később is véget érhet.',
    limit: 'Szigorú időkorlát. A zene hirtelen megszakadhat.' },
  de: { auto: 'Das Modell bestimmt das Liedende.', target: 'Ein Richtwert. Das Lied kann früher oder später enden.',
    limit: 'Feste Obergrenze. Die Musik kann abrupt abbrechen.' },
  sl: { auto: 'Model odloči, kdaj se pesem konča.', target: 'Okvirni čas. Pesem se lahko konča prej ali pozneje.',
    limit: 'Stroga omejitev. Glasba se lahko nenadoma prekine.' },
};

export function FlashDuration({ recipe, mode, seconds, invalid, control, onChange, onSeconds }: {
  recipe: MusicRecipe; mode: RecipeValue; seconds: string; invalid: boolean; control: string;
  onChange: (patch: RecipeParameters) => void; onSeconds: (value: string) => void;
}) {
  const { language } = useI18n();
  const labels = durationLabels[language];
  const hintId = useId();
  const time = Number(seconds || recipe.default_seconds);
  const sliderSeconds = Math.max(recipe.min_seconds, Math.min(recipe.max_seconds, Math.round(time)));
  return <div role="group" aria-label={labels.title} aria-describedby={hintId} className="min-w-0 space-y-1 text-xs">
    <div className="flex flex-wrap gap-0.5 rounded-xl bg-zinc-100 p-0.5 dark:bg-zinc-800">
      {(['auto', 'target', 'limit'] as const).map(value =>
        <button key={value} type="button" aria-pressed={mode === value}
          className={`min-w-0 grow rounded-lg px-1 py-1.5 font-medium [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 ${mode === value
            ? 'bg-zinc-900 text-white shadow-sm dark:bg-white dark:text-zinc-900'
            : 'text-zinc-700 hover:bg-zinc-200 dark:text-zinc-200 dark:hover:bg-zinc-700'}`}
          onClick={() => onChange(value === 'auto' ? { auto_duration: true } : { auto_duration: false, duration_mode: value })}>
          {labels[value]}
        </button>)}
    </div>
    {mode !== 'auto' && <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
      <div className="relative min-w-0">
        <input type="range" min={recipe.min_seconds} max={recipe.max_seconds} step={1}
          aria-label={labels.title} aria-valuetext={`${labels.seconds}: ${sliderSeconds}`}
          className="peer block h-10 w-full min-w-0 cursor-pointer accent-pink-500 focus-visible:outline-none"
          value={sliderSeconds} onChange={event => onSeconds(event.target.value)} />
        <span aria-hidden="true" className="pointer-events-none absolute -inset-x-1 inset-y-2 rounded-full peer-focus-visible:ring-2 peer-focus-visible:ring-pink-500/60" />
      </div>
      <label className="grid grid-cols-[5rem_auto] items-center gap-1">
        <input data-create-field="flash-duration" aria-label={labels.seconds} type="number" step="any"
          min={recipe.min_seconds} max={recipe.max_seconds} placeholder={String(recipe.default_seconds)}
          aria-invalid={invalid || undefined} className={control} value={seconds}
          onChange={event => onSeconds(event.target.value)} />
        <span aria-hidden="true">{{ en: 's', ru: 'с', zh: '秒', ja: '秒', ko: '초', pt: 's', hu: 'mp', de: 's', sl: 's' }[language]}</span>
      </label>
    </div>}
    <div className="flex items-start gap-2">
      <p id={hintId} className="flex-1 text-zinc-600 dark:text-zinc-300">
        {mode === 'auto' || mode === 'target' || mode === 'limit' ? hints[language][mode] : String(mode)}
      </p>
      {mode !== 'auto' && !invalid && Number.isInteger(time) && <span className="font-semibold tabular-nums">
        {Math.floor(time / 60)}:{String(time % 60).padStart(2, '0')}
      </span>}
    </div>
  </div>;
}
