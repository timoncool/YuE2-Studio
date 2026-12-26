/**
 * Adapter training: the optional pack, engine-neutral datasets and the runs
 * that turn them into LoRA.
 */

export interface PackFile {
  id: string;
  label: string;
  bytes: number;
  installed: boolean;
}

export interface DatasetItem {
  id: string;
  title: string;
  /** Who sings it; the lyrics are looked up by it. */
  artist: string;
  /** Where the lyrics came from: a lyrics database, "recognised", or empty when written by hand. */
  lyrics_source: string;
  style: string;
  lyrics: string;
  instrumental: boolean;
  flash_meta?: {
    language: string;
    bpm: number | null;
    keyscale: string;
    timesignature: string;
    abc: string;
  };
  file: string;
  seconds: number;
  source: string;
  /** Where the lyrics stand: to be found, found and still to be laid out, or done. */
  lyrics_state: 'wanted' | 'found' | 'done';
  /** Where the style stands: to be heard, heard and still to be written, or done. */
  style_state: 'wanted' | 'heard' | 'done';
}

export interface Dataset {
  id: string;
  name: string;
  trigger: string;
  created_at: string;
  items: DatasetItem[];
}

/** A run's settings, as the engine names them; `recipe_fields` says how to show each. */
export type Recipe = Record<string, number | string | boolean>;

export interface FieldCondition {
  field: string;
  values: string[];
}

/** One setting of the recipe form, described by the engine. */
export interface RecipeField {
  key: string;
  group: string;
  kind: 'number' | 'integer' | 'choice' | 'toggle';
  min?: number;
  max?: number;
  step?: number;
  choices?: string[];
  /** Shown only while every one of these holds. */
  shown_when?: FieldCondition[];
  off_when?: FieldCondition;
}

type CatalogueText = Record<string, string> & { en: string };

export interface TrainerRecipeField extends Pick<RecipeField, 'key' | 'kind' | 'min' | 'max' | 'step' | 'choices'> {
  label: CatalogueText;
  hint?: Partial<CatalogueText>;
  default: Recipe[string];
}

export interface TrainerRecipeSchema {
  schema: 1;
  id: string;
  revision: string;
  fields: TrainerRecipeField[];
}

export interface TrainerRecipeSubmission {
  schema: 1;
  id: string;
  revision: string;
  values: Recipe;
}

export function trainerRecipeSubmission(schema?: TrainerRecipeSchema, draft?: TrainerRecipeSubmission): TrainerRecipeSubmission | undefined {
  if (!schema) return undefined;
  const edited = draft?.id === schema.id && draft.revision === schema.revision ? draft.values : undefined;
  const values = Object.fromEntries(schema.fields.map(field => [field.key, edited?.[field.key] ?? field.default]));
  return { schema: 1, id: schema.id, revision: schema.revision, values };
}

export interface TrainingTrainer {
  id: string;
  label: string;
  version: string;
  bytes: number;
  installed: boolean;
  installed_version?: string | null;
  supports_native_bases?: boolean;
  memory_recipe_fields?: RecipeField[];
  recipe_schema?: TrainerRecipeSchema;
  recipe_presets?: { id: string; label: CatalogueText; values: Recipe }[];
}

export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export type FlashRecordingTarget = 'lm' | 'dit';

export interface FlashRecordingSettings {
  target: FlashRecordingTarget;
  rank?: number;
  alpha?: number;
  lr?: number;
  wd?: number;
  steps?: number;
  save_every?: number;
  pause_at?: number;
  warmup?: number;
  window?: number | null;
  accum?: number;
  chunk?: number;
  depth?: number;
  seed?: number;
  holdout?: number;
  stats_every?: number;
  abc_dropout?: number;
  score_every?: number;
  score_window?: number;
  lokr_dim?: number;
  lokr_factor?: number;
  adapter_type?: 'lora' | 'dora' | 'lokr';
  soft?: boolean;
  caption_filter?: string;
}

