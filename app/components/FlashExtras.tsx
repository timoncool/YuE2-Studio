import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { flashExtras } from '../i18n/flashExtras';
import { apiUrl } from '../services/apiBase';
import { invalidFields, recipeCatalogue, recipeParameters, type MusicRecipe, type RecipeParameters, type RecipeValue } from '../services/musicRecipes';
import type { NativeProfile, useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { queryClient, useLibrarySongs, type CatalogueModel } from '../services/studioQueries';
import { flashDurationDraft, supportsFlashDuration } from './FlashDuration';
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
    || (extra.installing !== undefined && typeof extra.installing !== 'boolean')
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
  const [confirmedExtra, setConfirmedExtra] = useState<{ model: string; catalogue: string }>();
  const candidate = useMemo(() => {
    const extra = flashExtraFor(engine, profile, draft?.hoppou_v3_scale);
    if (!extra || !profile?.recipe) return;
    return { engine, model: profile.id, recipe: profile.recipe, baseReady: profile.ready, draft, seconds, extra };
  }, [engine, profile, draft, seconds]);
  const legacyConfirmed = candidate && confirmedExtra?.catalogue === candidate.extra.catalogue &&
    confirmedExtra.model === candidate.model && profile?.installing !== false;
  const current = candidate && (candidate.baseReady ||
    (!candidate.extra.ready && (candidate.extra.installing ?? legacyConfirmed))) ? candidate : undefined;
  const [previous, setPrevious] = useState(current);
  const reloading = loading && previous && previous.engine === engine && (!selectedId || selectedId === previous.model);
  useLayoutEffect(() => {
    if (!reloading) setPrevious(current);
  }, [current, reloading]);
  const flash = reloading ? previous : current;
  const refresh = useEffectEvent(native.refresh);
  const observed = flash ?? candidate;
  const model = observed?.model;
  const catalogue = observed && !observed.extra.ready ? observed.extra.catalogue : undefined;
  const extraId = observed?.extra.id;
  const baseReady = observed?.baseReady;
  const extraInstalling = observed?.extra.installing;
  const lastMismatch = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!catalogue || !model || !extraId) {
      setConfirmedExtra(undefined);
      return;
    }
    const queryKey = ['catalogue', catalogue];
    const cache = queryClient.getQueryCache();
    const confirmed = confirmedExtra?.model === model && confirmedExtra.catalogue === catalogue;
    if (!confirmed && confirmedExtra) setConfirmedExtra(undefined);
    return cache.subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual ||
        event.query !== cache.find({ queryKey, exact: true })) return;
      const row = queryClient.getQueryData<{ models: CatalogueModel[] }>(queryKey)?.models.find(item => item.id === model);
      const addon = row?.flash_extra;
      if (addon?.installing !== undefined) {
        setConfirmedExtra(undefined);
        if (addon.id !== extraId || typeof addon.installing !== 'boolean' || typeof addon.ready !== 'boolean' ||
          typeof row?.ready !== 'boolean') return;
        // Refreshing the native profile also triggers an installer read. Don't echo a persistent mismatch.
        const mismatch = !(row.ready && addon.ready) && (row.ready !== baseReady || addon.installing !== extraInstalling)
          ? `${catalogue}:${model}:${row.ready}:${addon.installing}` : undefined;
        if (mismatch && mismatch !== lastMismatch.current) refresh();
        lastMismatch.current = mismatch;
        return;
      }
      if (!baseReady && !confirmed) return;
      // A POST can join a queued base download. Only an installing row with a ready base confirms the extra.
      if (row?.installing === true && row.flash_extra?.id === extraId && row.flash_extra.ready === false) {
        if (row.ready && !confirmed) setConfirmedExtra({ model, catalogue });
        if (!row.ready && !confirmed) refresh();
        return;
      }
      setConfirmedExtra(undefined);
      if (!baseReady && row?.ready) refresh();
    });
  }, [catalogue, model, extraId, baseReady, extraInstalling, confirmedExtra]);
  return flash;
}

function supportsContinuation(recipe: MusicRecipe) {
  return recipe.fields.some(field => field.key === 'stream' && field.type === 'boolean')
    && recipe.fields.some(field => field.key === 'music_tokens' && (field.type === 'multiline' || field.type === 'text'));
}

