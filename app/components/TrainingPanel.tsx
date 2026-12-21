import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PRIMARY_BUTTON, PrimaryButton, SECONDARY_BUTTON, SecondaryButton } from './kit/Buttons';
import { CatalogSearch } from './kit/Catalog';
import { Disclosure } from './kit/Disclosure';
import { FIELD_CONTROL, FieldHint } from './kit/FieldLabel';
import { Hint } from './kit/Hint';
import { ErrorNote } from './kit/ErrorNote';
import { Notice } from './kit/Notice';
import { Skeleton } from './kit/Skeleton';
import { failureStrings } from '../i18n/failures';
import { trainingPanelStrings } from '../i18n/training';
import { trainingPreparationStrings } from '../i18n/trainingPreparation';
import { activeTrainingStrings } from '../i18n/activeTraining';
import { flashPauseStrings } from '../i18n/flashPause';
import { karaokeStatusChanged, playlistsChanged, useSystemResources } from '../services/studioQueries';
import { AlertTriangle, BookOpen, Check, ChevronDown, Clock, ChevronLeft, ChevronRight, Cpu, Download, FolderInput, FolderOutput, Headphones, Library, Loader2, Mic, Mic2, MoreHorizontal, Play, Plus, RotateCcw, Square, Trash2, Wand2, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { trainingAssetLabel } from '../i18n/trainingAssets';
import { poll } from '../services/poll';
import { karaokeReason } from '../services/karaoke';
import { ConfirmDialog } from './ConfirmDialog';
import { ManualRuntimeArchive } from './ManualDownloads';
import { StemPlayer } from './kit/StemPlayer';
import { TrainingGuide } from './TrainingGuide';
import { DropZone, LibraryPicker } from './TrainingSources';
import { Select } from './kit/Select';
import { Switch } from './kit/Switch';
import { SoundSource, type SoundPick } from './kit/SoundSource';
import { libraryTrackFile } from '../services/libraryFile';
import { soundSourceStrings } from '../i18n/soundSource';
import { RvcCodedNote } from './RvcCodedNote';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { HotStepSa3Training, sa3TrainingText } from './HotStepSa3Training';
import { FlashTraining } from './FlashTraining';
import { FlashRecordingMeta } from './FlashRecordingMeta';
import { MUSIC_CATALOGUE_CHANGED } from '../services/nativeMusicProfiles';
import {
  Dataset,
  DatasetItem,
  FieldCondition,
  PickedFile,
  PrepareRequest,
  PrepareStatus,
  Recipe,
  RecipeField,
  TrainerRecipeSchema,
  TrainerRecipeSubmission,
  TrainingRun,
  TrainingState,
  addLibrarySongs,
  addPicked,
  cancelPrepare,
  cancelRun,
  continueRun,
  retryLowVram,
  cancelListenPack,
  cancelTrainingPack,
  clock,
  createDataset,
  deleteDataset,
  deleteItem,
  deleteRun,
  describeItem,
  fetchTraining,
  downloadSize,
  importDataset,
  installCheckpoint,
  listenCheckpoints,
  installRvcBurnVoice,
  installTrainingBase,
  cancelTrainingBase,
  installListenPack,
  installTrainingPack,
  nameFromPicked,
  prepareDataset,
  revealDataset,
  setTrainAfter,
  continueTarget,
  startRun,
  stepsDone,
  takeAsIs,
  trainerRecipeSubmission,
  updateDataset,
  updateItem,
} from '../services/training';

/**
 * Training a LoRA on the user's own songs: the optional pack, a dataset of
 * songs with their style and lyrics, a recipe, and runs whose checkpoints go
 * straight to the LoRA library.
 */

const CARD = 'rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/3';
const CONTROL =
  FIELD_CONTROL;
const OUTLINE =
  'inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-700 hover:border-pink-400 hover:text-pink-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:text-zinc-200';
const LABEL = 'text-[11px] font-bold uppercase tracking-wide text-zinc-500';

const HINT = 'mt-1 text-[11px] leading-4 text-zinc-500';
const TIMING_CONFLICT = 'mt-2 text-sm font-semibold text-amber-800 dark:text-amber-300';

/** A number typed freely: the text is kept as typed, a value inside the bounds
 * is taken at once, and leaving the field brings it inside them. */
const NumberField: React.FC<{ label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; integer?: boolean; disabled?: boolean; hint?: string; hintMore?: string }> = ({ label, value, onChange, min, max, step, integer, disabled, hint, hintMore }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(current => (Number(current) === value && current.trim() !== '' ? current : String(value)));
  }, [value]);
  const inside = (next: number) => (min === undefined || next >= min) && (max === undefined || next <= max);
  const settle = () => {
    const parsed = Number(text);
    if (text.trim() === '' || !Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const bounded = Math.min(max ?? parsed, Math.max(min ?? parsed, integer ? Math.round(parsed) : parsed));
    setText(String(bounded));
    if (bounded !== value) onChange(bounded);
  };
  return (
    <label className="block">
      <span className={LABEL}>{label}{hintMore && <>{' '}<Hint text={hintMore} /></>}</span>
      <input
        type="number"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={event => {
          setText(event.target.value);
          const next = Number(event.target.value);
          if (event.target.value.trim() !== '' && Number.isFinite(next) && inside(next) && (!integer || Number.isInteger(next))) onChange(next);
        }}
        onBlur={settle}
        className={`${CONTROL} mt-1`}
      />
      {hint && <span className={`block ${HINT}`}>{hint}</span>}
    </label>
  );
};

const Choice = <T extends string>({ label, value, options, onChange, hintMore }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; hintMore?: string }) => (
  <label className="block">
    <span className={LABEL}>{label}{hintMore && <>{' '}<Hint text={hintMore} /></>}</span>
    <Select<T> label={label} value={value} onChange={onChange} className="mt-1" inputClassName={CONTROL} options={options} />
  </label>
);

/** Every setting of a run, as the engine lists them, starting from its recipe. */
function plannerTimingConflict(recipe: Recipe) {
  return recipe.preset === 'tuned' && Number(recipe.ar_crop_frames) > 0
    && recipe.lyric_timing === true && Number(recipe.cursor_weight) > 0;
}

const RecipeForm: React.FC<{ recipe: Recipe; fields: RecipeField[]; onChange: (recipe: Recipe) => void; only?: string[]; except?: string[] }> = ({ recipe, fields, onChange, only, except }) => {
  const { t, tt } = useStrings();
  const holds = (condition?: FieldCondition) => condition !== undefined && condition.values.includes(String(recipe[condition.field]));
  const groups: string[] = [];
  for (const field of fields) {
    const wanted = (!only || only.includes(field.group)) && !except?.includes(field.group);
    if (wanted && !groups.includes(field.group)) groups.push(field.group);
  }
  const control = (field: RecipeField) => {
    const label = tt(`trainingField_${field.key}`);
    const off = holds(field.off_when);
    const hint = off ? tt(`trainingHint_${field.key}_off`) : undefined;
    const value = recipe[field.key];
    if (field.kind === 'toggle') {
      return (
        <label key={field.key} className="flex items-center gap-2 pb-2 text-sm text-zinc-700 dark:text-zinc-200">
          <input type="checkbox" checked={value === true} onChange={event => onChange({ ...recipe, [field.key]: event.target.checked })} className="accent-pink-500" />
          {label}
        </label>
      );
    }
    if (field.kind === 'choice') {
      return (
        <div key={field.key} className={field.key === 'preset' ? 'min-w-0 sm:col-span-2' : undefined}>
          <Choice
            label={label}
            hintMore={field.key === 'preset' ? t('trainingHint_presetMore') : undefined}
            value={String(value)}
            options={(field.choices ?? []).map(choice => ({ value: choice, label: tt(`trainingChoice_${choice}`) }))}
            onChange={next => onChange({ ...recipe, [field.key]: next })}
          />
        </div>
      );
    }
    return (
      <NumberField
        key={field.key}
        label={label}
        value={Number(value)}
        min={field.min}
        max={field.max}
        step={field.step}
        integer={field.kind === 'integer'}
        disabled={off}
        hint={hint}
        hintMore={field.key === 'target_kl' ? t('trainingHint_target_klMore') : undefined}
        onChange={next => onChange({ ...recipe, [field.key]: next })}
      />
    );
  };
  return (
    <div className="mt-3 space-y-4">
      {groups.map(group => {
        const shown = fields.filter(field => field.group === group && (field.shown_when ?? []).every(holds));
        if (!shown.length) return null;
        const hints = shown.map(field => ({ key: field.key, text: tt(`trainingHint_${field.key}`) })).filter(entry => entry.text !== `trainingHint_${entry.key}`);
        return (
          <div key={group}>
            <p className={LABEL}>{tt(`trainingGroup_${group}`)}</p>
            <div className="mt-1.5 grid items-end gap-2 sm:grid-cols-4">{shown.map(control)}</div>
            {hints.map(entry => <p key={entry.key} className={HINT}>{entry.text}</p>)}
          </div>
        );
      })}
    </div>
  );
};

function useStrings() {
  const { t, songCount, language } = useI18n();
  const tt = t as unknown as (key: string) => string;
  const songs = songCount;
  return { t, tt, songs, language };
}

const errorText = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

/** The pack: what it holds, the requirements, and its download. */
const PackCard: React.FC<{ state: TrainingState; onError: (message: string) => void; onChanged: () => void }> = ({ state, onError, onChanged }) => {
  const { t, language } = useStrings();
  const words = trainingPanelStrings[language];
  const total = state.pack.reduce((sum, file) => sum + file.bytes, 0);
  const missing = state.pack.filter(file => !file.installed).reduce((sum, file) => sum + file.bytes, 0);
  const download = state.download && !state.download.done ? state.download : null;
  const percent = download ? Math.min(100, (100 * download.downloaded_bytes) / Math.max(1, download.total_bytes)) : 0;
  return (
    <section className={CARD}>
      <p className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white"><Download size={16} className="text-pink-500" />{t('trainingSetupTitle')}</p>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t('trainingSetupNeeds').replace('{size}', downloadSize(total, language)).replace('{vram}', String(state.min_vram_gb))}{' '}<Hint text={t('trainingSetupNeedsMore')} /></p>
      {!state.card_trains && (
        <div className="mt-2">
          {state.card_needs === 'driver' ? (
            <Notice role={null} text={words.needsDriver.replace('{driver}', String(state.trainer_driver ?? ''))}>
              <a href="https://www.nvidia.com/Download/index.aspx" target="_blank" rel="noopener noreferrer" className={SECONDARY_BUTTON}>
                {words.downloadDriver}
              </a>
            </Notice>
          ) : <Notice role={null} text={t(state.card_needs === 'architecture' ? 'trainingNeedsTuring' : 'trainingNeedsNvidia')} />}
        </div>
      )}
      <ul className="mt-3 space-y-1.5">
        {state.pack.map(file => (
          <li key={file.id} className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200">
            <span className="flex items-center gap-2">{file.installed ? <Check size={13} className="text-emerald-500" /> : <Square size={13} className="text-zinc-400" />}{trainingAssetLabel(language, file)}</span>
            <span className="tabular-nums text-zinc-500">{downloadSize(file.bytes, language)}</span>
          </li>
        ))}
      </ul>
      {download ? (
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span className="inline-flex items-center gap-1.5"><Loader2 size={13} className="animate-spin text-pink-500" />{percent.toFixed(1)}%</span>
            <span className="tabular-nums">{downloadSize(download.downloaded_bytes, language)} / {downloadSize(download.total_bytes, language)}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <div className="h-full bg-linear-to-r from-orange-500 to-pink-600 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <button type="button" onClick={() => void cancelTrainingPack().then(onChanged).catch(problem => onError(errorText(problem)))} className={`${OUTLINE} mt-3`}><X size={13} />{t('adaptersCancel')}</button>
        </div>
      ) : (
        missing > 0 && state.card_trains && (
          <PrimaryButton type="button" onClick={() => void installTrainingPack().then(onChanged).catch(problem => onError(errorText(problem)))} className="mt-3">
            <Download size={15} />{t('trainingDownload')} · {downloadSize(missing, language)}
          </PrimaryButton>
        )
      )}
      {state.download?.done && state.download.error && (
        state.download.error === 'cancelled' ? (
          <div className="mt-3"><Notice tone="info" text={words.downloadCancelled} /></div>
        ) : (
          <>
            <div className="mt-3"><ErrorNote text={failureStrings[language].trainingComponents} detail={state.download.error} /></div>
            <ManualRuntimeArchive archive={state.download.manual_archive} retryLabel={t('trainingDownload')} />
          </>
        )
      )}
    </section>
  );
};