export interface TrainingRun {
  id: string;
  flash_settings?: { profile: string; source?: 'recordings' | 'prompts'; settings: FlashRecordingSettings };
  rvc_voice_id?: string;
  /** The finished voice was trained but not installed: why. */
  install_error?: { code: string; error: string } | null;
  trainer?: { id: string; version: string; generation: string | null; optimizer_format: string; weights_revision: string };
  training_base?: { id: string; checkpoint_sha256: string; companion_sha256: string };
  rvc_checkpoint_ready?: boolean;
  rvc_best_checkpoint?: { step: number; mel: number };
  engine?: string;
  output_adapter?: string;
  dataset_id: string;
  dataset_name: string;
  name: string;
  trigger: string;
  recipe: Recipe;
  status: RunStatus;
  code?: string | null;
  stage: string | null;
  stages: string[];
  steps: { step: number; loss: number; ar_kl?: number | null; step_ms?: number | null }[];
  error?: string | null;
  created_at: string;
  finished_at?: string | null;
  installed: number[];
  checkpoints: number[];
  log?: string[];
  /** The step "train further" starts from, when the run can be continued. */
  resume_step?: number;
  low_vram_retry_ready?: boolean;
  /** Why the run cannot be continued: a code the page translates. */
  resume_refused?: 'method' | 'prepared_gone' | 'no_checkpoint' | 'no_state' | 'no_run';
  continuations?: { from: number; to: number; at: string }[];
  /** What the trainer computes on while it runs: "CUDA0", "Vulkan0", "CPU". */
  device?: string | null;
  /** The part of a step the trainer is working on: `index` of `of`, `of` known after the first whole step. */
  step_stage?: { step: number; stage: string; index: number; of: number | null; step_elapsed_ms: number } | null;
  /** The trainer took its F32 path, several times slower: the card has no BF16 for its layers (RTX 20xx). */
  f32_path?: boolean;
}

/** Interrupted runs and scheduled Flash pauses keep the original goal if it is still ahead. */
export function continueTarget(
  run: Pick<TrainingRun, 'status' | 'recipe' | 'code' | 'engine' | 'flash_settings'>, from: number,
): number {
  const planned = Number(run.recipe.steps);
  const paused = run.status === 'cancelled' && run.code === 'flash_paused'
    && run.engine === 'hotstep' && run.flash_settings?.source === 'recordings';
  if ((run.status === 'interrupted' || paused) && Number.isInteger(planned) && planned > from) return planned;
  return from + Math.max(Number(run.recipe.save_every) || 1, 1) * 4;
}

/** Where the bar of a run stands, in steps: whole steps done, and within the step going the parts started of all. */
export function stepsDone(lastStep: number | undefined, part: TrainingRun['step_stage']): number {
  if (part && part.of) return Math.max(lastStep ?? 0, part.step - 1 + part.index / part.of);
  return lastStep ?? 0;
}

export interface TrainingState {
  pack: PackFile[];
  pack_ready: boolean;
  flash_trainer_ready?: boolean;
  flash_limits?: {
    max_seconds: number;
    frames_per_second: number;
    dit_min_frames: number;
    recordings?: Partial<Record<FlashRecordingTarget, { ready: boolean; missing_bytes: number }>>;
  };
  flash_recording_download?: TrainingState['download'];
  trainer_weights_ready?: boolean;
  training_shared_weights_ready?: boolean;
  training_bases?: { id: string; label: string; bytes: number; installed: boolean; note: string; requires_native_bases?: boolean }[];
  training_base_download?: TrainingState['download'];
  training_own_base_folder?: string;
  trainers?: TrainingTrainer[];
  /** The vocal separator the previous recipe's lyric timing needs. */
  separator_ready: boolean;
  recipe_defaults: Recipe;
  recipe_fields: RecipeField[];
  /** Video memory a run of the default recipe needs, in GB. */
  min_vram_gb: number;
  /** Whether this machine's card runs the trainer: an NVIDIA card whose driver runs CUDA 13. */
  card_trains: boolean;
  /** What the card lacks for the trainer: no CUDA card at all, or a driver or card that runs CUDA 12 only. */
  card_needs?: 'nvidia' | 'driver' | 'architecture' | null;
  /** The oldest NVIDIA driver the trainer's CUDA 13 runs on. */
  trainer_driver?: number;
  /** What a song's style field holds for this engine: a short style, or a structured caption. */
  item_style: 'style' | 'caption';
  download: { downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null; manual_archive?: RuntimeArchive } | null;
  /** The optional pack that describes songs by ear. */
  listen?: {
    pack: PackFile[];
    ready: boolean;
    download: { downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null; manual_archive?: RuntimeArchive } | null;
  };
  /** The dataset preparation in progress or the last one. */
  prepare: PrepareStatus | null;
  datasets: Dataset[];
  runs: TrainingRun[];
  active: string | null;
}