function pairedFrames(seconds: number) {
  return Math.floor(Math.fround(Math.fround(seconds) * 25) / 2) * 2;
}

function sourceSeconds(value: RecipeValue) {
  if (typeof value === 'number') return value >= 0 ? value : NaN;
  const decimal = String(value).trim().replace(',', '.');
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(decimal) ? Number(decimal) : NaN;
}

export function useFlashContinuation(engine: string | undefined, native: ReturnType<typeof useNativeMusicProfiles>,
  flash: ReturnType<typeof useFlashExtra>, currentParameters?: RecipeParameters) {
  const recipe = native.profile?.recipe ?? flash?.recipe;
  const draft = native.loading ? flash?.draft : native.settings.parameters;
  // setParameters merges patches. Only an explicit exit blanks all three fields;
  // an imported song may have lost just the id of its original recording.
  const active = engine === 'acemusic-cpp' && recipe?.family === 'ace_music' && draft &&
    (draft.source_song_id !== undefined || draft.source_start !== undefined || draft.source_end !== undefined) &&
    !(draft.source_song_id === '' && draft.source_start === '' && draft.source_end === '');
  const library = useLibrarySongs(Boolean(active));
  if (!active) return;
  const seconds = native.loading ? flash?.seconds : native.settings.duration_seconds;
  const parameters = currentParameters ?? recipeParameters(recipe,
    supportsFlashDuration(recipe) ? flashDurationDraft(draft, seconds) : draft);
  const song = typeof draft.source_song_id === 'string' ? draft.source_song_id : '';
  const start = draft.source_start ?? 0;
  const end = draft.source_end === -1 || draft.source_end === undefined ? '' : draft.source_end;
  const source = library.data?.find(item => item.id === song && item.audioUrl && !item.isGenerating);
  const from = sourceSeconds(start);
  const to = end === '' ? -1 : sourceSeconds(end);
  const firstFrame = pairedFrames(from);
  const availableFrames = pairedFrames(source?.durationSeconds ?? 600);
  const lastFrame = to !== -1 ? Math.min(pairedFrames(to), availableFrames)
    : source?.durationSeconds === undefined ? undefined : availableFrames;
  const length = lastFrame === undefined ? undefined : lastFrame - firstFrame;
  const target = seconds?.trim();
  const total = parameters.auto_duration === true ? 600 : Math.min(600, target ? Number(target) : recipe.default_seconds);
  const invalidStart = !Number.isFinite(from) || firstFrame >= availableFrames;
  function validate() {
    if (flash?.extra.id !== 'tokenizer' || !flash.baseReady || !flash.extra.ready || !supportsContinuation(flash.recipe)) return 'noTokenizer';
    if (library.error) return 'libraryError';
    if (!library.isSuccess || !source || !/^[A-Za-z0-9_-]{1,128}$/.test(song)) return 'needSong';
    if (source.durationSeconds !== undefined && source.durationSeconds > 600) return 'sourceTooLong';
    if (String(draft?.music_tokens ?? '').trim() || parameters.stream !== true) return 'conflict';
    if (invalidStart || !Number.isFinite(to) || to > 600 || (length !== undefined && length < 2)) return 'badRange';
    if (length !== undefined && length >= pairedFrames(total)) return 'noRoom';
  }
  const issue = validate();
  const field = issue === 'needSong' || issue === 'sourceTooLong' ? 'fragment-song' : issue === 'libraryError' ? 'fragment-retry'
    : issue === 'noTokenizer' || issue === 'conflict' ? 'fragment-exit'
    : invalidStart ? 'fragment-start' : 'fragment-end';
  return { song, start: String(start), end: String(end), issue, field,
    patch: issue ? undefined : { source_song_id: song, source_start: from, source_end: to } };
}

type Continuation = ReturnType<typeof useFlashContinuation>;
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
  continuation: Continuation;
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
  const lastRecipe = useRef(props.recipe);
  useEffect(() => {
    if (lastRecipe.current === props.recipe) return;
    lastRecipe.current = props.recipe;
    // The installer has its own catalogue and stops polling while idle.
    if (!extra.ready) void queryClient.invalidateQueries({ queryKey: ['catalogue', catalogue], exact: true });
  }, [props.recipe, extra.ready, catalogue]);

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
    {props.continuation && (!extra.ready || !baseReady) && <ContinuationExit onChange={onChange} issue="noTokenizer" />}
  </fieldset>;
}