/** The optional listening pack: songs described by ear instead of by hand. */
const ListenCard: React.FC<{ state: TrainingState; onError: (message: string) => void; onChanged: () => void }> = ({ state, onError, onChanged }) => {
  const { t, language } = useStrings();
  const listen = state.listen;
  if (!listen || listen.ready) return null;
  const missing = listen.pack.filter(file => !file.installed).reduce((sum, file) => sum + file.bytes, 0);
  const download = listen.download && !listen.download.done ? listen.download : null;
  const percent = download ? Math.min(100, (100 * download.downloaded_bytes) / Math.max(1, download.total_bytes)) : 0;
  return (
    <section className={CARD}>
      <p className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-white"><Headphones size={16} className="text-pink-500" />{t('trainingListenTitle')}</p>
      <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t('trainingListenIntro').replace('{size}', downloadSize(missing, language))}</p>
      <ul className="mt-3 space-y-1.5">
        {listen.pack.map(file => (
          <li key={file.id} className="flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-200">
            <span className="flex items-center gap-2">{file.installed ? <Check size={13} className="text-emerald-500" /> : <Square size={13} className="text-zinc-400" />}{trainingAssetLabel(language, file)}</span>
            <span className="tabular-nums text-zinc-500">{downloadSize(file.bytes, language)}</span>
          </li>
        ))}
      </ul>
      {download ? (
        <div className="mt-3">
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span className="inline-flex items-center gap-1.5"><Loader2 size={13} className="animate-spin text-pink-500" />{percent.toFixed(1)}%</span>
            <span className="tabular-nums">{downloadSize(download.downloaded_bytes, language)} / {downloadSize(download.total_bytes, language)}</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <div className="h-full bg-linear-to-r from-orange-500 to-pink-600 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <button type="button" onClick={() => void cancelListenPack().then(onChanged).catch(problem => onError(errorText(problem)))} className={`${OUTLINE} mt-3`}><X size={13} />{t('adaptersCancel')}</button>
        </div>
      ) : (
        <button type="button" onClick={() => void installListenPack().then(onChanged).catch(problem => onError(errorText(problem)))} className={`${OUTLINE} mt-3`}>
          <Download size={14} />{t('trainingDownload')} · {downloadSize(missing, language)}
        </button>
      )}
      {listen.download?.done && listen.download.error && listen.download.error !== 'cancelled' && (
        <>
          <div className="mt-3"><ErrorNote text={failureStrings[language].listenModel} detail={listen.download.error} /></div>
          <ManualRuntimeArchive archive={listen.download.manual_archive} retryLabel={t('trainingDownload')} />
        </>
      )}
    </section>
  );
};

/** Where one song stands: in the job, failed, done, or missing something. */
type SongState = { kind: 'queued' | 'working' | 'failed' | 'ready' | 'missing'; text: string };

/** Moves vocal separation to the graphics card, keeping the rest of its settings. */
const separateOnCard = async () => {
  const current = await fetch('/v1/separation/settings').then(response => {
    if (!response.ok) throw new Error(`Separation: HTTP ${response.status}`);
    return response.json();
  });
  const response = await fetch('/v1/separation/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...current, runtime: 'cuda' }) });
  if (!response.ok) throw new Error(`Separation: HTTP ${response.status}`);
};

/** Turns on the recogniser dataset lyrics need: CrisperWhisper, fetched on its first use. */
const enableRecogniser = () =>
  fetch('/v1/karaoke/status', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, provider: 'whisper' }) }).then(response => {
    if (!response.ok) throw new Error(`Karaoke: HTTP ${response.status}`);
    karaokeStatusChanged();
  });

function songState(item: DatasetItem, job: PrepareStatus | null, datasetId: string, t: (key: string) => string): SongState {
  const mine = job && job.dataset === datasetId ? job : null;
  const failure = mine?.failures.find(entry => entry.item === item.id);
  const at = mine && !mine.finished ? mine.stages.find(stage => stage.current === item.id) : undefined;
  if (at) return { kind: 'working', text: t(`trainingJob_${at.name}`) };
  if (mine && !mine.finished && mine.pending.includes(item.id)) {
    return { kind: 'queued', text: t('trainingQueued') };
  }
  if (failure) return { kind: 'failed', text: karaokeReason(t, failure.error) ?? failure.error };
  const lacks = [
    item.lyrics_state === 'wanted' ? t('trainingLacksLyrics') : '',
    item.lyrics_state === 'found' ? t('trainingLacksSections') : '',
    item.style_state !== 'done' ? t('trainingLacksStyle') : '',
  ].filter(Boolean);
  if (lacks.length) return { kind: 'missing', text: `${t('trainingLacks')} ${lacks.join(', ')}` };
  return { kind: 'ready', text: t('trainingSongReady') };
}

const StateIcon: React.FC<{ state: SongState }> = ({ state }) => {
  if (state.kind === 'working') return <Loader2 size={14} className="shrink-0 animate-spin text-pink-500" />;
  if (state.kind === 'queued') return <Clock size={14} className="shrink-0 text-zinc-400" />;
  if (state.kind === 'ready') return <Check size={14} className="shrink-0 text-emerald-500" />;
  return <AlertTriangle size={14} className="shrink-0 text-amber-500" />;
};

