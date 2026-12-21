import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { flashExtras } from '../i18n/flashExtras';
import { apiUrl } from '../services/apiBase';
import { invalidFields, recipeCatalogue, type MusicRecipe, type RecipeParameters, type RecipeValue } from '../services/musicRecipes';
import type { NativeProfile, useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { queryClient, type CatalogueModel } from '../services/studioQueries';
import { AudioCppModelInstall } from './HeartMuLaControls';
import { LibrarySongPicker, useFinishedSongs } from './LibrarySongPicker';
import { WorkProgress } from './WorkProgress';
import { SecondaryButton } from './kit/Buttons';
import { FieldLabel } from './kit/FieldLabel';

const float32Max = 3.4028234663852886e38;

function hoppouStrength(raw?: RecipeValue) {
  const text = String(raw ?? '').trim();
  if (!text) return 0;
  const decimal = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e[+-]?\d+)?$/i.exec(text);
  if (!decimal) return NaN;
  const value = Number(text);
  const single = Math.fround(value);
  // Number itself can underflow before the conversion to float32.
  if (value < 0 || value > float32Max || (single === 0 && /[1-9]/.test(decimal[1]))) return NaN;
  return value;
}

function flashExtraFor(engine: string | undefined, profile: NativeProfile | undefined, raw?: RecipeValue) {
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

export function useFlashExtra(engine: string | undefined, native: ReturnType<typeof useNativeMusicProfiles>) {
  const { profile, loading, selectedId, settings: { parameters: draft, duration_seconds: seconds } } = native;
  const current = useMemo(() => {
    const extra = flashExtraFor(engine, profile, draft?.hoppou_v3_scale);
    if (!extra || !profile?.recipe) return;
    // audio.cpp's profile projection omits installing. Only an intact base can be downloading an extra.
    const installing = !profile.ready && !extra.ready && profile.missing?.length === 0
      && (profile.installing === true || engine === 'audio.cpp');
    if (!profile.ready && !installing) return;
    return { engine, model: profile.id, recipe: profile.recipe, baseReady: profile.ready, draft, seconds, extra };
  }, [engine, profile, draft, seconds]);
  const [previous, setPrevious] = useState(current);
  const reloading = loading && previous && previous.engine === engine && (!selectedId || selectedId === previous.model);
  useLayoutEffect(() => {
    if (!reloading) setPrevious(current);
  }, [current, reloading]);
  return reloading ? previous : current;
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
  refreshing: boolean;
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

  return <fieldset disabled={props.refreshing} className="min-w-0 space-y-2 text-xs empty:hidden">
    {!extra.ready && <AudioCppModelInstall secondary model={model} bytes={extra.missing_bytes}
      language={language} onInstalled={onInstalled} canInstall={baseReady}
      target={{ catalogue, installPath, extra: extra.id, label: extra.id === 'hoppou_v3' ? 'HoppouAI v3' : labels.tokenizer }} />}
    {extra.id === 'hoppou_v3' && (extra.ready || extra.issue) && <label className="block">
      <FieldLabel>{labels.strength}</FieldLabel>
      <input data-create-field="hoppou-strength" className={control} type="text" inputMode="decimal" aria-label={labels.strength} placeholder="0"
        value={String(draft?.hoppou_v3_scale ?? '')} aria-invalid={!!extra.issue || undefined}
        onChange={event => onChange({ hoppou_v3_scale: event.target.value })} />
      <span className="text-zinc-600 dark:text-zinc-300">{labels.hint}</span>
      {extra.issue && <span role="alert" className="block text-red-600 dark:text-red-400">{labels[extra.issue]}</span>}
    </label>}
    {extra.id === 'tokenizer' && extra.ready && baseReady && <MusicTokenizer {...props} />}
  </fieldset>;
}

function MusicTokenizer({ model, recipe, draft, seconds, style, lyrics, instrumental, control, refreshing, onChange }: TokenizerProps) {
  const { language } = useI18n();
  const labels = flashExtras[language];
  const { songs } = useFinishedSongs();
  const [song, setSong] = useState('');
  const available = songs.some(item => item.id === song);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'failed' | 'badCodes' | 'unavailable'>();
  const request = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ signal: AbortSignal; codes: string }>();
  useLayoutEffect(() => {
    setBusy(false);
    setError(undefined);
    setResult(undefined);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [model, song, available, style, lyrics, instrumental, draft, seconds]);

  // A focus refresh temporarily clears the native settings target. Wait for the same profile to return.
  useLayoutEffect(() => {
    if (!result || refreshing || result.signal.aborted) return;
    request.current = null;
    setResult(undefined);
    setBusy(false);
    onChange({ music_tokens: result.codes, auto_duration: false });
  }, [result, refreshing, onChange]);

  async function extract() {
    if (!available || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    const fail = (reason: 'failed' | 'badCodes' | 'unavailable') => {
      if (controller.signal.aborted) return;
      request.current = null;
      setBusy(false);
      setError(reason);
    };
    try {
      const response = await fetch(apiUrl('/v1/music/recipes/acemusic-cpp/tokenize'), {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, song_id: song, caption: style.trim(),
          lyrics: instrumental ? '' : lyrics.replace(/\r\n?/g, '\n').trim() }),
      });
      if (!response.ok) return fail(response.status === 409 ? 'unavailable' : 'failed');
      const codes = (await response.json())?.music_tokens;
      if (controller.signal.aborted) return;
      const patch = { music_tokens: codes, auto_duration: false };
      if (typeof codes !== 'string' || !codes.trim() ||
        !recipe.fields.some(field => field.key === 'music_tokens' && (field.type === 'multiline' || field.type === 'text')) ||
        invalidFields(recipe, patch, []).length) {
        return fail('badCodes');
      }
      setResult({ signal: controller.signal, codes });
    } catch {
      fail('failed');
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