export function ContinuationExit({ onChange, issue }: {
  onChange: TokenizerProps['onChange'];
  issue: NonNullable<Continuation>['issue'];
}) {
  const { language } = useI18n();
  const labels = flashExtras[language];
  return <div className="min-w-0 space-y-2 text-xs">
    {issue && <p role="alert" className="text-red-600 dark:text-red-400">{labels[issue]}</p>}
    <SecondaryButton data-create-field="fragment-exit" onClick={() => onChange({ source_song_id: '', source_start: '', source_end: '' })}>
      {labels.exit}
    </SecondaryButton>
  </div>;
}

function MusicTokenizer({ model, recipe, draft, seconds, style, lyrics, instrumental, control, refreshing, continuation, onChange }: TokenizerProps) {
  const { language } = useI18n();
  const labels = flashExtras[language];
  const { songs, loaded, error: libraryError, retry } = useFinishedSongs();
  const [recording, setRecording] = useState('');
  const song = continuation ? continuation.song : recording;
  const available = loaded && !libraryError && songs.some(item => item.id === song);
  const continuing = Boolean(continuation);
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
  }, [model, song, available, style, lyrics, instrumental, draft, seconds, continuing]);

  // A focus refresh temporarily clears the native settings target. Wait for the same profile to return.
  useLayoutEffect(() => {
    if (!result || refreshing || result.signal.aborted) return;
    request.current = null;
    setResult(undefined);
    setBusy(false);
    onChange({ music_tokens: result.codes, auto_duration: false });
  }, [result, refreshing, onChange]);

  async function extract() {
    if (continuing || !available || request.current) return;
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

  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
    <div data-create-field="fragment-song">
      <LibrarySongPicker label={labels.song} value={song} onChange={id => {
        setRecording(id);
        if (continuation) onChange({ source_song_id: id });
      }} placeholder={labels.pick} controlClassName={control} />
    </div>
    {libraryError != null && <div className="space-y-1">
      <p role="alert" className="text-red-600 dark:text-red-400">{labels.libraryError}</p>
      <SecondaryButton data-create-field="fragment-retry" onClick={retry}>{labels.retry}</SecondaryButton>
    </div>}
    {continuation ? <>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <label className="min-w-0">
          <FieldLabel>{labels.start}</FieldLabel>
          <input data-create-field="fragment-start" className={control} type="text" inputMode="decimal" aria-label={labels.start} value={continuation.start}
            aria-invalid={continuation.issue === 'badRange' && continuation.field === 'fragment-start' || undefined}
            onChange={event => onChange({ source_start: event.target.value })} />
        </label>
        <label className="min-w-0">
          <FieldLabel>{labels.end}</FieldLabel>
          <input data-create-field="fragment-end" className={control} type="text" inputMode="decimal" aria-label={labels.end} value={continuation.end}
            placeholder={labels.toEnd} aria-invalid={continuation.issue === 'badRange' && continuation.field === 'fragment-end' || undefined}
            onChange={event => onChange({ source_end: event.target.value || -1 })} />
        </label>
      </div>
      <p className="text-zinc-600 dark:text-zinc-300">{labels.fragmentHint}</p>
      <ContinuationExit onChange={patch => {
        setRecording(continuation.song);
        onChange(patch);
      }} issue={continuation.issue === 'libraryError' ? undefined : continuation.issue} />
    </> : <>
      <div className="flex flex-wrap gap-2">
        <SecondaryButton disabled={busy || !available} onClick={() => void extract()}>{labels.extract}</SecondaryButton>
        {supportsContinuation(recipe) && <SecondaryButton onClick={() => onChange({
          source_song_id: song, source_start: 0, source_end: -1,
        })}>{labels.continue}</SecondaryButton>}
      </div>
      <p className="text-zinc-600 dark:text-zinc-300">{labels.codes}</p>
    </>}
    {busy && <WorkProgress label={labels.working} percent={null} />}
    {error && <p role="alert" className="text-red-600 dark:text-red-400">{labels[error]}</p>}
  </div>;
}