/** A small menu behind a "more" button. */
const MoreMenu: React.FC<{ items: { label: string; icon: React.ReactNode; onClick: () => void; danger?: boolean; disabled?: boolean }[] }> = ({ items }) => {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen(value => !value)} className={`${OUTLINE} px-2`} aria-expanded={open}><MoreHorizontal size={15} /></button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 overflow-hidden rounded-xl border border-zinc-200 bg-white py-1 shadow-xl dark:border-white/10 dark:bg-zinc-900">
          {items.map(item => (
            <button
              key={item.label}
              type="button"
              disabled={item.disabled}
              onClick={() => { setOpen(false); item.onClick(); }}
              className={`flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-sm disabled:opacity-40 ${item.danger ? 'text-rose-600 hover:bg-rose-500/10 dark:text-rose-300' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5'}`}
            >
              {item.icon}{item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/** One song opened in the list: its recording, style and lyrics to check and
 * fix, and its own "do again" buttons. */
const SongEditor: React.FC<{
  datasetId: string;
  item: DatasetItem;
  styleKind: 'style' | 'caption';
  state: SongState;
  listenReady: boolean;
  jobBusy: boolean;
  describing: boolean;
  onPrepare: (request: PrepareRequest) => void;
  onDescribe: () => void;
  onChanged: (dataset: Dataset) => void;
  onRefresh: () => void;
  onError: (message: string) => void;
}> = ({ datasetId, item, styleKind, state, listenReady, jobBusy, describing, onPrepare, onDescribe, onChanged, onRefresh, onError }) => {
  const { t } = useStrings();
  const [title, setTitle] = useState(item.title);
  const [artist, setArtist] = useState(item.artist);
  const [style, setStyle] = useState(item.style);
  const [lyrics, setLyrics] = useState(item.lyrics);
  useEffect(() => { setTitle(item.title); setArtist(item.artist); setStyle(item.style); setLyrics(item.lyrics); }, [item.id, item.title, item.artist, item.style, item.lyrics]);
  const save = (patch: Parameters<typeof updateItem>[2]) => void updateItem(datasetId, item.id, patch).then(onChanged).catch(problem => onError(errorText(problem)));
  const working = state.kind === 'working' || state.kind === 'queued';
  const redo = 'inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-pink-500 disabled:opacity-50';
  return (
    <div className="space-y-3 pb-4 pl-7 pr-1 pt-1">
      {state.kind !== 'ready' && (
        <div className="flex flex-wrap items-start gap-2">
          <p className={`min-w-0 flex-1 text-xs ${state.kind === 'working' ? 'text-pink-600 dark:text-pink-300' : state.kind === 'queued' ? 'text-zinc-500' : 'text-amber-600 dark:text-amber-300'}`}>{state.text}</p>
          {(state.kind === 'failed' || state.kind === 'missing') && (
            <button type="button" onClick={() => onPrepare({ items: [item.id], lyrics: 'missing', style: 'missing' })} disabled={jobBusy} title={jobBusy ? t('trainingRedoBusy') : undefined} className={OUTLINE}>
              <RotateCcw size={13} />{t(state.kind === 'failed' ? 'trainingRetrySong' : 'trainingFinishSong')}
            </button>
          )}
        </div>
      )}
      <StemPlayer src={`/v1/training/datasets/${datasetId}/items/${item.id}/audio`} label={t('trainingRecording')} />
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={LABEL}>{t('trainingSongTitle')}</span>
          <input value={title} onChange={event => setTitle(event.target.value)} onBlur={() => title.trim() && title !== item.title && save({ title })} className={`${CONTROL} mt-1`} />
        </label>
        <label className="block">
          <span className={LABEL}>{t('trainingSongArtist')}</span>
          <input value={artist} onChange={event => setArtist(event.target.value)} onBlur={() => artist !== item.artist && save({ artist })} className={`${CONTROL} mt-1`} />
        </label>
      </div>
      <label className="block">
        <span className="flex items-center justify-between gap-2">
          <span className={LABEL}>
            {styleKind === 'caption' ? t('trainingCaption') : t('trainingStyle')}
            {styleKind === 'caption' && <>{' '}<Hint text={t('trainingCaptionHintMore')} /></>}
          </span>
          {listenReady ? (
            <button type="button" onClick={() => onPrepare({ items: [item.id], lyrics: 'none', style: 'all' })} disabled={jobBusy} title={jobBusy ? t('trainingRedoBusy') : undefined} className={redo}><Headphones size={12} />{t('trainingListenAgain')}</button>
          ) : styleKind === 'caption' ? (
            <button type="button" onClick={onDescribe} disabled={describing} className={redo}>{describing ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />}{t('trainingDescribe')}</button>
          ) : null}
        </span>
        <textarea value={style} disabled={working} onChange={event => setStyle(event.target.value)} onBlur={() => style !== item.style && save({ style })} rows={styleKind === 'caption' ? 10 : 3} className={`${CONTROL} mt-1 text-xs ${styleKind === 'caption' ? 'font-mono' : ''}`} />
        {styleKind === 'caption' && <span className={`block ${HINT}`}>{t('trainingCaptionHint')}</span>}
      </label>
      <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-200">
        <input type="checkbox" checked={item.instrumental} disabled={working} onChange={event => save({ instrumental: event.target.checked })} className="accent-pink-500" />
        {t('trainingInstrumental')}
      </label>
      {!item.instrumental && (
        <label className="block">
          <span className="flex items-center justify-between gap-2">
            <span className={LABEL}>
              {t('trainingLyrics')}
              {item.lyrics_source && <span className="ml-2 normal-case tracking-normal text-zinc-400">{item.lyrics_source === 'recognised' ? t('trainingLyricsRecognised') : t('trainingLyricsFrom').replace('{source}', item.lyrics_source)}</span>}
            </span>
            <button type="button" onClick={() => onPrepare({ items: [item.id], lyrics: 'all', style: 'none' })} disabled={jobBusy} title={jobBusy ? t('trainingRedoBusy') : undefined} className={redo}><Mic2 size={12} />{t('trainingRecogniseAgain')}</button>
          </span>
          <textarea value={lyrics} disabled={working} onChange={event => setLyrics(event.target.value)} onBlur={() => lyrics !== item.lyrics && save({ lyrics })} rows={14} className={`${CONTROL} mt-1 font-mono text-xs`} />
        </label>
      )}
      <FlashRecordingMeta key={`${datasetId}:${item.id}`} datasetId={datasetId} item={item}
        label={LABEL} control={CONTROL} outline={OUTLINE} disabled={working || jobBusy || describing}
        onChanged={onChanged} onRefresh={onRefresh} onError={onError} />
    </div>
  );
};

const DATASET_PAGE_SIZE = 25;

/** Step one: the songs, prepared by themselves as soon as they arrive. */
const SongsStep: React.FC<{
  state: TrainingState;
  dataset: Dataset;
  job: PrepareStatus | null;
  adding: { done: number; total: number } | null;
  onAdd: (files: PickedFile[]) => void;
  onAddLibrary: (ids: string[]) => void;
  onPrepare: (request: PrepareRequest) => void;
  onNext: () => void;
  onTrainAfter: (on: boolean) => void;
  canTrainAfter: boolean;
  timingConflict: boolean;
  onChanged: (dataset: Dataset) => void;
  onRefresh: () => void;
  onError: (message: string) => void;
}> = ({ state, dataset, job, adding, onAdd, onAddLibrary, onPrepare, onNext, onTrainAfter, canTrainAfter, timingConflict, onChanged, onRefresh, onError }) => {
  const { t, tt, songs } = useStrings();
  const [open, setOpen] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState('');
  const searchContainer = useRef<HTMLDivElement>(null);
  const { language } = useI18n();
  const words = trainingPanelStrings[language];
  const searchTerm = query.trim().toLocaleLowerCase(language);
  const rows = dataset.items.map(item => ({ item, status: songState(item, job, dataset.id, tt) }));
  const matchingRows = searchTerm ? rows.filter(({ item }) =>
    [item.title, item.lyrics, item.style].some(text => text.toLocaleLowerCase(language).includes(searchTerm))
  ) : rows;
  const pages = Math.max(1, Math.ceil(matchingRows.length / DATASET_PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const offset = currentPage * DATASET_PAGE_SIZE;
  const last = Math.min(offset + DATASET_PAGE_SIZE, matchingRows.length);
  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);
  const changePage = (next: number) => {
    setOpen(null);
    setPage(next);
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    changePage(0);
  };
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
      const input = searchContainer.current?.querySelector<HTMLInputElement>('input[type="search"]');
      if (!input) return;
      event.preventDefault();
      input.focus();
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);
  const [picking, setPicking] = useState(false);
  const [recordingMic, setRecordingMic] = useState(false);
  const [describing, setDescribing] = useState<string[]>([]);
  const mine = job && job.dataset === dataset.id ? job : null;
  const jobBusy = Boolean(job && !job.finished) || Boolean(state.active);
  const listenReady = Boolean(state.listen?.ready);
  const ready = rows.filter(({ status }) => status.kind === 'ready').length;
  const total = dataset.items.reduce((sum, item) => sum + item.seconds, 0);
  const exclude = dataset.items.map(item => item.source.replace(/^song:/, ''));
  const working = Boolean(mine && !mine.finished);
  const stage = working ? mine!.stages[mine!.stages.length - 1] : undefined;
  const describe = async (ids: string[]) => {
    setDescribing(ids);
    for (const id of ids) {
      try {
        onChanged(await describeItem(dataset.id, id));
      } catch (problem) {
        onError(errorText(problem));
        break;
      } finally {
        setDescribing(current => current.filter(value => value !== id));
      }
    }
  };

  if (dataset.items.length === 0 && !adding && !query) {
    return (
      <div className="space-y-3">
        <TrainingDropZone onPicked={onAdd}>
          <button type="button" onClick={() => setPicking(value => !value)} aria-expanded={picking} className={OUTLINE}><Library size={13} />{t('trainingAddLibrary')}</button>
          <button type="button" onClick={() => setRecordingMic(value => !value)} aria-expanded={recordingMic} className={OUTLINE}><Mic size={13} />{t('trainingRecordMic')}</button>
        </TrainingDropZone>
        {recordingMic && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
            <SoundSource place="training-mic" label={t('trainingRecordMic')} sources={['mic']} need={{ min: 3, good: 30, max: 600 }} value={null}
              titleFor={() => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
              onChange={pick => { if (pick) onAddLibrary([pick.songId]); }} />
          </div>
        )}
        {picking && <LibraryPicker exclude={exclude} onAdd={ids => { setPicking(false); onAddLibrary(ids); }} onClose={() => setPicking(false)} />}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {!listenReady && <ListenCard state={state} onError={onError} onChanged={onRefresh} />}
      {mine?.notices.filter(notice => notice !== 'listen_missing').map(notice => (
        <Notice key={notice} text={tt(`trainingNotice_${notice}`)}>
          <div className="flex flex-wrap items-center gap-2">
          {notice === 'separator_on_cpu' && (
            <button type="button" onClick={() => void separateOnCard().catch(problem => onError(errorText(problem)))} className={OUTLINE}>
              <Cpu size={13} />{t('trainingSeparateOnCard')}
            </button>
          )}
          {notice === 'assistant_missing' && (
            <>
              <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models:assistant' }))} className={OUTLINE}>
                <Wand2 size={13} />{t('trainingSetUpAssistant')}
              </button>
              <button type="button" onClick={() => void takeAsIs(dataset.id).then(onChanged).then(onRefresh).catch(problem => onError(errorText(problem)))} disabled={jobBusy} className={OUTLINE}>
                <Check size={13} />{t('trainingTakeAsIs')}
              </button>
            </>
          )}
          {notice === 'recogniser_missing' && (
            <button type="button" onClick={() => void enableRecogniser().then(() => onPrepare({ lyrics: 'missing', style: 'none' })).catch(problem => onError(errorText(problem)))} disabled={jobBusy} className={OUTLINE}>
              <Mic2 size={13} />{t('trainingEnableRecogniser')}
            </button>
          )}
          </div>
        </Notice>
      ))}

      <section className={CARD}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-zinc-900 dark:text-white">
              {adding
                ? t('trainingUploading').replace('{done}', String(adding.done)).replace('{total}', String(adding.total))
                : working
                  ? stage
                    ? `${tt(`trainingJob_${stage.name}`)}${stage.total ? ` · ${stage.done}/${stage.total}` : ''}`
                    : tt('trainingJob_job')
                  : t('trainingReadyCount').replace('{ready}', String(ready)).replace('{count}', String(dataset.items.length))}
            </p>
            <p className="text-[11px] text-zinc-500">{t('trainingSongsTotal').replace('{songs}', songs(dataset.items.length)).replace('{time}', clock(total))}</p>
          </div>
          {working && <button type="button" onClick={() => void cancelPrepare().then(onRefresh)} className={OUTLINE}><X size={13} />{t('trainingStop')}</button>}
          {!working && !adding && ready < dataset.items.length && (
            <button type="button" onClick={() => onPrepare({ lyrics: 'missing', style: 'missing' })} disabled={jobBusy} className={OUTLINE}><Wand2 size={13} />{t('trainingFillMissing')}</button>
          )}
          <MoreMenu
            items={[
              { label: t('trainingAddLibrary'), icon: <Library size={14} />, onClick: () => setPicking(true), disabled: Boolean(adding) },
              { label: t('trainingRecordMic'), icon: <Mic size={14} />, onClick: () => setRecordingMic(true), disabled: Boolean(adding) },
              { label: t('trainingFillWithoutAsr'), icon: <Wand2 size={14} />, onClick: () => onPrepare({ lyrics: 'missing', style: 'missing', skip_asr: true }), disabled: jobBusy },
              { label: t('trainingAutofillAll'), icon: <Mic2 size={14} />, onClick: () => onPrepare({ lyrics: 'all', style: 'missing' }), disabled: jobBusy },
              ...(listenReady ? [{ label: t('trainingListenAll'), icon: <Headphones size={14} />, onClick: () => onPrepare({ lyrics: 'missing', style: 'all' }), disabled: jobBusy }] : []),
              ...(state.item_style === 'caption' && !listenReady ? [{ label: t('trainingDescribeAll'), icon: <Wand2 size={14} />, onClick: () => void describe(dataset.items.map(item => item.id)), disabled: describing.length > 0 }] : []),
            ]}
          />
        </div>
        {(working || adding) && (
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <div
              className="h-full bg-linear-to-r from-orange-500 to-pink-600 transition-[width]"
              style={{ width: `${adding ? (100 * adding.done) / Math.max(1, adding.total) : stage ? (100 * stage.done) / Math.max(1, stage.total) : 0}%` }}
            />
          </div>
        )}
        {picking && <LibraryPicker exclude={exclude} onAdd={ids => { setPicking(false); onAddLibrary(ids); }} onClose={() => setPicking(false)} />}
        {recordingMic && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
            <SoundSource place="training-mic" label={t('trainingRecordMic')} sources={['mic']} need={{ min: 3, good: 30, max: 600 }} value={null}
              titleFor={() => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
              onChange={pick => { if (pick) onAddLibrary([pick.songId]); }} />
          </div>
        )}

        <div ref={searchContainer} className="mt-3 flex items-center gap-2 [&_input::-webkit-search-cancel-button]:hidden">
          <CatalogSearch value={query} onChange={changeQuery} label={words.searchRecordings} />
          {query && (
            <button type="button" className={OUTLINE} aria-label={words.clearSearch} title={words.clearSearch} onClick={() => {
              searchContainer.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
              changeQuery('');
            }}><X size={14} /></button>
          )}
        </div>
        {searchTerm && matchingRows.length === 0 && (
          <p role="status" className="mt-3 text-sm text-zinc-500">{words.noSearchResults}</p>
        )}
        <div className="mt-3 divide-y divide-zinc-200 dark:divide-white/10">
          {matchingRows.slice(offset, last).map(({ item, status }) => {
            const expanded = open === item.id;
            return (
              <div key={item.id}>
                <div className="flex items-center gap-3 py-2">
                  <button type="button" onClick={() => setOpen(expanded ? null : item.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={expanded}>
                    <ChevronDown size={14} className={`shrink-0 text-zinc-400 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                    <StateIcon state={status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-zinc-900 dark:text-zinc-100">{item.title}</span>
                      {!expanded && (
                        <span className={`block truncate text-[11px] ${status.kind === 'ready' ? 'text-zinc-500' : status.kind === 'working' ? 'text-pink-600 dark:text-pink-300' : status.kind === 'queued' ? 'text-zinc-500' : 'text-amber-600 dark:text-amber-300'}`}>
                          {status.kind === 'ready' ? `${item.instrumental ? `${t('trainingInstrumental')} · ` : ''}${item.style}` : status.text}
                        </span>
                      )}
                    </span>
                  </button>
                  <span className="shrink-0 text-[11px] tabular-nums text-zinc-500">{clock(item.seconds)}</span>
                  <button
                    type="button"
                    disabled={status.kind === 'working'}
                    onClick={() => void deleteItem(dataset.id, item.id).then(onChanged).catch(problem => onError(errorText(problem)))}
                    className="shrink-0 p-1 text-zinc-400 hover:text-rose-500 disabled:opacity-40"
                    title={t('trainingDelete')}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                {expanded && (
                  <SongEditor
                    datasetId={dataset.id}
                    item={item}
                    styleKind={state.item_style}
                    state={status}
                    listenReady={listenReady}
                    jobBusy={jobBusy}
                    describing={describing.includes(item.id)}
                    onPrepare={onPrepare}
                    onDescribe={() => void describe([item.id])}
                    onChanged={onChanged}
                    onRefresh={onRefresh}
                    onError={onError}
                  />
                )}
              </div>
            );
          })}
        </div>
        {pages > 1 && <nav aria-label={t('trainingDatasets')} className="mt-3 flex items-center justify-between gap-3">
          <button type="button" className={OUTLINE} aria-label={t('trainingPreviousPage')} disabled={currentPage === 0}
            onClick={() => changePage(currentPage - 1)}><ChevronLeft size={15} /></button>
          <span className="text-xs tabular-nums text-zinc-500" aria-live="polite">{offset + 1}–{last} / {matchingRows.length}</span>
          <button type="button" className={OUTLINE} aria-label={t('trainingNextPage')} disabled={currentPage + 1 >= pages}
            onClick={() => changePage(currentPage + 1)}><ChevronRight size={15} /></button>
        </nav>}
        <div className="mt-3">
          <DropZone onPicked={onAdd} disabled={Boolean(adding)} title={t('trainingDropMore')} />
        </div>
      </section>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-3 rounded-2xl border border-zinc-200 bg-white/90 p-3 backdrop-blur-sm dark:border-white/10 dark:bg-zinc-950/90">
        {working && (
          <label className="mr-auto flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200">
            <input type="checkbox" checked={Boolean(mine?.train_after)} disabled={!mine?.train_after && (!canTrainAfter || timingConflict)} onChange={event => onTrainAfter(event.target.checked)} className="accent-pink-500" />
            YuE2: {canTrainAfter || mine?.train_after ? t('trainingTrainWhenReady') : t('trainingTrainWhenReadyNeedsPack')}
          </label>
        )}
        {working && timingConflict && <p role="alert" className={TIMING_CONFLICT}>{tt('trainingPlannerTimingConflict')}</p>}
        <PrimaryButton type="button" onClick={onNext}>{t('trainingNextTrain')}<ChevronRight size={15} /></PrimaryButton>
      </div>

    </div>
  );
};

/** Step two: what will be trained, checked, and the button that starts it. */
const TrainerRecipeForm: React.FC<{ schema: TrainerRecipeSchema; draft: TrainerRecipeSubmission; onChange: (draft: TrainerRecipeSubmission) => void; disabled: boolean }> = ({ schema, draft, onChange, disabled }) => {
  const { language } = useI18n();
  return <div className="mt-3 grid gap-3 sm:grid-cols-2">
    {schema.fields.map(field => {
      const label = field.label[language] ?? field.label.en;
      const hint = field.hint?.[language] ?? field.hint?.en;
      const update = (value: Recipe[string]) => onChange({ ...draft, values: { ...draft.values, [field.key]: value } });
      const value = draft.values[field.key];
      if (field.kind === 'toggle') {
        return <Switch key={field.key} label={label} hint={hint} checked={value === true} disabled={disabled} onChange={update} />;
      }
      if (field.kind === 'choice') {
        return <div key={field.key}>
          <span className={LABEL}>{label}</span>
          <Select<string> label={label} value={String(value)} onChange={update} disabled={disabled}
            className="mt-1" inputClassName={CONTROL} options={(field.choices ?? []).map(id => ({ value: id, label: id }))} />
          {hint && <FieldHint>{hint}</FieldHint>}
        </div>;
      }
      return <NumberField key={field.key} label={label} value={Number(value)} onChange={update} min={field.min} max={field.max}
        step={field.step ?? (field.kind === 'integer' ? 1 : undefined)} integer={field.kind === 'integer'} hint={hint} disabled={disabled} />;
    })}
  </div>;
};

const TrainStep: React.FC<{ state: TrainingState; recipe: Recipe; setRecipe: (recipe: Recipe) => void; extension?: TrainerRecipeSubmission; setExtension: (extension: TrainerRecipeSubmission) => void; trainerId: string; setTrainerId: (id: string) => void; baseId: string; setBaseId: (id: string) => void; dataset: Dataset; job: PrepareStatus | null; onTrainAfter: (on: boolean) => void; onBack: () => void; onStarted: () => void; onChanged: (dataset: Dataset) => void; onRefresh: () => void; onError: (message: string) => void; ownModelFile: string | null }> = ({ state, recipe, setRecipe, extension, setExtension, trainerId, setTrainerId, baseId, setBaseId, dataset, job, onTrainAfter, onBack, onStarted, onChanged, onRefresh, onError, ownModelFile }) => {
  const { t, tt, songs } = useStrings();
  const [advanced, setAdvanced] = useState(false);
  const [starting, setStarting] = useState(false);
  const { language } = useI18n();
  const words = trainingPanelStrings[language];
  const [trainingEngine, setTrainingEngine] = useState<'yue2' | 'sa3' | 'heartmula' | 'flash'>('yue2');
  const [installingBase, setInstallingBase] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const trainers = state.trainers ?? [];
  const selectedTrainer = trainerId ? trainers.find(option => option.id === trainerId) : trainers[0];
  const versionedInstall = Boolean(selectedTrainer && selectedTrainer.id !== trainers[0]?.id);
  const timingConflict = plannerTimingConflict(recipe);
  const availableBases = (state.training_bases ?? [])
    .filter(option => !option.requires_native_bases || selectedTrainer?.supports_native_bases)
    .sort((a, b) => Number(b.id === 'stock' || b.installed) - Number(a.id === 'stock' || a.installed));
  const base = availableBases.find(option => option.id === baseId);
  // Never silently train on stock if a selected GGUF disappeared between refreshes.
  const alternateBase = baseId !== 'stock';
  const baseDownload = state.training_base_download;
  const unsung = dataset.items.filter(item => item.lyrics_state === 'wanted').length;
  const unlaid = dataset.items.filter(item => item.lyrics_state === 'found').length;
  const unstyled = dataset.items.filter(item => item.style_state === 'wanted').length;
  const unwritten = dataset.items.filter(item => item.style_state === 'heard').length;
  const lyricsProblem = unsung ? t('trainingNeedLyrics').replace('{count}', String(unsung)) : unlaid ? t('trainingNeedSections').replace('{count}', String(unlaid)) : null;
  const styleProblem = unstyled ? t('trainingNeedStyle').replace('{count}', String(unstyled)) : unwritten ? t('trainingNeedStyleWritten').replace('{count}', String(unwritten)) : null;
  const total = dataset.items.reduce((sum, item) => sum + item.seconds, 0);
  const preparing = Boolean(job && !job.finished);
  const blocker = !dataset.items.length ? t('trainingNeedSongs') : lyricsProblem ? lyricsProblem : preparing ? t('trainingWaitPrepare') : state.active ? t('trainingBusy') : null;
  // only the previous recipe's lyric timing reads separated vocals
  const selectedPackReady = alternateBase
    ? base?.installed && state.training_shared_weights_ready && selectedTrainer?.installed
    : (state.trainer_weights_ready ?? state.pack_ready) && (selectedTrainer?.installed ?? (!trainerId && !trainers.length));
  const packReady = selectedPackReady
    && (state.separator_ready || String(recipe.preset) !== 'tuned' || recipe.lyric_timing !== true);
  const revealOwnBase = async () => {
    setRevealError(null);
    try {
      const response = await fetch('/v1/training/own-base/reveal', { method: 'POST' });
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    } catch (problem) {
      setRevealError(errorText(problem));
    }
  };
  const installBase = async (id: string) => {
    setInstallingBase(true);
    try {
      await installTrainingBase(id, versionedInstall ? selectedTrainer?.id : undefined);
      onRefresh();
    } catch (problem) {
      onError(errorText(problem));
    } finally {
      setInstallingBase(false);
    }
  };
  const start = async () => {
    setStarting(true);
    try {
      await startRun(dataset.id, dataset.name, recipe, trainers.length > 1 ? selectedTrainer?.id : undefined, base?.id, extension);
      onStarted();
    } catch (problem) {
      onError(errorText(problem));
    } finally {
      setStarting(false);
    }
  };
  const check = (ok: boolean, text: string) => (
    <li className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-200">{ok ? <Check size={14} className="text-emerald-500" /> : <AlertTriangle size={14} className="text-amber-500" />}{text}</li>
  );
  return (
    <div className="space-y-3">
      <label className="block max-w-sm">
        <span className={LABEL}>{(sa3TrainingText[language] ?? sa3TrainingText.en)[0]}</span>
        <Select<string> label={(sa3TrainingText[language] ?? sa3TrainingText.en)[0]} className="mt-1" inputClassName={CONTROL} value={trainingEngine}
          onChange={engine => setTrainingEngine(engine === 'heartmula' || engine === 'sa3' || engine === 'flash' ? engine : 'yue2')}
          options={[{ value: 'yue2', label: 'YuE2' }, { value: 'flash', label: 'ACE Music V1 Flash · HOT-Step' }, { value: 'heartmula', label: 'HeartMuLa 3B · HOT-Step' }, { value: 'sa3', label: 'Stable Audio 3 Medium · HOT-Step' }]} />
      </label>
      {job && !job.finished && job.dataset === dataset.id && job.train_after && (
        <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200">
          <input type="checkbox" checked onChange={() => onTrainAfter(false)} className="accent-pink-500" />
          YuE2: {t('trainingTrainWhenReady')}
        </label>
      )}
      {trainingEngine !== 'yue2' ? <>
        {trainingEngine === 'flash' ? <FlashTraining key={dataset.id} dataset={dataset} state={state} busy={Boolean(state.active || preparing)} language={language}
          labels={{ start: t('trainingStart'), steps: t('trainingSteps'), rank: t('loraRank'), alpha: t('loraAlpha'), lr: t('learningRate'), seed: t('seed') }}
          card={CARD} control={CONTROL} primary={PRIMARY_BUTTON} onStarted={onStarted} onRefresh={onRefresh} onError={onError} />
        : <HotStepSa3Training target={trainingEngine} key={dataset.id + trainingEngine} dataset={dataset} busy={Boolean(state.active || preparing)} language={language}
          labels={{ start: t('trainingStart'), steps: t('trainingSteps'), rank: t('loraRank'), alpha: t('loraAlpha'), learning_rate: t('learningRate'), seed: t('seed') }}
          card={CARD} control={CONTROL} primary={PRIMARY_BUTTON} onStarted={onStarted} onError={onError} />}
        <button type="button" onClick={onBack} className={OUTLINE}><ChevronLeft size={14} />{t('trainingBackSongs')}</button>
      </> : <>
      {(trainers.length > 1 || Boolean(trainerId && !selectedTrainer && trainers.length)) && <label className="block max-w-sm">
        <span className={LABEL}>{t('trainingTrainer')}</span>
        <Select<string> label={t('trainingTrainer')} className="mt-1" inputClassName={CONTROL} value={selectedTrainer?.id ?? ''}
          disabled={starting || installingBase || Boolean(baseDownload && !baseDownload.done)}
          onChange={id => { setTrainerId(id); setBaseId('stock'); }}
          options={trainers.map(option => ({ value: option.id, label: option.label }))} />
      </label>}
      {(availableBases.length > 1 || alternateBase || state.training_own_base_folder || versionedInstall) && <div className={CARD}>
        {(availableBases.length > 1 || alternateBase || state.training_own_base_folder) && <label className="block max-w-sm">
          <span className={LABEL}>{t('trainingBase')}</span>
          {ownModelFile && <FieldHint>{tt('trainingOnSetModel').replace('{file}', ownModelFile.split(/[\\/]/).pop()!.replace(/\.gguf$/i, ''))}</FieldHint>}
          <Select<string> label={t('trainingBase')} className="mt-1" inputClassName={CONTROL} value={baseId}
            disabled={starting || installingBase || Boolean(baseDownload && !baseDownload.done)}
            onChange={setBaseId}
            options={availableBases.map(option => ({ value: option.id, label: option.label }))} />
        </label>}
        {alternateBase && !base && <p role="alert" className={HINT}>{words.baseUnavailable}</p>}
        {alternateBase && base?.note && <p className={HINT}>{base.note}</p>}
        {state.training_own_base_folder && (
          <>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-sm text-zinc-700 dark:text-zinc-200">{words.ownBase}</span>
              <SecondaryButton onClick={() => void revealOwnBase()}>{words.openFolder}</SecondaryButton>
            </div>
            {revealError !== null && <div className="mt-2"><ErrorNote compact text={words.revealFailed} detail={revealError} /></div>}
          </>
        )}
        {(alternateBase || versionedInstall) && base && !packReady && !(baseDownload && !baseDownload.done) &&
          <button type="button" className={`${OUTLINE} mt-2`}
            disabled={installingBase || !state.card_trains} onClick={() => void installBase(base.id)}>
            <Download size={14} />{t('trainingDownload')}{!base.installed && ` · ${downloadSize(base.bytes, language)}`}
            {selectedTrainer && !selectedTrainer.installed && ` · ${selectedTrainer.label} (${downloadSize(selectedTrainer.bytes, language)})`}
          </button>}
        {baseDownload && !baseDownload.done && <div className="mt-2 flex items-center gap-2">
          <progress aria-label={t('trainingBase')} className="w-full" value={baseDownload.downloaded_bytes} max={Math.max(1, baseDownload.total_bytes)} />
          <button type="button" className={OUTLINE}
            onClick={() => void cancelTrainingBase().then(onRefresh).catch(problem => onError(errorText(problem)))}>{t('trainingStop')}</button>
        </div>}
        {baseDownload?.error && <div className="mt-2"><ErrorNote text={failureStrings[language].trainingBase} detail={baseDownload.error} /></div>}
      </div>}
      {!alternateBase && !versionedInstall && !packReady && <PackCard state={state} onError={onError} onChanged={onRefresh} />}
      <section className={CARD}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>
            <span className={LABEL}>{t('trainingLoraName')}</span>
            <input key={`${dataset.id}-name`} defaultValue={dataset.name} onBlur={event => event.target.value.trim() && event.target.value !== dataset.name && void updateDataset(dataset.id, { name: event.target.value }).then(onChanged).catch(problem => onError(errorText(problem)))} className={`${CONTROL} mt-1`} />
          </label>
          <label>
            <span className={LABEL}>{t('trainingTrigger')}</span>
            <input key={`${dataset.id}-trigger`} defaultValue={dataset.trigger} onBlur={event => event.target.value !== dataset.trigger && void updateDataset(dataset.id, { trigger: event.target.value }).then(onChanged).catch(problem => onError(errorText(problem)))} className={`${CONTROL} mt-1`} />
            <span className={`block ${HINT}`}>{t('trainingTriggerHint')}</span>
          </label>
        </div>
        <ul className="mt-4 space-y-1.5">
          {check(dataset.items.length > 0, t('trainingSongsTotal').replace('{songs}', songs(dataset.items.length)).replace('{time}', clock(total)))}
          {check(!lyricsProblem, lyricsProblem ?? t('trainingCheckLyrics'))}
          {check(!styleProblem, styleProblem ?? t('trainingCheckStyle'))}
        </ul>
        {/* the way past found lyrics and heard styles without an assistant,
            here as well as on the preparation step, where it can be missed */}
        {(unlaid > 0 || unwritten > 0) && !preparing && (
          <button type="button" onClick={() => void takeAsIs(dataset.id).then(onChanged).then(onRefresh).catch(problem => onError(errorText(problem)))} className={`${OUTLINE} mt-3`}>
            <Check size={13} />{t('trainingTakeAsIs')}
          </button>
        )}
        <RecipeForm recipe={recipe} fields={state.recipe_fields} onChange={setRecipe} only={['stop']} />
        {JSON.stringify(recipe) !== JSON.stringify(state.recipe_defaults) && (
          <div className="mt-4">
            <button type="button" onClick={() => setRecipe(state.recipe_defaults)} className={OUTLINE}>{tt('trainingResetRecipe')}</button>
          </div>
        )}
        {Boolean(selectedTrainer?.recipe_presets?.length) && <div className="mt-3 flex flex-wrap gap-2">
          {selectedTrainer?.recipe_presets?.map(preset => <SecondaryButton key={preset.id} disabled={starting}
            onClick={() => setRecipe({ ...recipe, ...preset.values })}>{preset.label[language] ?? preset.label.en}</SecondaryButton>)}
        </div>}
        {selectedTrainer?.recipe_schema && extension && <TrainerRecipeForm key={extension.revision}
          schema={selectedTrainer.recipe_schema} draft={extension} disabled={starting} onChange={setExtension} />}
        {recipe.stop === 'epochs' && (
          <p className={HINT}>
            {t('trainingEpochSteps')
              .replace('{epochs}', String(recipe.epochs))
              .replace('{songs}', String(dataset.items.length))
              .replace('{steps}', String(Number(recipe.epochs) * dataset.items.length))}
          </p>
        )}
        <button type="button" onClick={() => setAdvanced(value => !value)} className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" aria-expanded={advanced}>
          <ChevronDown size={13} className={`transition-transform ${advanced ? 'rotate-180' : ''}`} />{t('trainingAdvanced')}
        </button>
        {advanced && <RecipeForm recipe={recipe} fields={state.recipe_fields} onChange={setRecipe} except={['stop']} />}
        {timingConflict && <p role="alert" className={TIMING_CONFLICT}>{tt('trainingPlannerTimingConflict')}</p>}
      </section>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-white/90 p-3 dark:border-white/10 dark:bg-zinc-950/90">
        <button type="button" onClick={onBack} className={OUTLINE}><ChevronLeft size={14} />{t('trainingBackSongs')}</button>
        <div className="flex items-center gap-3">
          {blocker && <span className="text-xs text-zinc-500">{blocker}</span>}
          <PrimaryButton type="button" onClick={() => void start()} disabled={timingConflict || Boolean(blocker) || !packReady || starting}>
            {starting ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}{t('trainingStart')}
          </PrimaryButton>
        </div>
      </div>
      </>}
    </div>
  );
};

/** The datasets as cards, and the drop zone that makes a new one. */
const DatasetList: React.FC<{ state: TrainingState; busy: boolean; onOpen: (id: string) => void; onNew: (files: PickedFile[]) => void; onRecording: (take: SoundPick) => void; onImport: (files: File[]) => void; importing: boolean }> = ({ state, busy, onOpen, onNew, onRecording, onImport, importing }) => {
  const { t, songs } = useStrings();
  const { language } = useI18n();
  const [recordingMic, setRecordingMic] = useState(false);
  const importPicker = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    importPicker.current?.setAttribute('webkitdirectory', '');
  }, []);
  const job = state.prepare;
  return (
    <div className="space-y-4">
      <TrainingDropZone onPicked={onNew} disabled={busy}>
        <button type="button" onClick={() => setRecordingMic(value => !value)} aria-expanded={recordingMic} className={OUTLINE}><Mic size={13} />{t('trainingRecordMic')}</button>
      </TrainingDropZone>
      {recordingMic && (
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-white/10">
          <SoundSource place="training-mic" label={t('trainingRecordMic')} sources={['mic']} need={{ min: 3, good: 30, max: 600 }} value={null} disabled={busy}
            titleFor={() => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`}
            onChange={pick => { if (pick) onRecording(pick); }} />
        </div>
      )}
      {state.datasets.length > 0 && (
        <div className="flex items-center justify-between">
          <p className={LABEL}>{t('trainingDatasets')}</p>
          <button type="button" onClick={() => importPicker.current?.click()} disabled={importing} className={OUTLINE} title={t('trainingImportHint')}>
            {importing ? <Loader2 size={13} className="animate-spin" /> : <FolderInput size={13} />}{t('trainingImport')}
          </button>
        </div>
      )}
      <input ref={importPicker} type="file" multiple className="hidden" onChange={event => { onImport(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
      <div className="grid gap-3 sm:grid-cols-2">
        {state.datasets.map(dataset => {
          const ready = dataset.items.filter(item => item.lyrics_state === 'done' && item.style_state === 'done').length;
          const preparing = job && !job.finished && job.dataset === dataset.id;
          const training = state.runs.some(run => run.dataset_id === dataset.id && run.status === 'running');
          const minutes = Math.round(dataset.items.reduce((sum, item) => sum + item.seconds, 0) / 60);
          return (
            <button key={dataset.id} type="button" onClick={() => onOpen(dataset.id)} className={`${CARD} text-left transition-colors hover:border-pink-400/60`}>
              <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{dataset.name}</p>
              <p className="mt-1 text-xs text-zinc-500">{t('trainingCardSongs').replace('{songs}', songs(dataset.items.length)).replace('{minutes}', String(minutes))}</p>
              <p className="mt-2 flex items-center gap-1.5 text-xs">
                {preparing ? <><Loader2 size={12} className="animate-spin text-pink-500" /><span className="text-pink-600 dark:text-pink-300">{t('trainingCardPreparing')}</span></>
                  : training ? <><Loader2 size={12} className="animate-spin text-pink-500" /><span className="text-pink-600 dark:text-pink-300">{t('trainingCardTraining')}</span></>
                  : ready === dataset.items.length && ready > 0 ? <><Check size={12} className="text-emerald-500" /><span className="text-emerald-600 dark:text-emerald-400">{t('trainingCardReady')}</span></>
                  : <><AlertTriangle size={12} className="text-amber-500" /><span className="text-amber-600 dark:text-amber-300">{t('trainingReadyCount').replace('{ready}', String(ready)).replace('{count}', String(dataset.items.length))}</span></>}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
};

/** The loss over the steps so far, as a line. */
const LossLine: React.FC<{ steps: TrainingRun['steps'] }> = ({ steps }) => {
  if (steps.length < 2) return null;
  const losses = steps.map(step => step.loss);
  const low = Math.min(...losses);
  const high = Math.max(...losses);
  const span = Math.max(1e-9, high - low);
  const last = steps[steps.length - 1].step;
  const points = steps.map(step => `${(100 * step.step) / last},${36 - (34 * (step.loss - low)) / span}`).join(' ');
  return (
    <svg viewBox="0 0 100 38" preserveAspectRatio="none" className="mt-2 h-16 w-full" aria-hidden>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" className="text-pink-500" />
    </svg>
  );
};

const isYue2 = (run: TrainingRun) => run.engine === 'yue2' || run.engine === 'yue2-cpp';
const isFlashRecording = (run: TrainingRun) => run.engine === 'hotstep' && run.flash_settings?.source === 'recordings';
const isFlashPaused = (run: TrainingRun) => isFlashRecording(run) && run.status === 'cancelled' && run.code === 'flash_paused';
const isInterruptedTraining = (run: TrainingRun) => run.status === 'interrupted' && (isYue2(run) || isFlashRecording(run));

/** Trains a stopped or finished run further: the steps it is to reach in
 *  all, from the checkpoint the server says it can go on from. */
const ContinueRun: React.FC<{ run: TrainingRun; busy: boolean; onChanged: () => void; onError: (message: string) => void }> = ({ run, busy, onChanged, onError }) => {
  const { t, tt, language } = useStrings();
  const from = run.resume_step;
  const [steps, setSteps] = useState('');
  const [starting, setStarting] = useState(false);
  const pending = useRef(false);
  if (from === undefined) {
    const explain = run.checkpoints.length > 0 || isInterruptedTraining(run) || isFlashPaused(run);
    return run.resume_refused && explain ? <p className="mt-3 text-[11px] leading-4 text-zinc-500">{tt(`trainingResume_${run.resume_refused}`)}</p> : null;
  }
  const suggested = continueTarget(run, from);
  const lastStep = run.steps[run.steps.length - 1]?.step;
  const target = Number(steps || suggested);
  const flash = isFlashRecording(run);
  const valid = Number.isInteger(target) && target > from
    && (!flash || (/^\d*$/.test(steps) && target < 2147483647));
  const start = () => {
    if (!valid || pending.current || busy) return;
    pending.current = true;
    setStarting(true);
    void continueRun(run.id, target)
      .then(onChanged)
      .catch(problem => onError(errorText(problem)))
      .finally(() => {
        pending.current = false;
        setStarting(false);
      });
  };
  return (
    <div className="mt-3 rounded-lg border border-zinc-200 p-2.5 dark:border-white/10">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={start} disabled={!valid || starting || busy} className={OUTLINE}>
          {starting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
          {t('trainingContinue')}
        </button>
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-500">
          {t('trainingContinueTo')}
          <input
            value={steps}
            onChange={event => setSteps(flash ? event.target.value : event.target.value.replace(/[^0-9]/g, ''))}
            aria-invalid={flash && !valid}
            onKeyDown={event => { if (event.key === 'Enter') start(); }}
            placeholder={String(suggested)}
            inputMode="numeric"
            aria-label={t('trainingContinueTo')}
            className="w-24 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs tabular-nums text-zinc-900 outline-hidden focus:border-pink-500 dark:border-white/10 dark:bg-black/30 dark:text-white"
          />
        </label>
      </div>
      {busy && <p className={HINT}>{activeTrainingStrings[language].busy}</p>}
      {run.status === 'interrupted' && lastStep !== undefined && (!flash || valid) && (
        <div className="mt-1.5"><Notice variant="plain" text={tt('trainingInterruptedAt').replace('{step}', String(lastStep)).replace('{from}', String(from)).replace('{to}', String(target))} /></div>
      )}
      <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">{tt('trainingContinueHint').replace('{step}', String(from))}</p>
    </div>
  );
};

function preparationHint(run: TrainingRun, language: keyof typeof trainingPreparationStrings) {
  if (!isYue2(run) || run.status !== 'failed' || !run.error) return;
  if (run.stage && run.stage !== 'prepare') return;
  const stopped = /^prepare stopped \(exit (?:code|status): 1\)(?:: (.+))?$/.exec(run.error);
  if (!stopped) return;

  const prefix = 'YuE2 native preparation: ';
  let reason = stopped[1];
  if (!reason && run.log) {
    for (const line of run.log) {
      if (line.startsWith(prefix)) reason = line;
    }
  }
  if (reason?.startsWith(prefix)) reason = reason.slice(prefix.length);
  const hints = trainingPreparationStrings[language];
  if (reason === 'every track exceeds the YuE2 context; none can train') return hints.context;
  if (reason && /^cannot (?:write dataset manifest|create payload directory|write prepared latent payload)(?:$|[: ])/.test(reason)) {
    return hints.write;
  }
  return hints.details;
}

const RunCard: React.FC<{ run: TrainingRun; continueBusy: boolean; onChanged: () => void; onError: (message: string | null) => void; onDelete: () => void }> = ({ run, continueBusy, onChanged, onError, onDelete }) => {
  const { t, tt } = useStrings();
  const [preparingTakes, setPreparingTakes] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retryPending = useRef(false);
  const retry = async () => {
    if (continueBusy || retryPending.current) return;
    retryPending.current = true;
    onError(null);
    setRetrying(true);
    try {
      await retryLowVram(run.id);
      await onChanged();
    } catch (problem) {
      onError(errorText(problem));
    } finally {
      retryPending.current = false;
      setRetrying(false);
    }
  };
  const compareCheckpoints = async () => {
    setPreparingTakes(true);
    try {
      const { playlist_id } = await listenCheckpoints(run.id);
      await playlistsChanged();
      window.history.pushState({}, '', '/playlist/' + encodeURIComponent(playlist_id));
      window.dispatchEvent(new PopStateEvent('popstate'));
    } catch (problem) {
      onError(errorText(problem));
    } finally {
      setPreparingTakes(false);
    }
  };
  const running = run.status === 'running';
  const paused = isFlashPaused(run);
  const rvc = run.engine === 'rvc-burn';
  const { language } = useI18n();
  const voiceWords = voiceReplaceStrings[language];
  const singWith = React.useContext(SingWithVoice);
  const [installingRvcVoice, setInstallingRvcVoice] = useState(false);
  const last = run.steps[run.steps.length - 1];
  const cap = Number(run.recipe.steps) || 1;
  // an engine that stops on drift reports it per step; the stop is on the mean of the last 20
  const target = Number(run.recipe.target_kl ?? 0);
  // the base-matched method does not measure the planner's KL
  const tunedRun = String(run.recipe.preset ?? 'tuned') === 'tuned';
  const lastKl = tunedRun ? run.steps.slice(-20).map(step => step.ar_kl).filter((kl): kl is number => typeof kl === 'number') : [];
  const kl = lastKl.length ? lastKl.reduce((a, b) => a + b, 0) / lastKl.length : null;
  const recent = run.steps.slice(-10).map(step => step.step_ms).filter((ms): ms is number => typeof ms === 'number');
  const perStep = recent.length ? recent.reduce((a, b) => a + b, 0) / recent.length / 1000 : 0;
  const left = last && perStep && target <= 0 ? (cap - last.step) * perStep : 0;
  const part = running ? run.step_stage ?? null : null;
  const done = stepsDone(last?.step, part);
  const percent = last || part ? Math.min(100, 100 * Math.max(done / cap, target > 0 && kl !== null ? kl / target : 0)) : 0;
  const stageIndex = run.stage ? run.stages.indexOf(run.stage) : run.status === 'done' ? run.stages.length : -1;
  // A card whose own memory is full borrows system memory through the
  // driver, and a run that took an hour takes a day; the log does not say so.
  const gpu = useSystemResources<{ poll_interval_ms?: number; resources?: { gpus?: { vram_used_mb: number; vram_total_mb: number }[] } }>(running).data?.resources?.gpus?.[0];
  const cardFull = running && gpu !== undefined && gpu.vram_total_mb > 0 && gpu.vram_used_mb / gpu.vram_total_mb >= 0.97;
  const onCpu = running && run.device === 'CPU';
  const tone = { running: 'text-pink-600 dark:text-pink-300', done: 'text-emerald-600 dark:text-emerald-400', failed: 'text-rose-600 dark:text-rose-300', cancelled: 'text-zinc-500', interrupted: 'text-amber-600 dark:text-amber-300' }[run.status];
  return (
    <section id={`training-run-${run.id}`} tabIndex={-1} className={CARD}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white">{run.name}</p>
          <p className="mt-0.5 text-[11px] text-zinc-500">{run.dataset_name}{rvc ? ' · RVC · Burn CUDA' : ''}{run.engine === 'hotstep' ? (run.recipe.preset === 'hotstep-flash' ? ` · ACE Music V1 Flash · HOT-Step ${run.stages.includes('flash-dit-train') ? 'DiT' : 'LM'}` : run.recipe.preset === 'hotstep-heartmula' ? ' · HeartMuLa 3B · HOT-Step' : ' · Stable Audio 3 Medium · HOT-Step') : ''}{run.trigger ? ` · ${run.trigger}` : ''} · {tunedRun
            ? <>{target > 0 ? `KL ${target} · ≤ ` : ''}{cap} {t('trainingSteps')}</>
            : (run.engine === 'hotstep' || rvc) ? <>{cap} {t('trainingSteps')}</> : <>{tt(`trainingPresetName_${run.recipe.preset}`)} · {cap} {t('trainingSteps')} · {t('trainingSongsPerStep')}: {Number(run.recipe.grad_accum ?? 1)}</>}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`inline-flex items-center gap-1 text-xs font-semibold ${tone}`}>{running && <Loader2 size={12} className="animate-spin" />}{paused ? flashPauseStrings[language].paused : tt(`trainingStatus_${run.status}`)}</span>
          {running ? (
            <button type="button" onClick={() => void cancelRun(run.id).then(onChanged).catch(problem => onError(errorText(problem)))} className={OUTLINE}><X size={13} />{t('trainingStop')}</button>
          ) : (
            <button type="button" onClick={onDelete} className={`${OUTLINE} hover:border-rose-400 hover:text-rose-600`} title={t('trainingDelete')}><Trash2 size={13} /></button>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-1">
        {run.stages.map((stage, index) => (
          <span
            key={stage}
            className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
              index < stageIndex ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : index === stageIndex ? 'bg-pink-500/15 text-pink-600 dark:text-pink-300' : 'bg-zinc-200/60 text-zinc-500 dark:bg-white/5'
            }`}
          >
            {tt(`trainingStage_${stage === 'sa3-train' || stage === 'heartmula-train' || stage === 'flash-lm-train' || stage === 'flash-dit-train' || stage === 'rvc-burn' ? 'train' : stage === 'heartmula-prepare' || stage === 'flash-prepare' || stage === 'flash-corpus' ? 'prepare' : stage}`)}
          </span>
        ))}
      </div>

      {(last || part) && (
        <>
          {last && (
            <div className="mt-3 flex items-baseline justify-between text-[11px] tabular-nums text-zinc-600 dark:text-zinc-300">
              <span>{t('trainingStep')} {last.step} · {t('trainingLoss')} {last.loss.toFixed(3)}{kl !== null ? ` · KL ${kl.toFixed(2)}${target > 0 ? ` / ${target}` : ''}` : ''}</span>
              {running && left > 0 && <span>{clock(left)} {t('trainingLeft')}</span>}
            </div>
          )}
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <div className="h-full bg-linear-to-r from-orange-500 to-pink-600 transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          {part && (
            <p className="mt-1 text-[11px] tabular-nums text-zinc-500">
              {(part.of ? t('trainingStepPartOf') : t('trainingStepPart'))
                .replace('{step}', String(part.step))
                .replace('{steps}', String(cap))
                .replace('{index}', String(part.index))
                .replace('{of}', String(part.of ?? ''))
                .replace('{part}', tt(`trainingPart_${part.stage.replace(/ /g, '_')}`))}
            </p>
          )}
          {last && <LossLine steps={run.steps} />}
        </>
      )}
      {running && run.device && !onCpu && <p className="mt-1.5 text-[11px] text-zinc-500">{t('trainingOnDevice').replace('{device}', run.device)}</p>}
      {onCpu && <div className="mt-2"><Notice text={t('trainingOnCpuWarning')} /></div>}
      {running && !onCpu && run.f32_path && <div className="mt-2"><Notice text={t('trainingF32Path')} /></div>}
      {running && !onCpu && cardFull && <div className="mt-2"><Notice text={t(tunedRun ? 'trainingCardFullWarning' : 'trainingCardFullWarningPreset')} /></div>}

      {rvc && run.rvc_best_checkpoint && <p className="mt-2 text-xs">
        {t('trainingCheckpoints')} · {t('trainingStep')} {run.rvc_best_checkpoint.step} · Mel {run.rvc_best_checkpoint.mel.toFixed(3)}
      </p>}
      {rvc && run.rvc_voice_id && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" role="status">
          <span>{voiceWords.trainReady.replace('{name}', run.name)}</span>
          {singWith && <button type="button" className={OUTLINE} onClick={() => singWith(run.rvc_voice_id!)}>{voiceWords.singWith}</button>}
        </div>
      )}
      {rvc && run.install_error && (
        <div className="mt-2 space-y-1.5">
          <RvcCodedNote failure={{ code: 'voice_install_failed', detail: run.install_error.error }} />
          <button type="button" disabled={installingRvcVoice} className={OUTLINE}
            onClick={() => {
              setInstallingRvcVoice(true);
              void installRvcBurnVoice(run.id).then(onChanged).catch(problem => onError(errorText(problem)))
                .finally(() => setInstallingRvcVoice(false));
            }}>
            {voiceWords.retryInstall}
          </button>
        </div>
      )}
      {run.trainer && <p className="mt-2 text-xs">{t('trainingTrainer')} · {run.trainer.id} · {run.trainer.version.slice(0, 12)}</p>}
      {run.training_base && <p className="break-all text-xs">{t('trainingBase')} · {run.training_base.id.replace(/^gguf:/, '')}</p>}
      {run.output_adapter && <p className="mt-3 text-xs">{t('trainingLoraName')}: <code>{run.output_adapter}</code></p>}
      {run.checkpoints.length > 0 && (
        <div className="mt-3">
          <p className={LABEL}>{t('trainingCheckpoints')}{' '}<Hint text={t('trainingCheckpointFilesMore')} /></p>
          {run.engine === 'yue2-cpp' && <button className={OUTLINE} type="button" disabled={preparingTakes} onClick={() => void compareCheckpoints()}>
            {preparingTakes ? <Loader2 size={14} className="animate-spin" /> : <Headphones size={14} />}
            {{ en: 'Compare all checkpoints · 35 s per take', ru: 'Сравнить все чекпойнты · 35 с на дубль', pt: 'Comparar checkpoints · 35 s por tomada', ja: '全チェックポイントを比較 · 各35秒', ko: '전체 체크포인트 비교 · 테이크당 35초', zh: '比较所有检查点 · 每个版本 35 秒', hu: 'Mentett modellállapotok összehasonlítása · 35 mp felvételenként', de: 'Alle Checkpoints vergleichen · 35 s pro Aufnahme' }[language]}
          </button>}
          <div className="mt-1.5 flex flex-wrap gap-2">
            {[...run.checkpoints].sort((a, b) => a - b).map(step => {
              const installed = run.installed.includes(step);
              return (
                <button
                  key={step}
                  type="button"
                  disabled={installed}
                  onClick={() =>
                    void installCheckpoint(run.id, step)
                      .then(() => {
                        window.dispatchEvent(new CustomEvent('yue:adapters-changed'));
                        window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: t('trainingAdded'), type: 'success' } }));
                        onChanged();
                      })
                      .catch(problem => onError(errorText(problem)))
                  }
                  className={`${OUTLINE} ${installed ? 'text-emerald-600 dark:text-emerald-400' : ''}`}
                >
                  {installed ? <Check size={13} /> : <Plus size={13} />}
                  {t('trainingStep')} {step} · {installed ? t('trainingInLora') : t('trainingToLora')}
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">{t('trainingCheckpointFiles')}</p>
        </div>
      )}

      {(run.continuations ?? []).length > 0 && (
        <p className="mt-2 text-[11px] text-zinc-500">
          {(run.continuations ?? []).map(({ from, to }) => tt('trainingContinued').replace('{from}', String(from)).replace('{to}', String(to))).join(' · ')}
        </p>
      )}

      {!running && <ContinueRun run={run} busy={continueBusy} onChanged={onChanged} onError={onError} />}

      {!paused && run.error && <div className="mt-3"><ErrorNote text={failureStrings[language].trainingStopped} detail={run.error} hint={preparationHint(run, language)} /></div>}
      {run.status === 'failed' && run.low_vram_retry_ready === true && (
        <div className="mt-3 rounded-lg border border-zinc-200 p-2.5 dark:border-white/10">
          <button type="button" onClick={retry} disabled={continueBusy || retrying} className={OUTLINE}>
            {retrying ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            {activeTrainingStrings[language].retryLowVram}
          </button>
          {continueBusy && <p className={HINT}>{activeTrainingStrings[language].busy}</p>}
          <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">{activeTrainingStrings[language].retryLowVramHint}</p>
        </div>
      )}
      {run.log && run.log.length > 0 && (
        <Disclosure className="mt-2" title={t('trainingLog')}>
          <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-zinc-100 p-2 text-[10px] leading-4 text-zinc-600 dark:bg-black/30 dark:text-zinc-400">{run.log.join('\n')}</pre>
        </Disclosure>
      )}
    </section>
  );
};

type Step = 'songs' | 'train' | 'result';

const SingWithVoice = React.createContext<((voiceId: string) => void) | undefined>(undefined);

function TrainingDropZone({ onPicked, disabled, children }: { onPicked: (files: PickedFile[]) => void; disabled?: boolean; children?: React.ReactNode }) {
  const { t } = useStrings();
  return <DropZone large onPicked={onPicked} disabled={disabled}
    title={t('trainingDropTitle')} hint={t('trainingDropHint')}>{children}</DropZone>;
}

export const TrainingPanel: React.FC<{ onSingWith?: (voiceId: string) => void }> = ({ onSingWith }) => {
  const { t, tt } = useStrings();
  const { language } = useI18n();
  const [state, setState] = useState<TrainingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingRecording, setLoadingRecording] = useState(false);
  const [recordingError, setRecordingError] = useState<{ take: SoundPick; detail: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('songs');
  const [focusRunId, setFocusRunId] = useState<string | null>(null);
  useEffect(() => {
    if (focusRunId === null) return;
    document.getElementById(`training-run-${focusRunId}`)?.focus();
    setFocusRunId(null);
  }, [focusRunId]);
  const [recipes, setRecipes] = useState<Record<string, Recipe>>({});
  const [extensionDrafts, setExtensionDrafts] = useState<Record<string, TrainerRecipeSubmission>>({});
  const [bases, setBases] = useState<Record<string, string>>({});
  const [trainerIds, setTrainerIds] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<{ kind: 'dataset' | 'run'; id: string } | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  // a LoRA trains on the set's backbone even while songs are made on the person's own model
  const [ownModel, setOwnModel] = useState<string | null>(null);
  const [ownModelNames, setOwnModelNames] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    void fetch('/setup/own-model')
      .then(response => (response.ok ? response.json() : null))
      .then((body: { selected?: string | null; selected_name?: Record<string, string> | null } | null) => {
        setOwnModel(body?.selected ?? null);
        setOwnModelNames(body?.selected_name ?? null);
      })
      .catch((problem: unknown) => console.warn('[training] the own model was not read:', errorText(problem)));
  }, []);

  // the service being away is its own message, gone as soon as it answers again
  const [offline, setOffline] = useState<string | null>(null);
  const refreshId = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    try {
      const next = await fetchTraining();
      if (id !== refreshId.current) return;
      setState(next);
      setOffline(null);
    } catch (problem) {
      if (id === refreshId.current) setOffline(errorText(problem));
    }
  }, []);

  const job = state?.prepare ?? null;
  const busy = Boolean(state?.active || (job && !job.finished) || adding || (state?.download && !state.download.done) || (state?.listen?.download && !state.listen.download.done));
  useEffect(() => {
    return poll(refresh, busy ? 1500 : 5000);
  }, [refresh, busy]);
  useEffect(() => {
    const catalogueChanged = () => void refresh();
    window.addEventListener(MUSIC_CATALOGUE_CHANGED, catalogueChanged);
    return () => window.removeEventListener(MUSIC_CATALOGUE_CHANGED, catalogueChanged);
  }, [refresh]);

  // Only a new automatic start should switch tabs, not reopening the dataset.
  const previousAutoRun = useRef(job?.run);
  useEffect(() => {
    if (job?.run && job.run !== previousAutoRun.current && job.dataset === openId) setStep('result');
    previousAutoRun.current = job?.run;
  }, [job?.run, job?.dataset, openId]);

  const dataset = state?.datasets.find(entry => entry.id === openId) ?? null;
  const chosenTrainerId = dataset ? trainerIds[dataset.id] : undefined;
  const selectedTrainer = chosenTrainerId ? state?.trainers?.find(trainer => trainer.id === chosenTrainerId) : state?.trainers?.[0];
  const extensionKey = JSON.stringify([dataset?.id, selectedTrainer?.id]);
  const recipeKey = JSON.stringify([dataset?.id, selectedTrainer?.id, selectedTrainer?.version]);
  const extension = trainerRecipeSubmission(selectedTrainer?.recipe_schema, extensionDrafts[extensionKey]);
  const replace = (next: Dataset) => setState(current => (current ? { ...current, datasets: current.datasets.map(entry => (entry.id === next.id ? next : entry)) } : current));

  const addAndPrepare = async (id: string, files: PickedFile[]) => {
    setError(null);
    try {
      const next = await addPicked(id, files, (done, total) => setAdding({ done, total }));
      if (next) replace(next);
      setAdding(null);
      await prepareDataset(id, { lyrics: 'missing', style: 'missing' });
      await refresh();
    } catch (problem) {
      setAdding(null);
      setError(errorText(problem));
    }
  };

  const createFrom = async (files: PickedFile[]) => {
    setRecordingError(null);
    try {
      const made = await createDataset(nameFromPicked(files) || t('trainingNewDataset'), '');
      await refresh();
      setOpenId(made.id);
      setStep('songs');
      await addAndPrepare(made.id, files);
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  const createFromRecording = async (take: SoundPick) => {
    setRecordingError(null);
    setLoadingRecording(true);
    try {
      const file = await libraryTrackFile(take.songId, take.title);
      await createFrom([{ file, folder: '' }]);
    } catch (problem) {
      setRecordingError({ take, detail: errorText(problem) });
    } finally {
      setLoadingRecording(false);
    }
  };

  const importFolder = async (files: File[]) => {
    if (files.length === 0) return;
    setImporting(true);
    try {
      const made = await importDataset(files);
      await refresh();
      setOpenId(made.id);
      setStep('songs');
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setImporting(false);
    }
  };

  const prepare = async (request: PrepareRequest & { retry?: boolean }) => {
    if (!dataset) return;
    setError(null);
    try {
      await prepareDataset(dataset.id, request);
      await refresh();
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  const trainAfter = async (on: boolean) => {
    if (!dataset || !state || (on && timingConflict)) return;
    try {
      await setTrainAfter(on ? { name: dataset.name, recipe,
        base_id: bases[dataset.id], trainer_id: chosenTrainerId } : null, extension);
      await refresh();
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  const confirmDelete = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    try {
      if (target.kind === 'dataset') {
        await deleteDataset(target.id);
        setOpenId(null);
      } else await deleteRun(target.id);
      await refresh();
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  const words = trainingPanelStrings[language];
  const loadError = offline === null ? null : (
    <ErrorNote compact text={words.loadFailed} detail={offline} action={{ label: words.retry, run: () => void refresh() }} />
  );
  if (!state) return loadError ?? <Skeleton />;
  const jobFailures = job && dataset && job.dataset === dataset.id && job.finished
    ? job.failures.filter(failure => !failure.item)
    : [];
  const selectedBase = dataset && bases[dataset.id];
  const fields = state.recipe_fields.filter(field => field.key !== 'low_vram' && field.key !== 'ar_crop_frames');
  const defaults = { ...state.recipe_defaults };
  delete defaults.low_vram;
  delete defaults.ar_crop_frames;
  selectedTrainer?.memory_recipe_fields?.forEach(field => {
    if (field.key !== 'low_vram' && field.key !== 'ar_crop_frames') return;
    if (fields.some(existing => existing.key === field.key)) return;
    fields.push(field);
    defaults[field.key] = field.key === 'low_vram' ? false : 0;
  });
  const recipe = { ...defaults, ...recipes[recipeKey] };
  if (!('low_vram' in defaults)) delete recipe.low_vram;
  if (!('ar_crop_frames' in defaults)) delete recipe.ar_crop_frames;
  else if (recipe.preset !== 'tuned') recipe.ar_crop_frames = 0;
  const timingConflict = plannerTimingConflict(recipe);
  const canTrainAfter = !selectedBase || selectedBase === 'stock'
    ? (state.trainer_weights_ready ?? state.pack_ready) && (selectedTrainer?.installed ?? (!chosenTrainerId && !state.trainers?.length))
    : Boolean(state.training_shared_weights_ready && selectedTrainer?.installed
      && state.training_bases?.some(base => base.id === selectedBase && base.installed
        && (!base.requires_native_bases || selectedTrainer?.supports_native_bases)));
  const runs = dataset ? state.runs.filter(run => run.dataset_id === dataset.id) : [];
  const continueBusy = Boolean(state.active || (job && !job.finished));
  const activeWords = activeTrainingStrings[language];
  const activeRun = state.active ? state.runs.find(run => run.id === state.active && run.status === 'running') : undefined;
  const shortcuts = state.datasets.flatMap(set => {
    const run = state.active ? activeRun : !dataset ? state.runs.find(entry => entry.dataset_id === set.id) : undefined;
    if (!run || run.dataset_id !== set.id) return [];
    const paused = isFlashPaused(run);
    if (!state.active && !paused && !isInterruptedTraining(run)) return [];
    return [{ set, run, paused }];
  });
  // one step after another: training once there are songs, the result once there was a run
  const steps: { id: Step; label: string; open: boolean }[] = [
    { id: 'songs', label: t('trainingStepSongs'), open: true },
    { id: 'train', label: t('trainingStepTrain'), open: Boolean(dataset?.items.length) },
    { id: 'result', label: t('trainingStepResult'), open: runs.length > 0 },
  ];

  return (
    <SingWithVoice.Provider value={onSingWith}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {dataset ? (
          <>
            <button type="button" onClick={() => setOpenId(null)} className={`${OUTLINE} px-2`} title={t('trainingDatasets')}><ChevronLeft size={15} /></button>
            <p className="min-w-0 truncate text-base font-semibold text-zinc-900 dark:text-white">{dataset.name}</p>
            <div className="flex items-center gap-1">
              {steps.map((entry, index) => (
                <React.Fragment key={entry.id}>
                  {index > 0 && <span className="h-px w-4 bg-zinc-300 dark:bg-white/15" />}
                  <button
                    type="button"
                    disabled={!entry.open}
                    onClick={() => setStep(entry.id)}
                    className={`rounded-full px-3 py-1 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${step === entry.id ? 'bg-pink-500/15 text-pink-600 dark:text-pink-300' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}
                  >
                    {index + 1} · {entry.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={() => setGuideOpen(value => !value)} className={OUTLINE} aria-pressed={guideOpen}><BookOpen size={13} />{t('trainingGuideOpen')}</button>
              <MoreMenu
                items={[
                  { label: t('trainingExport'), icon: <FolderOutput size={14} />, onClick: () => void revealDataset(dataset.id).catch(problem => setError(errorText(problem))) },
                  { label: t('trainingDeleteDataset'), icon: <Trash2 size={14} />, onClick: () => setDeleting({ kind: 'dataset', id: dataset.id }), danger: true, disabled: Boolean(job && !job.finished && job.dataset === dataset.id) },
                ]}
              />
            </div>
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 text-sm text-zinc-600 dark:text-zinc-400">
              {t('trainingIntro')}
              {ownModel && ownModelNames && <span className="mt-1 block text-xs text-zinc-500 dark:text-zinc-400">{tt('trainingOnSetModel').replace('{file}', ownModelNames[language] || ownModelNames.en)}</span>}
            </p>
            <button type="button" onClick={() => setGuideOpen(value => !value)} className={OUTLINE} aria-pressed={guideOpen}><BookOpen size={13} />{t('trainingGuideOpen')}</button>
          </>
        )}
      </div>
      {guideOpen && <TrainingGuide onClose={() => setGuideOpen(false)} />}
      {shortcuts.map(({ set, run, paused }) => (
        <section key={run.id} className={`${CARD} flex flex-wrap items-center justify-between gap-3`}>
          <div className="min-w-0 flex-auto basis-60 [overflow-wrap:anywhere]">
            <p className="text-sm font-semibold text-pink-600 dark:text-pink-300">
              {state.active ? activeWords.active : paused ? flashPauseStrings[language].paused : activeWords.interrupted}
            </p>
            <p id={`training-shortcut-${run.id}`} className="text-sm text-zinc-900 dark:text-white">{set.name} · {run.name}</p>
            {!state.active && run.resume_step !== undefined && <p className={HINT}>
              {(paused ? flashPauseStrings[language].resume : activeWords.resume).replace('{action}', t('trainingContinue'))}
            </p>}
          </div>
          <SecondaryButton type="button" aria-describedby={`training-shortcut-${run.id}`} onClick={() => {
            setOpenId(set.id);
            setStep('result');
            setFocusRunId(run.id);
          }}>{activeWords.open}<ChevronRight size={15} /></SecondaryButton>
        </section>
      ))}

      {!dataset && <DatasetList state={state} busy={Boolean(adding) || loadingRecording} onOpen={id => { setOpenId(id); setStep(state.runs.some(run => run.dataset_id === id && run.status === 'running') ? 'result' : 'songs'); }} onNew={files => void createFrom(files)} onRecording={take => void createFromRecording(take)} onImport={files => void importFolder(files)} importing={importing} />}

      {jobFailures.map(failure => (
        <ErrorNote key={`${failure.step}:${failure.error}`} compact
          text={`${tt(failure.step === 'training' ? 'trainingJob_training' : 'trainingJob_job')}: ${tt('trainingStatus_failed')}`}
          detail={failure.error}
          action={failure.step === 'job' ? {
            label: t('trainingRetrySong'), disabled: busy,
            run: () => void prepare({ lyrics: 'none', style: 'none', retry: true }),
          } : undefined} />
      ))}
      {dataset && step === 'songs' && (
        <SongsStep key={dataset.id}
          state={state}
          dataset={dataset}
          job={job}
          adding={adding}
          onAdd={files => void addAndPrepare(dataset.id, files)}
          onAddLibrary={ids => void addLibrarySongs(dataset.id, ids).then(next => { replace(next); return prepareDataset(dataset.id, { lyrics: 'missing', style: 'missing' }); }).then(refresh).catch(problem => setError(errorText(problem)))}
          onPrepare={request => void prepare(request)}
          onNext={() => setStep('train')}
          onTrainAfter={on => void trainAfter(on)}
          canTrainAfter={canTrainAfter}
          timingConflict={timingConflict}
          onChanged={replace}
          onRefresh={refresh}
          onError={setError}
        />
      )}
      {dataset && step === 'train' && <TrainStep state={{ ...state, recipe_fields: fields, recipe_defaults: defaults }} recipe={recipe} onTrainAfter={trainAfter}
        setRecipe={next => setRecipes(current => ({ ...current, [recipeKey]: next }))}
        extension={extension} setExtension={next => setExtensionDrafts(current => ({ ...current, [extensionKey]: next }))}
        trainerId={chosenTrainerId ?? ''} setTrainerId={id => setTrainerIds(current => ({ ...current, [dataset.id]: id }))}
        baseId={bases[dataset.id] ?? 'stock'} setBaseId={next => setBases(current => ({ ...current, [dataset.id]: next }))}
        dataset={dataset} job={job} onBack={() => setStep('songs')} onStarted={() => { setStep('result'); void refresh(); }}
        onChanged={replace} onRefresh={() => void refresh()} onError={setError} ownModelFile={ownModelNames ? null : ownModel} />}
      {dataset && step === 'result' && (
        <div className="space-y-3">
          {runs.length === 0 && <p className="text-sm text-zinc-500">{t('trainingNoRuns')}</p>}
          {runs.map(run => <RunCard key={run.id} run={run} continueBusy={continueBusy} onChanged={refresh} onError={setError} onDelete={() => setDeleting({ kind: 'run', id: run.id })} />)}
        </div>
      )}

      {loadError}
      {error && <ErrorNote text={error} onClose={() => setError(null)} />}
      {!dataset && recordingError && <ErrorNote text={failureStrings[language].fileRead} detail={recordingError.detail}
        action={{ label: words.retry, run: () => void createFromRecording(recordingError.take) }}
        onClose={() => setRecordingError(null)} />}

      <ConfirmDialog
        isOpen={deleting !== null}
        title={t('trainingDelete')}
        message={deleting?.kind === 'dataset' ? t('trainingDeleteDatasetMessage') : t('trainingDeleteRunMessage')}
        confirmLabel={t('trainingDelete')}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      />
    </div>
    </SingWithVoice.Provider>
  );
};
