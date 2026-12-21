import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { flashExtras } from '../i18n/flashExtras';
import { apiUrl } from '../services/apiBase';
import { invalidFields, recipeCatalogue, type MusicRecipe, type RecipeParameters, type RecipeValue } from '../services/musicRecipes';
import type { NativeProfile } from '../services/nativeMusicProfiles';
import { queryClient, type CatalogueModel } from '../services/studioQueries';
import { AudioCppModelInstall } from './HeartMuLaControls';
import { LibrarySongPicker, useFinishedSongs } from './LibrarySongPicker';
import { WorkProgress } from './WorkProgress';
import { SecondaryButton } from './kit/Buttons';
import { FieldLabel } from './kit/FieldLabel';

function hoppouStrength(raw?: RecipeValue) {
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const decimal = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(text);
  if (!decimal) return NaN;
  const value = Number(text);
  const single = Math.fround(value);
  // Number itself can underflow before the conversion to float32.
  if (value < 0 || !Number.isFinite(single) || (single === 0 && /[1-9]/.test(decimal[1]))) return NaN;
  return value;
}

export function flashExtraFor(engine: string | undefined, profile: NativeProfile | undefined, raw?: RecipeValue) {
  const extra = profile?.flash_extra;
  if (profile?.recipe?.family !== 'ace_music' || !extra || typeof extra.ready !== 'boolean'
    || !Number.isSafeInteger(extra.missing_bytes) || extra.missing_bytes < 0
    || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(profile.id)) return;
  if (engine === 'audio.cpp' && extra.id === 'hoppou_v3') {
    const scale = hoppouStrength(raw);
    const issue = !Number.isFinite(scale) ? 'invalid' : scale && !extra.ready ? 'missing' : undefined;
    return { ...extra, id: extra.id, scale, issue, catalogue: '/v1/music/audio-cpp/models',
      installPath: '/v1/music/recipes/audio.cpp/install' } as const;
  }
  if (engine === 'acemusic-cpp' && extra.id === 'tokenizer') {
    return { ...extra, id: extra.id, catalogue: recipeCatalogue(engine),
      installPath: '/v1/music/recipes/acemusic-cpp/install' } as const;
  }
}

type Extra = NonNullable<ReturnType<typeof flashExtraFor>>;
type TokenizerProps = {
  model: string;
  recipe: MusicRecipe;
  draft?: RecipeParameters;
  seconds?: string;
  style: string;
  lyrics: string;
  instrumental: boolean;
  control: string;
  onChange: (patch: RecipeParameters) => void;
};

export function FlashExtras({ extra, baseReady, onInstalled, ...props }: TokenizerProps & {
  extra: Extra;
  baseReady: boolean;
  onInstalled: () => void;
}) {
  const { language } = useI18n();
  const labels = flashExtras[language];
  const { catalogue, installPath } = extra;
  const { model, draft, control, onChange } = props;
  const refresh = useEffectEvent(onInstalled);
  useEffect(() => {
    if (baseReady || extra.ready) return;
    // After a cancellation the base can become ready without the add-on.
    const cache = queryClient.getQueryCache();
    const queryKey = ['catalogue', catalogue];
    return cache.subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual ||
        event.query !== cache.find({ queryKey, exact: true })) return;
      const row = queryClient.getQueryData<{ models: CatalogueModel[] }>(queryKey)?.models.find(item => item.id === model);
      if (row?.ready && !row.installing && row.flash_extra?.id === extra.id && !row.flash_extra.ready) refresh();
    });
  }, [baseReady, catalogue, extra.id, extra.ready, model]);

  return <div className="space-y-2 text-xs empty:hidden">
    {!extra.ready && <AudioCppModelInstall secondary model={model} bytes={extra.missing_bytes}
      language={language} onInstalled={onInstalled} canInstall={baseReady}
      target={{ catalogue, installPath, extra: extra.id, label: extra.id === 'hoppou_v3' ? 'HoppouAI v3' : labels.tokenizer }} />}
    {extra.id === 'hoppou_v3' && (extra.ready || extra.issue) && <label className="block">
      <FieldLabel>{labels.strength}</FieldLabel>
      <input className={control} type="text" inputMode="decimal" aria-label={labels.strength} placeholder="0"
        value={String(draft?.hoppou_v3_scale ?? '')} aria-invalid={!!extra.issue || undefined}
        onChange={event => onChange({ hoppou_v3_scale: event.target.value })} />
      <span className="text-zinc-600 dark:text-zinc-300">{labels.hint}</span>
      {extra.issue && <span role="alert" className="block text-red-600 dark:text-red-400">{labels[extra.issue]}</span>}
    </label>}
    {extra.id === 'tokenizer' && extra.ready && baseReady && <MusicTokenizer {...props} />}
  </div>;
}

function MusicTokenizer({ model, recipe, draft, seconds, style, lyrics, instrumental, control, onChange }: TokenizerProps) {
  const { language } = useI18n();
  const labels = flashExtras[language];
  const { songs } = useFinishedSongs();
  const [song, setSong] = useState('');
  const available = songs.some(item => item.id === song);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'failed' | 'badCodes'>();
  const request = useRef<AbortController | null>(null);
  const apply = useRef(onChange);
  useLayoutEffect(() => { apply.current = onChange; }, [onChange]);
  useLayoutEffect(() => {
    setBusy(false);
    setError(undefined);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [model, song, available, style, lyrics, instrumental, draft, seconds]);

  async function extract() {
    if (!available || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(apiUrl('/v1/music/recipes/acemusic-cpp/tokenize'), {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, song_id: song, caption: style.trim(),
          lyrics: instrumental ? '' : lyrics.replace(/\r\n?/g, '\n').trim() }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const codes = (await response.json())?.music_tokens;
      if (controller.signal.aborted) return;
      const patch = { music_tokens: codes, auto_duration: false };
      if (typeof codes !== 'string' || !codes.trim() ||
        !recipe.fields.some(field => field.key === 'music_tokens' && (field.type === 'multiline' || field.type === 'text')) ||
        invalidFields(recipe, patch, []).length) {
        setError('badCodes');
        return;
      }
      apply.current(patch);
    } catch {
      if (!controller.signal.aborted) setError('failed');
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <div className="space-y-2">
    <LibrarySongPicker label={labels.song} value={song} onChange={setSong} placeholder={labels.pick} controlClassName={control} />
    <SecondaryButton disabled={busy || !available} onClick={() => void extract()}>{labels.extract}</SecondaryButton>
    {busy && <WorkProgress label={labels.working} percent={null} />}
    {error && <p role="alert" className="text-red-600 dark:text-red-400">{labels[error]}</p>}
    <p className="text-zinc-600 dark:text-zinc-300">{labels.codes}</p>
  </div>;
}
