import React, { useState } from 'react';
import { PrimaryButton } from './kit/Buttons';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { Hint } from './kit/Hint';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { Loader2, Repeat, X } from 'lucide-react';
import { Song } from '../types';
import { useI18n } from '../context/I18nContext';
import { nativeMusicSourceStrings } from '../i18n/musicSource';
import { recipeText } from '../i18n/musicRecipes';
import { replayDuration } from '../i18n/replayDuration';
import { createTextStrings } from '../i18n/ruFixCreateText';
import { nativeMusicEngineName, parseDuration } from '../services/nativeLibrary';
import { pinnedGenerationSeed } from '../services/generationInputs';
import { activeRecipeFields, recipeDefault, songRecipe, type RecipeParameters } from '../services/musicRecipes';
import { isNativeMusicEngine, isProfileMusicEngine, savedMusicProfile } from '../services/nativeMusicProfiles';
import { Select } from './kit/Select';

/**
 * Deterministic re-render.
 *
 * YuE2 stores the semantic codes a track was rendered from. Re-submitting them
 * skips the autoregressive stage entirely: the composition and the vocal stay
 * identical while flow matching runs again, so this changes the step count,
 * the sound seed, the number of variations or the output format without
 * writing a different song.
 */

interface ReplayModalProps {
  song: Song;
  /** The window's mark for this request, handed back on the job. */
  clientRef: string;
  onClose: () => void;
  onQueued: (jobId: string) => void;
}

const CONTROL =
  FIELD_CONTROL;