import type { RuntimeArchive } from '../components/ManualDownloads';
import { formatSize } from './fileSize';
import { ApiError } from './rvcVoices';
import { SELF_READ } from './studioQueries';

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(body?.error || `Training: HTTP ${response.status}`, typeof body?.code === 'string' ? body.code : null, response.status);
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const fetchTraining = () => call<TrainingState>('/v1/training', { headers: SELF_READ });
export const installTrainingPack = () => call<void>('/v1/training/pack/install', { method: 'POST' });
export const cancelListenPack = () => call<void>('/v1/training/listen/cancel', { method: 'POST' });
export const installListenPack = () => call<void>('/v1/training/listen/install', { method: 'POST' });
export const cancelTrainingPack = () => call<void>('/v1/training/pack/cancel', { method: 'POST' });

export const createDataset = (name: string, trigger: string) => call<Dataset>('/v1/training/datasets', json('POST', { name, trigger }));
export const updateDataset = (id: string, patch: { name?: string; trigger?: string }) => call<Dataset>(`/v1/training/datasets/${id}`, json('PATCH', patch));
export const deleteDataset = (id: string) => call<void>(`/v1/training/datasets/${id}`, { method: 'DELETE' });
export const addLibrarySongs = (id: string, songIds: string[], asRecordings = false) =>
  call<Dataset>(`/v1/training/datasets/${id}/songs`, json('POST', { song_ids: songIds, as_recordings: asRecordings }));

/** Audio files, with any same-named .txt or .lrc taken as their lyrics. */
export function addFiles(id: string, files: File[], folder = ''): Promise<Dataset> {
  const form = new FormData();
  // the folders a song sits in name its artist and album when its tags do not
  for (const file of files) form.append('files', file, folder ? `${folder}/${file.name}` : file.name);
  return call<Dataset>(`/v1/training/datasets/${id}/files`, { method: 'POST', body: form });
}

/** A dataset folder from another studio: its dataset.json and the audio beside it. */
export function importDataset(files: File[]): Promise<Dataset> {
  const form = new FormData();
  for (const file of files) {
    const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (file.name === 'dataset.json' || file.name.toLowerCase().endsWith('.wav')) form.append('files', file, path);
  }
  return call<Dataset>('/v1/training/datasets/import', { method: 'POST', body: form });
}

export const revealDataset = (id: string) => call<void>(`/v1/training/datasets/${id}/reveal`, { method: 'POST' });

export const updateItem = (id: string, item: string, patch: Partial<Pick<DatasetItem, 'title' | 'artist' | 'style' | 'lyrics' | 'instrumental' | 'flash_meta'>>) =>
  call<Dataset>(`/v1/training/datasets/${id}/items/${item}`, json('PATCH', patch));
export const deleteItem = (id: string, item: string) => call<Dataset>(`/v1/training/datasets/${id}/items/${item}`, { method: 'DELETE' });

const recipePayload = (recipe: Recipe, extension?: TrainerRecipeSubmission) => extension ? { ...recipe, extension } : recipe;

export const startRun = (datasetId: string, name: string, recipe: Recipe, trainerId?: string, baseId?: string, extension?: TrainerRecipeSubmission) =>
  call<TrainingRun>('/v1/training/runs', json('POST', {
    dataset_id: datasetId, name, recipe: recipePayload(recipe, extension), trainer_id: trainerId, base_id: baseId,
  }));
export const installTrainingBase = (baseId: string, trainerId?: string) =>
  call<{ started: boolean }>(`/v1/training/bases/${encodeURIComponent(baseId)}/install${trainerId ? '?trainer_id=' + encodeURIComponent(trainerId) : ''}`, { method: 'POST' });
export const cancelTrainingBase = () =>
  call<{ cancelled: boolean }>('/v1/training/bases/cancel', { method: 'POST' });
export interface RvcBurnStatus {
  ready: boolean; cuda: boolean; missing: string[]; folder: string;
  installable: boolean; missing_bytes: number; install_reason: string | null;
  download: { downloaded_bytes: number; total_bytes: number; done: boolean; error?: string | null } | null;
}
export interface RvcBurnSettings { epochs: number; batch_size: number; learning_rate: number }
export const getRvcBurnTraining = () => call<RvcBurnStatus>('/v1/training/rvc-burn', { headers: SELF_READ });
export const installRvcBurnRuntime = () => call<{ started: boolean }>('/v1/training/rvc-burn/setup', { method: 'POST' });
export const cancelRvcBurnRuntime = () => call<RvcBurnStatus>('/v1/training/rvc-burn/setup', { method: 'DELETE' });
export const startRvcBurnTraining = (datasetId: string, name: string, settings: RvcBurnSettings) =>
  call<TrainingRun>('/v1/training/rvc-burn', json('POST', { dataset_id: datasetId, name, settings }));
export const installRvcBurnVoice = (runId: string) =>
  call<{ id: string }>(`/v1/training/rvc-burn/${encodeURIComponent(runId)}/install`, { method: 'POST' });
export const deleteInterruptedRvcRun = (runId: string) =>
  call<void>(`/v1/training/runs/${encodeURIComponent(runId)}?interrupted_rvc=true`, { method: 'DELETE' });
export const installFlashTraining = () => call<{ started: boolean }>('/v1/training/hotstep-flash/install', { method: 'POST' });
export const startFlashTraining = (dataset: Dataset, profile: string, settings: Record<string, number | string>, confirmed: boolean) =>
  call<TrainingRun>('/v1/training/hotstep-flash', json('POST', {
    dataset_id: dataset.id, name: dataset.name, flash: { profile, settings }, generate_from_prompts: confirmed,
  }));

export const installFlashRecordings = (target: FlashRecordingTarget) =>
  call<{ started: boolean }>(`/v1/training/hotstep-flash/install?recordings=${target}`, { method: 'POST' });
export const cancelFlashRecordings = () =>
  call<{ cancelled: boolean }>('/v1/training/pack/cancel?recordings=true', { method: 'POST' });
export const startFlashRecordings = (dataset: Pick<Dataset, 'id' | 'name'>, profile: string, settings: FlashRecordingSettings) =>
  call<TrainingRun>('/v1/training/hotstep-flash', json('POST', {
    dataset_id: dataset.id, name: dataset.name, flash: { profile, source: 'recordings', settings }, generate_from_prompts: false,
  }));

export interface Sa3TrainingStatus {
  cuda: boolean;
  installable: boolean;
  ready: boolean;
  installing: boolean;
  missing_bytes: number;
  download?: { downloaded_bytes: number; total_bytes: number; error?: string; done: boolean };
}

export type Sa3TrainingSettings = { steps: number; rank: number; alpha: number; learning_rate: number; duration_seconds: number; seed: number };
export type HotStepTrainingTarget = 'sa3' | 'heartmula';
export const fetchSa3Training = (target: HotStepTrainingTarget) => call<Sa3TrainingStatus>(`/v1/training/hotstep-${target}`, { headers: SELF_READ });
export const installSa3Training = (target: HotStepTrainingTarget) => call<unknown>(`/v1/training/hotstep-${target}/install`, { method: 'POST' });
export const startSa3Training = (target: HotStepTrainingTarget, datasetId: string, name: string, settings: Sa3TrainingSettings) =>
  call<TrainingRun>(`/v1/training/hotstep-${target}`, json('POST', { dataset_id: datasetId, name, settings }));
export const cancelRun = (id: string) => call<void>(`/v1/training/runs/${id}/cancel`, { method: 'POST' });
export const continueRun = (id: string, steps: number) => call<TrainingRun>(`/v1/training/runs/${id}/continue`, json('POST', { steps }));
export const retryLowVram = (id: string) =>
  call<TrainingRun>(`/v1/training/runs/${encodeURIComponent(id)}/continue`, json('POST', { retry_low_vram: true }));
export const deleteRun = (id: string) => call<void>(`/v1/training/runs/${id}`, { method: 'DELETE' });
export const listenCheckpoints = (id: string) =>
  call<{ playlist_id: string }>(`/v1/training/runs/${encodeURIComponent(id)}/checkpoints/listen`, { method: 'POST' });
export const installCheckpoint = (id: string, step: number, name?: string) =>
  call<{ id: string }>(`/v1/training/runs/${id}/checkpoints/${step}/install`, json('POST', { name }));

export const downloadSize = formatSize;
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Has the writing assistant write a song's structured caption, for engines that train on one. */
export const describeItem = (id: string, item: string) => call<Dataset>(`/v1/training/datasets/${id}/items/${item}/describe`, { method: 'POST' });