export const ReplayModal: React.FC<ReplayModalProps> = ({ song, clientRef, onClose, onQueued }) => {
  const { language, t } = useI18n();
  const text = createTextStrings[language];
  const settings = (song.generationParams ?? {}) as Record<string, unknown>;
  const numberOr = (key: string, fallback: number) =>
    typeof settings[key] === 'number' ? (settings[key] as number) : fallback;

  const native = isNativeMusicEngine(song.ditModel);
  const audioCpp = song.ditModel === 'audio.cpp';
  const savedProfile = isProfileMusicEngine(song.ditModel) ? savedMusicProfile(song.ditModel, song.lmModel, settings) : undefined;
  const saved = songRecipe(song);
  const recipeReplay = saved?.label;
  const parameters = (settings.parameters ?? {}) as RecipeParameters;
  let durationLabel: string | undefined;
  if (saved?.recipe.family === 'ace_music'
    && (song.ditModel === 'acemusic-cpp' || song.ditModel === 'hotstep' || audioCpp)) {
    const { fields } = saved.recipe;
    const mode = parameters.duration_mode;
    const seconds = settings.duration_seconds;
    if (parameters.auto_duration === true && fields.some(field => field?.key === 'auto_duration' && field.type === 'boolean')) {
      durationLabel = replayDuration[language].auto;
    } else if ((mode === 'target' || mode === 'limit')
      && typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
      && fields.some(field => field?.key === 'duration_mode' && field.type === 'select')) {
      durationLabel = replayDuration[language][mode](seconds);
    }
  }
  const stepControl = saved && activeRecipeFields(saved.recipe, parameters).find(field => field.key === 'steps');
  const supportsSteps = !recipeReplay || Boolean(stepControl);
  const audioCppFamily = audioCpp ? savedProfile : null;
  const audioCppLabel = audioCppFamily === 'heartmula' ? 'HeartMuLa' : audioCppFamily === 'yue2' ? 'YuE2' : audioCppFamily === 'ace_step' ? 'ACE-Step 1.5' : null;
  const hotStepReplayLabel = song.ditModel === 'hotstep' ? ({
    'hotstep-yue2-q4-k-m': 'YuE2', 'hotstep-ace-step-1.5': 'ACE-Step 1.5', 'hotstep-minimax-music3': 'MiniMax Music3',
  } as Record<string, string>)[savedProfile ?? ''] : undefined;
  const maximumSteps = recipeReplay ? stepControl?.max : savedProfile === 'hotstep-yue2-q4-k-m' || audioCppFamily === 'yue2' || audioCppFamily === 'ace_step' ? 100 : 200;
  const supportsVariations = !recipeReplay && song.ditModel !== 'minimaxmusic-cpp' && !hotStepReplayLabel && !audioCpp;
  const minimumSteps = recipeReplay ? stepControl?.min : song.ditModel === 'minimaxmusic-cpp' ? 2 : 1;
  const originalSteps = saved && stepControl
    ? parameters.steps ?? settings.steps ?? recipeDefault(stepControl, saved.recipe, parameters)
    : settings.inference_steps ?? settings.steps;
  const [steps, setSteps] = useState<number | ''>(typeof originalSteps === 'number' ? originalSteps : recipeReplay || native || audioCpp ? '' : 32);
  const [variations, setVariations] = useState<number>(1);
  // Empty keeps the track's own sound seed exactly as the service stored it:
  // the engine draws 64-bit seeds, which a JavaScript number cannot hold.
  const [seed, setSeed] = useState<string>('');
  const originalSeed = settings.seed === undefined || settings.seed === null ? '' : String(settings.seed);
  const [bitrate, setBitrate] = useState<number>(numberOr('mp3_bitrate', 320));
  const [format, setFormat] = useState<'flac' | 'mp3' | 'wav32'>(settings.output_format === 'mp3' || settings.output_format === 'wav32' ? settings.output_format : 'flac');
  // seconds composed on after the last frame; 0 renders the track as it is
  const [extend, setExtend] = useState(0);
  // the service makes songs up to ten minutes long
  const room = 600 - (song.durationSeconds ?? parseDuration(song.duration) ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | 'seed' | 'steps' | null>(null);

  const submit = async () => {
    const parsedSeed = pinnedGenerationSeed(seed);
    if (seed.trim() && (parsedSeed === undefined || (recipeReplay && parsedSeed > 0xffffffff))) {
      setError('seed');
      return;
    }
    if (supportsSteps && steps !== '' && (!Number.isInteger(steps) || steps < (minimumSteps ?? 1) || steps > (maximumSteps ?? 0xffffffff))) {
      setError('steps');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/v1/music/replay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          song_id: song.id,
          client_ref: clientRef,
          steps: supportsSteps && steps !== '' ? steps : undefined,
          seed: parsedSeed,
          synth_batch_size: supportsVariations ? variations : undefined,
          output_format: format,
          mp3_bitrate: format === 'mp3' ? bitrate : undefined,
          extend_seconds: extend > 0 ? extend : undefined,
        }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 409 && body?.code === 'card_busy_training') {
        setError(failureOf('replay', body.error, { code: 'card_busy_training' }));
        return;
      }
      if (!response.ok) throw new Error(body?.error || body?.message || `HTTP ${response.status}`);
      onQueued(body.id);
      onClose();
    } catch (reason) {
      setError(failureOf('replay', reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-70 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto rounded-2xl bg-white shadow-2xl dark:bg-zinc-900" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-white/10">
          <h3 className="flex items-center gap-2 text-base font-bold text-zinc-900 dark:text-white">
            <Repeat size={17} className="text-pink-500" /> {t('replayTitle')}
          </h3>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3 p-5">
          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{song.title}</p>
          <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{recipeReplay ? recipeReplay : hotStepReplayLabel ? hotStepReplayLabel + ' · HOT-Step' : audioCppLabel ? audioCppLabel + ' · audio.cpp' : native || audioCpp ? nativeMusicEngineName(song.ditModel) : <>{t('replayHint')}{' '}<Hint text={t('replayHintMore')} /></>}</p>
          {durationLabel && <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{durationLabel}</p>}
          {(song.lmModel || song.replayModelFiles?.length) && (
            <div className="break-all text-xs leading-5 text-zinc-500 dark:text-zinc-400">
              <p>{[nativeMusicSourceStrings[language].model, song.lmModel].filter(Boolean).join(' · ')}</p>
              {song.replayModelFiles?.length ? (
                <ul>{song.replayModelFiles.map(file => <li key={file}>{file}</li>)}</ul>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            {supportsSteps && <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span className="mb-1.5 block">{t('flowSteps')}</span>
              <input type="number" min={minimumSteps} max={maximumSteps} step={1} value={steps}
                aria-invalid={error === 'steps' || undefined}
                onChange={event => setSteps(event.target.value === '' ? '' : Math.min(maximumSteps ?? Infinity, Math.max(minimumSteps ?? 1, Number(event.target.value))))}
                className={CONTROL} />
            </label>}
            {supportsVariations && <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span className="mb-1.5 block">{t('variationsPerRender')}</span>
              <input type="number" min={1} max={9} value={variations} onChange={event => setVariations(Math.min(9, Math.max(1, Number(event.target.value) || 1)))} className={CONTROL} />
            </label>}
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span className="mb-1.5 block">{t('noiseSeed')}</span>
              <input inputMode="numeric" value={seed} placeholder={originalSeed || '-1'} onChange={event => setSeed(event.target.value)} className={CONTROL} />
            </label>
            <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span className="mb-1.5 block">{t('outputFormat')}</span>
              <Select<string> label={t('outputFormat')} value={format} onChange={value => setFormat(value as typeof format)} inputClassName={CONTROL}
                options={[{ value: 'flac', label: 'FLAC' }, { value: 'mp3', label: 'MP3' }, { value: 'wav32', label: text.audioFormatWavFloat32 }]} />
            </label>
            {!recipeReplay && !native && !audioCpp && <label className="col-span-2 block text-xs font-medium text-zinc-600 dark:text-zinc-300">
              <span className="mb-1.5 block">{t('replayExtend')}</span>
              <Select<string> label={t('replayExtend')} value={String(extend)} onChange={value => setExtend(Number(value))} inputClassName={CONTROL}
                options={[0, 15, 30, 60, 90, 120].filter(seconds => seconds === 0 || seconds <= room).map(seconds => ({ value: String(seconds), label: seconds === 0 ? t('replayExtendNone') : `+${seconds} ${t('secondsShort')}` }))} />
              {extend > 0 && <span className="mt-1 block text-[11px] leading-4 text-zinc-500">{t('replayExtendHint')}</span>}
            </label>}
            {format === 'mp3' && (
              <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-300">
                <span className="mb-1.5 block">{t('mp3Bitrate')}</span>
                <Select<string> label={t('mp3Bitrate')} value={String(bitrate)} onChange={value => setBitrate(Number(value))} inputClassName={CONTROL}
                  options={[128, 192, 256, 320].map(rate => ({ value: String(rate), label: `${rate} kbps` }))} />
              </label>
            )}
          </div>

          {error === 'seed' ? <ErrorNote compact text={text.replaySeedInvalid} onClose={() => setError(null)} />
            : error === 'steps' ? <ErrorNote compact text={recipeText[language].replayStepsInvalid} onClose={() => setError(null)} />
            : error && <FailureNote failure={error} onClose={() => setError(null)} />}
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-200 px-5 py-4 dark:border-white/10">
          <button type="button" onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">
            {t('cancel')}
          </button>
          <PrimaryButton
            type="button"
            onClick={() => void submit()}
            disabled={busy}
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <Repeat size={14} />} {t('replayStart')}
          </PrimaryButton>
        </div>
      </div>
    </div>
  );
};