/** Which songs a preparation step is done for: none, only where the field is empty, or all over again. */
export type Fill = 'none' | 'missing' | 'all';

export interface PrepareRequest {
  items?: string[];
  lyrics: Fill;
  skip_asr?: boolean;
  style: Fill;
  language?: string;
  /** Start this run once every song is ready. */
  train?: { name: string; recipe: Recipe };
}

/** The dataset preparation on the server: one job, each model loaded once for all its songs. */
export interface PrepareStage {
  name: 'lookup' | 'vocals' | 'lyrics' | 'listen' | 'writing' | 'styles' | 'training';
  done: number;
  total: number;
  /** The song the stage works on now. */
  current: string | null;
}

export interface PrepareStatus {
  dataset: string;
  /** The stages at work, the latest last. */
  stages: PrepareStage[];
  pending: string[];
  failures: { item: string; step: string; error: string }[];
  notices: string[];
  finished: boolean;
  cancelled: boolean;
  run: string | null;
  device: string | null;
  train_after: boolean;
}

export const prepareDataset = (id: string, request: PrepareRequest) => call<PrepareStatus>(`/v1/training/datasets/${id}/prepare`, json('POST', request));
export const takeAsIs = (id: string, items?: string[]) => call<Dataset>(`/v1/training/datasets/${id}/take-as-is`, json('POST', { items }));
export const cancelPrepare = () => call<void>('/v1/training/prepare/cancel', { method: 'POST' });
/** Starts this run once the preparation at work is done, or no run with null. */
export const setTrainAfter = (train: { name: string; recipe: Recipe; base_id?: string; trainer_id?: string } | null, extension?: TrainerRecipeSubmission) =>
  call<void>('/v1/training/prepare/train-after', json('POST', { train: train ? { ...train, recipe: recipePayload(train.recipe, extension) } : null }));

/** A file picked or dropped, with the folder it came from inside what was chosen. */
export interface PickedFile {
  file: File;
  folder: string;
}

const AUDIO = /\.(wav|mp3|flac|ogg|m4a|aiff|aif)$/i;
const SIDECAR = /\.(txt|lrc|cue)$/i;

/** Only what a dataset can use: audio, lyrics beside it, and cue sheets that cut albums. */
export const usable = (files: PickedFile[]) => files.filter(entry => AUDIO.test(entry.file.name) || SIDECAR.test(entry.file.name));
export const audioCount = (files: PickedFile[]) => files.filter(entry => AUDIO.test(entry.file.name)).length;

/** Files from an input, the folder taken from the path a folder picker gives them. */
export function pickedFromInput(list: FileList | null): PickedFile[] {
  return Array.from(list ?? []).map(file => {
    const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    return { file, folder: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' };
  });
}

/** Everything dropped, folders walked all the way down. */
export async function pickedFromDrop(items: DataTransferItemList): Promise<PickedFile[]> {
  const entries = Array.from(items)
    .map(item => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  const picked: PickedFile[] = [];
  const walk = async (entry: FileSystemEntry, folder: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      picked.push({ file, folder });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const inside = folder ? `${folder}/${entry.name}` : entry.name;
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, inside);
    }
  };
  for (const entry of entries) await walk(entry, '');
  return picked;
}

/** Adds picked files to a dataset folder by folder, so an album and its cue
 * sheet travel together and progress can be told. */
export async function addPicked(id: string, files: PickedFile[], onProgress: (done: number, total: number) => void): Promise<Dataset | null> {
  const folders = new Map<string, File[]>();
  for (const entry of usable(files)) folders.set(entry.folder, [...(folders.get(entry.folder) ?? []), entry.file]);
  const total = audioCount(files);
  let done = 0;
  let dataset: Dataset | null = null;
  onProgress(0, total);
  for (const [folder, group] of folders) {
    if (!group.some(file => AUDIO.test(file.name))) continue;
    dataset = await addFiles(id, group, folder);
    done += group.filter(file => AUDIO.test(file.name)).length;
    onProgress(done, total);
  }
  return dataset;
}

/** A dataset name from what was picked: the top folder, when there is one. */
export const nameFromPicked = (files: PickedFile[]) => files.find(entry => entry.folder)?.folder.split('/')[0] ?? '';
