import samplingPresets from '../data/yue-sampling.json';
import { yueTagChoice } from '../i18n/yueTagChoice';
import { useQuery } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { formatSize } from '../services/fileSize';
import { yueSamplingStrings } from '../i18n/yueSampling';

import { chooseLastRvcVoice, readRvcBackend, useLastRvcVoice } from '../services/rvcQuick';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { voicesPageStrings } from '../i18n/voicesPage';
import { rvcQuickStrings } from '../i18n/rvcQuick';
import React, { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { libraryChanged, queryClient, SELF_READ, useActivity, useAssistantStatus, useLibrarySongs, useOpenRouterSettings, useSetupStatus, setupStatusChanged, type ActivityEntry, type CatalogueModel } from '../services/studioQueries';
import { hasSungLines, karaokeReason, recogniseLyricsFrom } from '../services/karaoke';
import { ConfirmDialog } from './ConfirmDialog';
import { enginePauseStrings } from '../i18n/enginePause';
import { toolResultStrings } from '../i18n/toolResult';
import { AUTO_DURATION, durationAfterLoad, isAutoDuration, keptDurationText, scoreSeconds } from '../services/createDuration';
import { minTokensCutsTheSongOff } from '../services/samplingLimits';
import { foldedAfter, keepFolded, keptFolded } from '../services/createFold';
import {
  AlertTriangle, AudioLines, ChevronDown, CircleAlert, Dices, Ear, Ellipsis, FileAudio, FileMusic, FolderOpen, Loader2,
  Grid2x2, Guitar, ListChecks, Music2, Pause, Play, Repeat, RotateCcw, Save, Sparkles, Square, Tags, Upload, Wand2, Settings2, X, Check, Download, Mic, ListMusic, Plus, ArrowUpRight, Maximize2,
} from 'lucide-react';
import { AudioWaveform } from './AudioWaveform';
import type { MusicEngine, Playlist, Song, YueCot, YueHarmony, YueOutputFormat, YueRequest, YueSampling } from '../types';
import { useI18n } from '../context/I18nContext';
import { enginePageStrings } from '../i18n/enginePage';
import { WindowAudioCapture } from './WindowAudioCapture';
import { saveFile } from '../services/saveFile';
import { useBridgeCommand } from '../services/mcpBridge';
import { EXAMPLES, randomExample } from '../services/examples';
import { ScoreView } from './ScoreView';
import { MidiEditor } from './midi/MidiEditor';
import { MidiImportDialog } from './MidiImportDialog';
import { midiImportOptions } from '../i18n/midiImportOptions';
import { isMidiFile, MIDI_EXTENSIONS } from '../services/midiFiles';
import { trackMidiBase64 } from '../services/midiEditor';
import { draftStore, newDraftToken, ScoreDraftSession, type EditorBase, type ScoreDraft, type SessionView } from '../services/scoreEditorDraft';
import { composePlans, composeScore, transcribe, transferInstrumental, type InstrumentalDraft, type ScorePlan } from '../services/transcription';
import { bedLine, checkScore, chordBed, failed, fixScore, matchSections, type BedSection, type ScoreProblem, type SectionProposal } from '../services/scoreApi';
import { BackingTempo } from './BackingTempo';
import { BackingHarmony } from './BackingHarmony';
import { hasOnlySectionTags, sectionTagsOnly } from '../services/instrumental';
import { lyricSyllables, syllableChangesOf, type SyllableChange } from '../services/syllables';
import { completeCustomComponentIds, componentPrecision, profileLabel as setLabel, selectedComponentBytes, setupLabel, type ModelComponent, type SetupChoice } from '../services/modelCatalog';
import { REQUEST_FILE_ACCEPT, parseRequestFile, requestFileTitle, serializeRequest, type RequestFileFormat } from '../services/requestFile';
import { AdapterPicker } from './AdapterPicker';
import { CreatePlaylistModal } from './PlaylistModals';
import { fetchAdapters, installCatalogAdapters, startingScales, usesFromSettings, type AdapterUse } from '../services/adapters';
import { engineParityLabels } from '../i18n/engineParity';
import { SongTextParts } from './SongTextParts';
import { nextVerseTag, styleLint, writerInstruction } from '../services/songWriting';
import { isPitchOnlyRevision } from '../services/scorePitchRevision';
import { styleAdvice } from '../i18n/styleAdvice';
import { songWritingStrings } from '../i18n/songWriting';
import { MagentaFields, magentaModel, magentaTitle, restoreMagentaOptions } from './MagentaFields';
import { formCardStrings } from '../i18n/formCards';
import { SoundSource, type SoundPick } from './kit/SoundSource';
import { PreviewVolume, usePreviewVolume } from './kit/PreviewVolume';
import { createButtonStrings } from '../i18n/createButton';
import { createFailureStrings } from '../i18n/createFailures';
import { failureStrings } from '../i18n/failures';
import { createTextStrings } from '../i18n/ruFixCreateText';
import { Notice } from './kit/Notice';
import { MiDashengFields, miDashengModel, miDashengPromptReady, restoreMiDashengPrompt } from './MiDashengFields';
import { NativeMusicRuntimeInstall } from './NativeMusicRuntimeInstall';
import { NativeModelSetPicker } from './NativeModelSetPicker';
import { AceDitPicker, useAceDitDownload } from './AceDitSwitcher';
import { YueModelSetPicker } from './YueModelSetPicker';
import { MiniMaxComponents, completeComponents } from './MiniMaxComponents';
import { scriptLanguage } from '../services/lyricsLanguage';
import { joinCaption, splitCaption, usePromptCheck } from '../services/minimaxCaption';
import { minimaxCaptionStrings } from '../i18n/minimaxCaption';
import { HeartMuLaControls, AudioCppModelInstall, emptyHeartMuLaDraft, heartMuLaDraft, heartMuLaOptions } from './HeartMuLaControls';
import { HotStepSa3Controls, hotStepSa3Profile, hotStepHeartmulaProfile, type HotStepSa3Draft } from './HotStepSa3Controls';
import { StableAudioControls, emptyStableAudioDraft, stableAudioDraft, stableAudioOptions, stableAudioPromptRequired } from './StableAudioControls';
import { MuLaCoverFields, mulaCoverTitle } from './MuLaCoverFields';
import { HotStepCoverFields, type HotStepCoverDraft } from './HotStepCoverFields';
import { SoulXSingerFields, soulxRequired, type SoulXInputs } from './SoulXSingerFields';
import { Vevo2ModelDirectory, Vevo2SingingFields, vevo2SingingStrings, type Vevo2References } from './Vevo2SingingFields';
import { CreateSpeedReference, type CreateSpeedProfile } from './CreateSpeedReference';
import { AceTaskControls, aceTaskOptions, newAceTask, restoreAceTask } from './AceTaskControls';
import { apiUrl } from '../services/apiBase';
import { AceSongIdea, AceStudioFields, type AceStudioDraft, aceGenderLine, aceStudioFields, ditKind, keepAceStudio, keptAceStudio, restoreAceStudio } from './AceStudioFields';
import { classifyCliFailure } from '../services/cliFailure';
import { loadNativeOpenRouterCatalog, modelsForCapability, openRouterMusicFields, openRouterMusicParameters, refreshNativeOpenRouterCatalog, type NativeOpenRouterModel, type OpenRouterMusicOptions, type OpenRouterMusicParameter } from '../services/nativeOpenRouter';
import { miDashengDurationStrings, musicSourceStrings, nativeMusicSourceStrings } from '../i18n/musicSource';
import { pairKey, useMusicPair, type PairSource } from '../services/musicPair';
import { musicPairStrings } from '../i18n/musicPair';
import { engineErrorText } from '../i18n/engineErrors';
import { ErrorNote } from './kit/ErrorNote';
import { PickerOption, PickerPill } from './kit/PickerPill';
import { CollectionOption, NewCollectionOption } from './kit/CollectionOption';
import { nativeModelSetStrings } from '../i18n/nativeModelSet';
import { CatalogSegments } from './kit/Catalog';
import { Hint, Tip } from './kit/Hint';
import { Switch } from './kit/Switch';
import { UnitField } from './kit/UnitField';
import { FIELD_CONTROL, FIELD_HINT_TEXT, FIELD_LABEL, FieldError, FieldLabel } from './kit/FieldLabel';
import { generationHint, randomSeedPlaceholder } from '../i18n/generationHints';
import { generationCount, generationSeedText, pinnedGenerationSeed, reuseGenerationSettings, savedSongDuration, validGenerationSeedInput, type ReuseSeedMode } from '../services/generationInputs';
import { ArtistReferencePanel, canContinueSong } from './ArtistReferencePanel';
import { LineTakePanel } from './LineTakePanel';
import { recordingRange } from '../i18n/referenceRange';
import type { YueArtistReference } from '../types';
import { reuseSeedStrings } from '../i18n/songMenu';
import { studioAdditions } from '../i18n/studioAdditions';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Select } from './kit/Select';
import { Segments } from './kit/Segments';
import { SliderField } from './kit/SliderField';
import { Stepper } from './kit/Stepper';
import { Disclosure } from './kit/Disclosure';
import Combobox from './kit/Combobox';
import { WorkProgress } from './WorkProgress';
import { audioCppMiniMax, audioCppYueProfile, isMusicEngine, isProfileMusicEngine, miniMaxOutputFormat, profileMusicEngines, nativeGenerationSettings, savedMusicProfile, useNativeMusicProfiles } from '../services/nativeMusicProfiles';
import { groupRecipes, recipeKey, recipeCatalogue, managedRecipe, preferredRoute, preferredVariant, recipeParameters, reuseRecipeInputs, invalidFields, fieldLabel, type RecipeRoute } from '../services/musicRecipes';
import { MusicRecipeControls, RecipeAttribution, RecipePicker, RecipePromptExamples, RecipeScorePicker } from './MusicRecipeControls';
import { durationLabels, FlashDuration, flashDurationDraft, supportsFlashDuration } from './FlashDuration';
import { AudioYueCodes, audioYueCodesError } from './AudioYueCodes';
import { FlashCompose } from './FlashCompose';
import { ContinuationExit, FlashExtras, useFlashContinuation, useFlashExtra } from './FlashExtras';
import { flashExtras } from '../i18n/flashExtras';
import { hissReduction, recipeText, savedScoreStatus, useSavedScore } from '../i18n/musicRecipes';
import { textEditorStrings } from '../i18n/textEditor';
import { ExpandedTextEditor, type ExpandedTextField } from './ExpandedTextEditor';
import { modelInstallPath } from './ModelRows';
import { generationPauseStrings } from '../i18n/generationPause';
import { afterGenerationPause, formatGenerationCountdown, generationPauseMs, type GenerationPauseMode } from '../services/generationPause';

/**
 * The YuE2 request form.
 *
 * Grouped the way the engine works, stage by stage: the prompt (style and
 * lyrics), the score the autoregressive half plans before it writes codes, the
 * semantic stage, and the acoustic side (flow matching and output). A field
 * left empty is the engine's own default, shown as the placeholder, so the
 * request stays sparse exactly like the engine's reference client sends it.
 */

/** Something another page sends to the form: a library track to cover (its
 * recording transcribed, or its MIDI read), or a score to sing. It lives in
 * the app's state, not in a window event, so it still arrives when the form
 * was hidden at the moment it was sent. */
export type CreateRequest =
  | { id: number; kind: 'cross-model-cover'; song: Song }
  | { id: number; kind: 'transcribe'; song: Song; melodyOnly: boolean; instrumental?: boolean }
  | { id: number; kind: 'midi'; song: Song }
  | { id: number; kind: 'resing'; song: Song }
  | { id: number; kind: 'lyrics'; text: string }
  | { id: number; kind: 'score'; abc: string; cot?: YueCot; lyrics?: string; title?: string; edit?: boolean };

interface CreatePanelProps {
  onGenerate: (request: YueRequest) => void;
  onGenerateFlashStream?: (request: YueRequest) => void;
  onCancelJob?: (jobId: string) => Promise<void>;
  onCancelAll?: () => void;
  musicEngine?: MusicEngine;
  onMusicEngineChange?: (engine: MusicEngine) => void;
  onPairBadge?: (badge: import('../services/musicPair').PairBadge | undefined) => void;
  onOpenEngines?: (engine: MusicEngine | 'updates') => void;
  isGenerating: boolean;
  generationPaused?: boolean;
  activeJobCount?: number;
  queueBusy?: boolean;
  queuedScoreComposition: React.RefObject<(() => void) | null>;
  initialData?: { song: Song; timestamp: number; seedMode?: ReuseSeedMode } | null;
  request?: CreateRequest | null;
  onScoreEditorOpened?: (id: number) => void;
  playlists: Playlist[];
  onCreatePlaylist: (name: string, description: string) => Promise<Playlist | null>;
  /** The playlist new songs go into, which the list beside the form shows; empty for none. */
  playlistId: string;
  onChoosePlaylist: (id: string) => void;
}

type EngineDefaults = Partial<Record<string, unknown>> & {
  abc_sampling?: YueSampling;
  semantic_sampling?: YueSampling;
};

type ProfileFiles = { backbone: string; vae: string; vae_decoder?: string | null; transcriber?: string | null };

export type SetupStatus = SetupChoice & {
  audio_tokenizer?: { ready: boolean; missing_bytes: number } | null;
  preset_defaults?: EngineDefaults;
  companion_supported?: boolean;
  music_pair_instance_id?: string;
  ready?: boolean;
  profile_files?: ProfileFiles | null;
  engine_ready?: boolean;
  engine_paused?: boolean;
  selection_matches_engine?: boolean | null;
  engine_error?: string | null;
  engine_error_code?: string | null;
  effective_max_batch?: number;
  hardware?: { gpuName?: string; totalVramGb?: number; recommended?: string };
  active?: ModelDownload | null;
  installed_components?: string[];
  recommended_profile_id?: string;
};

type ModelDownload = {
  component_ids?: string[];
  id: string;
  status: 'downloading' | 'completed' | 'cancelled' | 'failed';
  downloaded_bytes: number;
  total_bytes: number;
  error: string | null;
};
type ModelCatalogue = { components: ModelComponent[]; profiles: { id: string; label: string; labels?: Record<string, string>; components: string[] }[] };
type ModelCatalogueProblem = { kind: 'invalid' } | { kind: 'request'; detail: string };
type ModelCatalogueRead = { sequence: number | undefined } & (
  { data: ModelCatalogue } | { problem: ModelCatalogueProblem }
);

type EngineCatalog = {
  defaults?: EngineDefaults;
  transcriber?: string | null;
  max_batch?: number;
  version?: string;
};

type SamplingText = Record<keyof YueSampling, string>;
type SamplingStage = keyof typeof samplingPresets;
const presetFields = ['temperature', 'top_p', 'top_k', 'repetition_penalty'] as const;

const presetName = (stage: SamplingStage, value: SamplingText) =>
  Object.entries(samplingPresets[stage]).find(([, knobs]) => presetFields.every(key => numberOrUndefined(value[key]) === knobs[key]))?.[0]
    ?? (presetFields.every(key => value[key].trim() === '') ? '' : 'custom');

function applyPreset(stage: SamplingStage, value: SamplingText, name: string): SamplingText {
  const knobs = Object.entries(samplingPresets[stage]).find(([id]) => id === name)?.[1];
  const next = { ...value };
  for (const key of presetFields) next[key] = knobs ? String(knobs[key]) : '';
  return next;
}

function SamplingSelector({ stage, value, onChange, strings }: {
  stage: SamplingStage; value: SamplingText; onChange: (value: SamplingText) => void; strings: typeof yueSamplingStrings.en;
}) {
  const choices = Object.entries(samplingPresets[stage]);
  const current = presetName(stage, value);
  const label = stage === 'abc_sampling' ? strings.plan : strings.reading;
  return <Field label={label}><Select<string> label={label} inputClassName={CONTROL} value={current} onChange={name => {
    onChange(applyPreset(stage, value, name));
  }} options={[
    { value: '', label: strings.checkpoint },
    ...(current === 'custom' ? [{ value: 'custom', label: strings.custom }] : []),
    ...choices.map(([name]) => ({ value: name, label: strings[name as keyof typeof strings] })),
  ]} /></Field>;
}

/** The select entry that opens the new-playlist dialog instead of choosing. */
const NEW_PLAYLIST = '__new__';
/** A letter, a digit, a combining mark (a stress mark) or an apostrophe: part of a word a quick tag must not split. */
const WORD_CHARACTER = /^[\p{L}\p{M}\p{N}'’]$/u;

/** The style as it is sent: a trigger's comma with nothing after it goes. */
const finishedStyle = (text: string) => text.trim().replace(/,$/, '').trimEnd();

function validFlashScore(score: string, encoder: TextEncoder) {
  if (encoder.encode(score).byteLength > 32768 || /\0|<\||<\/?abc>/.test(score)) return false;
  let hasKey = false;
  for (const raw of score.split('\n')) {
    const line = raw.split('%', 1)[0].trim();
    if (!hasKey) {
      hasKey = line.startsWith('K:') && Boolean(line.slice(2).trim());
      continue;
    }
    if (/^[A-Za-z]:/.test(line)) continue;
    // The Flash server counts a complete bar on one line, outside annotations and inline fields.
    let annotationEnd = '';
    let hasNoteOrRest = false;
    for (let i = 0; i < line.length; i++) {
      const symbol = line[i];
      if (annotationEnd) {
        if (symbol === '\\') i++;
        else if (symbol === annotationEnd) annotationEnd = '';
      } else if (symbol === '"' || symbol === '!' || symbol === '+') {
        annotationEnd = symbol;
      } else if (symbol === '[' && line[i + 2] === ':' && /[A-Za-z]/.test(line[i + 1])) {
        annotationEnd = ']';
      } else if (/[A-Ga-gzZxX]/.test(symbol)) {
        hasNoteOrRest = true;
      } else if (symbol === '|' && hasNoteOrRest) return true;
    }
  }
  return false;
}
const SEMANTIC_CODES_PER_SECOND = 25;
const AUDIO_CPP_YUE_DEFAULT_SECONDS = 30;
const MAX_DURATION_SECONDS = 600;
/** 9000 semantic frames at 25 per second when the engine catalog is unavailable. */
const DEFAULT_AUTO_DURATION_SECONDS = 360;
/** Where the slider starts when Auto is switched off and no seconds were chosen before: 2:10. */
const DEFAULT_DURATION_SECONDS = 130;
const MIN_DURATION_SECONDS = 10;
/** The max-duration the user keeps for every new song (studio.createDuration):
 *  Auto (no ceiling sent, the song ends where the model ends it) unless seconds were chosen. */
function keptCreateDuration(): string {
  try {
    return keptDurationText(window.localStorage.getItem('studio.createDuration'), MIN_DURATION_SECONDS, MAX_DURATION_SECONDS);
  } catch { /* fall through to the default */ }
  return AUTO_DURATION;
}
/** The seconds last chosen by hand, for when Auto is switched off again. */
function keptManualDuration(): string {
  try {
    const kept = Number(window.localStorage.getItem('studio.createDurationManual'));
    if (kept >= MIN_DURATION_SECONDS && kept <= MAX_DURATION_SECONDS) return String(kept);
  } catch { /* fall through to the default */ }
  return String(DEFAULT_DURATION_SECONDS);
}

/** The file format last chosen by hand, kept between sessions like the duration. */
type ScoreCover = { title: string } | { songId: string };
type ScoreOrigin = { words?: string };
type ScoreVariant = ScorePlan & { edited?: boolean; opening?: boolean; cover?: ScoreCover | null; origin?: ScoreOrigin | null };
type MelodySource = 'mic' | 'track' | 'midi' | 'abc' | 'bed';
const MELODY_SOURCES = [
  { value: 'mic', label: 'scoreSourceMic', hint: 'scoreSourceMicHint', icon: Mic },
  { value: 'track', label: 'scoreSourceTrack', hint: 'scoreSourceTrackHint', icon: FileAudio },
  { value: 'midi', label: 'scoreSourceMidi', hint: 'scoreSourceMidiHint', icon: FileMusic },
  { value: 'abc', label: 'scoreSourceAbc', icon: FolderOpen },
  { value: 'bed', label: 'scoreSourceBed', hint: 'scoreSourceBedHint', icon: Grid2x2 },
] as const;
const SCORE_AUDIO_MINUTES = 10;

function ScoreSourceMenu({ existing, t, close, onPick, onClear }: {
  existing: boolean; t: (key: string) => string; close: () => void;
  onPick: (source: MelodySource) => void; onClear: () => void;
}) {
  const [showSources, setShowSources] = useState(!existing);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (existing && showSources) content.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [existing, showSources]);
  return <div ref={content} data-score-card-menu>
    {showSources ? MELODY_SOURCES.map(item => (
      <PickerOption key={item.value} value={item.value} action selected={false}
        name={<span className="inline-flex items-center gap-2"><item.icon size={14} aria-hidden />{t(item.label)}</span>}
        hint={'hint' in item ? t(item.hint) : undefined}
        onPick={() => { close(); onPick(item.value); }} />
    )) : <>
      <PickerOption action selected={false} name={t('scoreOwnMelody')} onPick={() => setShowSources(true)} />
      <PickerOption action selected={false} name={t('clearScore')} onPick={() => { close(); onClear(); }} />
    </>}
  </div>;
}

type YueCodeDraft = { engine: MusicEngine; value: string; mode: 'prefix' | 'complete' };

type ScoreUndo = {
  abc: string;
  opening: boolean;
  cover: ScoreCover | null;
  codes?: YueCodeDraft;
  clearedCodes: YueCodeDraft;
  compositionTitle: string;
  plans: ScoreVariant[];
  selectedPlan: number;
  origin: ScoreOrigin | null;
  /** The complete MIDI that went with the replaced ABC, and the draft it belonged to. */
  attachment: { draftId: string; midi: ArrayBuffer | null };
  fix?: { abc: string; removed?: number; added?: string[] };
};

/** The words of the form (name, style, lyrics), kept across restarts until Reset clears them. */
const DRAFT_KEY = 'studio.createDraft';
type ScoreVersion = { abc: string; abcUpdatedAt: number };
type TimedScoreDraft = ScoreDraft & { abcUpdatedAt?: number };

function keptDraft(): Record<string, unknown> {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? '{}');
    return kept && typeof kept === 'object' ? (kept as Record<string, unknown>) : {};
  } catch { return {}; }
}

/** The generation settings (steps, solver, sampling, harmony, the output's bitrate and fades...), kept across restarts
 *  like the words until Reset puts the defaults back. */
const SETTINGS_KEY = 'studio.createSettings';
function keptSettings(): Record<string, unknown> {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return kept && typeof kept === 'object' ? (kept as Record<string, unknown>) : {};
  } catch { return {}; }
}
const keptText = (kept: Record<string, unknown>, key: string, fallback = '') => (typeof kept[key] === 'string' ? (kept[key] as string) : fallback);
const keptFlag = (kept: Record<string, unknown>, key: string, fallback: boolean) => (typeof kept[key] === 'boolean' ? (kept[key] as boolean) : fallback);
const keptFields = <T extends Record<string, unknown>>(kept: unknown, empty: T): T => {
  if (!kept || typeof kept !== 'object') return empty;
  const out = { ...empty } as Record<string, unknown>;
  for (const key of Object.keys(empty)) {
    const value = (kept as Record<string, unknown>)[key];
    if (typeof value === typeof out[key]) out[key] = value;
  }
  return out as T;
};

const keptFormat = (): YueOutputFormat => {
  try {
    const kept = window.localStorage.getItem('studio.createFormat');
    return kept === 'mp3' || kept === 'wav32' ? kept : 'flac';
  } catch { return 'flac'; }
};
const SAMPLING_KEYS: (keyof YueSampling)[] = ['temperature', 'top_p', 'top_k', 'repetition_penalty', 'penalty_window', 'min_tokens', 'max_tokens'];
/** A quoted chord symbol in ABC: "Am", "F/C", "G7". */
const CHORD_SYMBOL = /"[^"\n]+"/;
const CHORD_SYMBOLS = /"[^"\n]+"/g;
const BED_KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm'];
const BED_METERS = ['4/4', '3/4', '6/8', '2/4'];
/** The catalogue LoRA an instrumental takes along. */
const INSTRUMENTAL_LORA = 'yue2-instrumental';
const SECTION_TAGS = ['[Intro]', '[Verse]', '[Pre-Chorus]', '[Chorus]', '[Bridge]', '[Instrumental Break]', '[Outro]'];

// Section tags are model input, not translated labels. Keep unnumbered songs
// unnumbered and never rewrite sections the songwriter already entered.
const STRESS_ALT_CODE = '0769';

const CONTROL = FIELD_CONTROL;
const LABEL = FIELD_LABEL;
const ICON =
  'rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-200 hover:text-black dark:hover:bg-white/10 dark:hover:text-white disabled:opacity-40';
const CHIP =
  'rounded-md border border-zinc-200 px-2 py-0.5 font-mono text-[10px] text-zinc-500 transition-colors hover:border-pink-400 hover:text-pink-600 dark:border-white/10 dark:text-zinc-400';

const emptySampling = (): SamplingText => ({ temperature: '', top_p: '', top_k: '', repetition_penalty: '', penalty_window: '', min_tokens: '', max_tokens: '' });

const numberOrUndefined = (value: string): number | undefined => {
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const asText = (value: unknown) => (typeof value === 'number' || typeof value === 'string' ? String(value) : '');

const samplingFrom = (text: SamplingText): YueSampling | undefined => {
  const preset: YueSampling = {};
  for (const key of SAMPLING_KEYS) {
    const value = numberOrUndefined(text[key]);
    if (value !== undefined) preset[key] = value;
  }
  return Object.keys(preset).length ? preset : undefined;
};

const samplingText = (value: unknown): SamplingText => {
  const text = emptySampling();
  if (value && typeof value === 'object') {
    for (const key of SAMPLING_KEYS) text[key] = asText((value as Record<string, unknown>)[key]);
  }
  return text;
};

function invalidSamplingKeys(text: SamplingText, frameLimit?: number) {
  const maxTokens = numberOrUndefined(text.max_tokens);
  return SAMPLING_KEYS.filter(key => {
    if (!text[key].trim()) return false;
    const value = numberOrUndefined(text[key]);
    if (value === undefined) return true;
    if (key === 'temperature') return value < 0 || value > 5;
    if (key === 'top_p') return value <= 0 || value > 1;
    if (key === 'repetition_penalty') return value <= 0;
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) return true;
    if (key === 'top_k' || key === 'penalty_window') return value < 1;
    if (frameLimit !== undefined && value > frameLimit) return true;
    return key === 'min_tokens' && maxTokens !== undefined && value > maxTokens;
  });
}

type HarmonyText = { identity: '' | 'root' | 'spelling'; strength: string; window: string; hold_limit: string; outside_bonus: string; section_strength: string; follow_lyrics: boolean };
const HARMONY_NUMBERS = ['strength', 'window', 'hold_limit', 'outside_bonus', 'section_strength'] as const;
const emptyHarmony = (): HarmonyText => ({ identity: '', strength: '', window: '', hold_limit: '', outside_bonus: '', section_strength: '', follow_lyrics: true });

/** The engine's harmony field, or nothing when every control is at rest. */
const SECTION_TAG = /^\s*\[[^\]\n]*\]\s*$/m;

const harmonyFrom = (text: HarmonyText, lyrics: string): YueHarmony | undefined => {
  const harmony: YueHarmony = {};
  for (const key of HARMONY_NUMBERS) {
    const value = numberOrUndefined(text[key]);
    if (value !== undefined) harmony[key] = value;
  }
  if (text.identity) harmony.identity = text.identity;
  if (text.follow_lyrics && SECTION_TAG.test(lyrics)) harmony.follow_lyrics = true;
  const active = (harmony.strength ?? 0) > 0 || (harmony.outside_bonus ?? 0) > 0 || (harmony.section_strength ?? 0) > 0 || harmony.follow_lyrics === true;
  return active ? harmony : undefined;
};

const harmonyText = (value: unknown): HarmonyText => {
  const text = emptyHarmony();
  if (!value || typeof value !== 'object') return text;
  const stored = value as Record<string, unknown>;
  for (const key of HARMONY_NUMBERS) text[key] = asText(stored[key]);
  if (stored.identity === 'root' || stored.identity === 'spelling') text.identity = stored.identity;
  text.follow_lyrics = stored.follow_lyrics === true;
  return text;
};

const Field: React.FC<{ label: string; hint?: string; hintMore?: string; children: React.ReactNode }> = ({ label, hint, hintMore, children }) => (
  <label className="block">
    <FieldLabel hint={hintMore}>{label}</FieldLabel>
    {children}
    {hint && <span className={`mt-1 block ${FIELD_HINT_TEXT}`}>{hint}</span>}
  </label>
);

/** A block of the form; with `fold` its title folds and opens it, and the choice is kept across restarts. */
const Card: React.FC<{
  title: string;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  fold?: string;
  foldedByDefault?: boolean;
  foldState?: [boolean, React.Dispatch<React.SetStateAction<boolean>>];
  keepMounted?: React.ReactNode;
  foldedContent?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, icon, actions, fold, foldedByDefault, foldState, keepMounted, foldedContent, children }) => {
  // a card folded by default is kept open by an "!id" entry in the same list, any other card is kept folded by its id
  const keptState = () => (fold ? (foldedByDefault ? !keptFolded().includes(`!${fold}`) : keptFolded().includes(fold)) : false);
  const localFoldState = useState(keptState);
  const [folded, setFolded] = foldState ?? localFoldState;
  // React keeps a block's state when the simple mode's block in the same place turns into a studio one
  useEffect(() => setFolded(keptState()), [fold, foldedByDefault, setFolded]);
  useEffect(() => {
    if (!fold) return;
    const open = (event: Event) => { if ((event as CustomEvent<string>).detail === fold) setFolded(false); };
    window.addEventListener('yue:unfold-card', open);
    return () => window.removeEventListener('yue:unfold-card', open);
  }, [fold]);
  const toggle = () => {
    if (!fold) return;
    setFolded(current => {
      keepFolded(foldedByDefault ? foldedAfter(keptFolded(), `!${fold}`, current) : foldedAfter(keptFolded(), fold, !current));
      return !current;
    });
  };
  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-white/5 dark:bg-suno-card">
      <div className={`flex items-center justify-between gap-2 bg-zinc-50 px-3 py-2 dark:bg-white/5 ${folded ? '' : 'border-b border-zinc-100 dark:border-white/5'}`}>
        {fold ? (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={!folded}
            className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-bold uppercase tracking-wide text-zinc-500 transition-colors hover:text-black dark:text-zinc-400 dark:hover:text-white"
          >
            <ChevronDown size={14} className={folded ? '-rotate-90 transition-transform' : 'transition-transform'} />
            {icon}{title}
          </button>
        ) : (
          <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{icon}{title}</span>
        )}
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </div>
      {keepMounted && <div hidden={folded} className="px-3 pt-3 empty:hidden">{keepMounted}</div>}
      {(!folded || foldedContent) && <div className="p-3">{folded ? foldedContent : children}</div>}
    </div>
  );
};

const Stage: React.FC<{ title: string; hint: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section>
    <h4 className="text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{title}</h4>
    <p className="mb-3 mt-0.5 text-[11px] leading-4 text-zinc-500">{hint}</p>
    {children}
  </section>
);

/** Grows with its content up to `maxRows`, then scrolls inside itself. */
const AutoTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number; maxRows?: number; inputRef?: React.RefObject<HTMLTextAreaElement | null> }> = ({ minRows = 3, maxRows = 24, value, inputRef, ...rest }) => {
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const node = inputRef ?? ownRef;
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(Math.max(element.scrollHeight, minRows * 20), maxRows * 20)}px`;
  }, [node, value, minRows, maxRows]);
  return <textarea ref={node} value={value} rows={minRows} {...rest} />;
};

/** Seven knobs of one autoregressive stage, each defaulting to the checkpoint. */
const SamplingGrid: React.FC<{ value: SamplingText; defaults?: YueSampling; onChange: (value: SamplingText) => void; t: (key: never) => string; language: keyof typeof createTextStrings; maxTokensCap?: number; minTokensHint?: string; invalid?: (keyof YueSampling)[] }> = ({ value, defaults, onChange, t, language, maxTokensCap, minTokensHint, invalid }) => {
  const text = createTextStrings[language];
  const label: Record<keyof YueSampling, string> = {
    temperature: t('samplingTemperature' as never),
    top_p: text.createTopP,
    top_k: text.createTopK,
    repetition_penalty: t('samplingRepetitionPenalty' as never),
    penalty_window: t('samplingPenaltyWindow' as never),
    min_tokens: t('samplingMinTokens' as never),
    max_tokens: t('samplingMaxTokens' as never),
  };
  return (
    <div className="grid grid-cols-2 gap-2">
      {SAMPLING_KEYS.map(key => (
        <Field key={key} label={label[key]} hint={key === 'min_tokens' ? minTokensHint : undefined}>
          <input
            value={value[key]}
            aria-invalid={invalid?.includes(key) || undefined}
            onChange={event => onChange({ ...value, [key]: event.target.value })}
            placeholder={key === 'max_tokens' && maxTokensCap !== undefined ? asText(Math.min(Number(defaults?.max_tokens ?? maxTokensCap), maxTokensCap)) : asText(defaults?.[key])}
            inputMode="decimal"
            className={CONTROL}
          />
        </Field>
      ))}
    </div>
  );
};

const NO_ACTIVITY: ActivityEntry[] = [];
const hotStepMiniMaxProfile = 'hotstep-minimax-music3';
const audioCppAceProfile = 'ace_step';
const hotStepYueProfile = 'hotstep-yue2-q4-k-m';
const hotStepAceProfile = 'hotstep-ace-step-1.5';

const linkedMusicFamilies = [
  { id: 'local', name: 'YuE2', pairs: [
    { engine: 'local', label: 'yue2.cpp' },
    { engine: 'audio.cpp', label: 'audio.cpp', profile: audioCppYueProfile },
    { engine: 'hotstep', label: 'HOT-Step', profile: hotStepYueProfile },
  ] },
  { id: 'acestep-cpp', name: 'ACE-Step', pairs: [
    { engine: 'acestep-cpp', label: 'acestep.cpp' },
    { engine: 'hotstep', label: 'HOT-Step', profile: hotStepAceProfile },
    { engine: 'audio.cpp', label: 'audio.cpp', profile: audioCppAceProfile },
  ] },
  { id: 'minimaxmusic-cpp', name: 'MiniMax Music3', pairs: [
    { engine: 'minimaxmusic-cpp', label: 'minimaxmusic.cpp' },
    { engine: 'audio.cpp', label: 'audio.cpp', profile: audioCppMiniMax },
    { engine: 'hotstep', label: 'HOT-Step', profile: hotStepMiniMaxProfile },
  ] },
  { id: 'heartmula', name: 'HeartMuLa', pairs: [
    { engine: 'audio.cpp', label: 'audio.cpp', profile: 'heartmula' },
    { engine: 'hotstep', label: 'HOT-Step', profile: hotStepHeartmulaProfile },
  ] },
  { id: 'mulacover', name: 'MuLaCover', pairs: [
    { engine: 'audio.cpp', label: 'audio.cpp', profile: 'mulacover' },
    { engine: 'hotstep', label: 'HOT-Step', profile: 'heartmula-mulacover' },
  ] },
] as const;
type LinkedMusicPair = typeof linkedMusicFamilies[number]['pairs'][number];
const linkedMusicPreferences = 'studio.createLinkedMusicEngines';

// The languages the writing assistant can be told to sing in, each shown in
// its own script. `name` is the English name the model reads; empty value is
// "Automatic", which falls back to the studio's UI locale (#198).
const LYRIC_LANGUAGES: { code: string; native: string; name: string }[] = [
  { code: 'en', native: 'English', name: 'English' },
  { code: 'zh', native: '中文', name: 'Mandarin' },
  { code: 'ru', native: 'Русский', name: 'Russian' },
  { code: 'ja', native: '日本語', name: 'Japanese' },
  { code: 'ko', native: '한국어', name: 'Korean' },
];

type CreateAction = { label: string; run: () => void };
/** `system`: something is missing and needs the person; `wait`: it clears by itself; `field`: a field to fill. */
type CreateBlock = { kind: 'system' | 'wait' | 'field'; text: string; action?: CreateAction; second?: CreateAction; field?: string };

/** The folded card each field of `goToField` lives in, opened first so the field is there to go to. */
const FIELD_CARD: Record<string, string> = {
  parameters: 'native-settings', 'hoppou-strength': 'native-settings', 'fragment-song': 'native-settings',
  'fragment-start': 'native-settings', 'fragment-end': 'native-settings', 'fragment-exit': 'native-settings',
  'fragment-retry': 'native-settings', style: 'style', ace: 'ace-source', lyrics: 'lyrics', score: 'score',
};

/** Scrolls to a field of the form marked `data-create-field`, puts the cursor in it and flashes it twice; false when
 * the field is not on the form. */
function goToField(field?: string): boolean {
  const find = () => (field ? document.querySelector<HTMLElement>(`[data-create-field="${field}"]`) : null);
  const mounted = find();
  if ((!mounted || mounted.closest('[hidden]')) && field && FIELD_CARD[field]) flushSync(() => window.dispatchEvent(new CustomEvent('yue:unfold-card', { detail: FIELD_CARD[field] })));
  const box = find();
  if (!box) return false;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  box.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  const target = box.matches('textarea, input, button, [role="combobox"], [tabindex="-1"]') ? box
    : box.querySelector<HTMLElement>('textarea, input:not([type="hidden"]), [role="combobox"], button');
  target?.focus({ preventScroll: true });
  if (!still) {
    const ring = 'rgb(236 72 153 / 0.65)';
    box.animate?.([{ boxShadow: '0 0 0 0 transparent' }, { boxShadow: `0 0 0 4px ${ring}` }, { boxShadow: '0 0 0 0 transparent' }],
      { duration: 450, iterations: 2, easing: 'ease-out' });
  }
  return true;
}

export const CreatePanel: React.FC<CreatePanelProps> = ({ onGenerate, onGenerateFlashStream, onCancelJob, onCancelAll, musicEngine = 'local', onMusicEngineChange, onPairBadge, onOpenEngines, isGenerating, generationPaused = false, activeJobCount = 0, queueBusy = isGenerating || activeJobCount > 0, queuedScoreComposition, initialData, request, onScoreEditorOpened, playlists, onCreatePlaylist, playlistId, onChoosePlaylist }) => {
  const { t, language, songCount } = useI18n();
  const createLocale = createTextStrings[language];
  const cfgScaleLabel = language === 'en' ? t('cfgScale') : createLocale.createCfgScale;
  const lmTopKLabel = language === 'en' ? t('lmTopK') : `LM ${createLocale.createTopK}`;
  const rvcVoice = useLastRvcVoice();
  const [rvcAfter, setRvcAfter] = useState(false);
  const rvcText = rvcQuickStrings[language];
  const [rvcVoices, setRvcVoices] = useState<Voice[] | null>(null);
  const [rvcVoicesError, setRvcVoicesError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/v1/rvc/voices', { signal: controller.signal }).then(responseJson<Voice[]>)
      .then(list => {
        if (!Array.isArray(list)) throw new Error(rvcText.failed);
        if (!controller.signal.aborted) { setRvcVoices(list); setRvcVoicesError(null); }
      })
      .catch((failure: Error) => { if (!controller.signal.aborted) setRvcVoicesError(failure.message); });
    return () => controller.abort();
  }, [rvcVoice]);
  const chosenRvcVoice = rvcVoices?.find(voice => voice.id === rvcVoice);
  const rvcTake = rvcAfter && Boolean(chosenRvcVoice);
  const [rvcShift, setRvcShift] = useState(0);
  const [rvcBlendPercent, setRvcBlendPercent] = useState('0');
  const voicesText = voicesPageStrings[language];
  const openVoices = () => window.dispatchEvent(new CustomEvent('yue:navigate', { detail: 'voices' }));
  const writingText = songWritingStrings[language];
  const tt = t as unknown as (key: string) => string;
  const musicStrings = musicSourceStrings[language];
  const [modelSettingsKey, setModelSettingsKey] = useState(0);
  useLayoutEffect(() => {
    const resetPicker = () => setModelSettingsKey(key => key + 1);
    window.addEventListener('yue:settings-opened', resetPicker);
    return () => window.removeEventListener('yue:settings-opened', resetPicker);
  }, []);
  const cloud = musicEngine === 'openrouter';
  const nativeEngine = isProfileMusicEngine(musicEngine) ? musicEngine : undefined;
  const [aceTask, setAceTask] = useState(newAceTask);
  const [aceAdapters, setAceAdapters] = useState<AdapterUse[]>([]);
  const [miniMaxAdapters, setMiniMaxAdapters] = useState<AdapterUse[]>([]);
  const aceEngine = nativeEngine === 'acestep-cpp';
  const [aceStudio, setAceStudio] = useState(keptAceStudio);
  const aceDit = typeof aceStudio.synth_model === 'string' ? aceStudio.synth_model : '';
  const setAceDit = useCallback((file: string) => setAceStudio(current => ({ ...current, synth_model: file })), []);
  const aceDitDownload = useAceDitDownload(setAceDit);
  const { clearPendingSelection } = aceDitDownload;
  useEffect(() => keepAceStudio(aceStudio), [aceStudio]);
  const miniMaxEngine = nativeEngine === 'minimaxmusic-cpp';
  const mmText = minimaxCaptionStrings[language];
  const [mmComponents, setMmComponents] = useState<Record<string, string>>({});
  const mmChosenComponents = miniMaxEngine ? completeComponents(mmComponents) : undefined;
  const mmComponentsPartial = miniMaxEngine && Object.keys(mmComponents).length > 0 && !mmChosenComponents;
  // MiniMax Music3 Studio's three caption panes, joined into the one style the engine takes
  const [mmPanes, setMmPanes] = useState(() => splitCaption(''));
  const aceOptions = aceEngine ? aceTaskOptions(aceTask) : undefined;
  const native = useNativeMusicProfiles(nativeEngine, Boolean(onMusicEngineChange));
  const installedNativeAdapters = native.profile?.native_adapters ?? [];
  const selectedNativeAdapters = aceEngine ? aceAdapters : miniMaxEngine ? miniMaxAdapters : [];
  const enabledNativeAdapters = selectedNativeAdapters.filter(adapter => !adapter.disabled);
  const nativeAdaptersReady = enabledNativeAdapters.every(adapter =>
    installedNativeAdapters.some(installed => installed.id === adapter.id && !installed.error));
  const audioCpp = nativeEngine === 'audio.cpp';
  const recipe = native.profile?.recipe;
  const recipes = groupRecipes(native.audioProfiles, native.hotstepProfiles, native.acemusicProfiles, native.bridgeProfiles);
  const recipeFamily = recipe && recipes.get(recipeKey(recipe));
  const recipeRoute = recipeFamily?.routes.find(route => route.engine === nativeEngine && route.profiles.some(profile => profile.id === native.selectedId));
  const flashDuration = recipe && supportsFlashDuration(recipe);
  const savedDraft = native.settings.parameters ?? {};
  const flash = useFlashExtra(nativeEngine, native);
  const extraInstalling = flash && !flash.baseReady;
  const hoppou = flash?.extra.id === 'hoppou_v3' ? flash.extra : undefined;
  const recipeDraft = flashDuration ? flashDurationDraft(savedDraft, native.settings.duration_seconds) : savedDraft;
  const parameters = recipe && recipeParameters(recipe, recipeDraft);
  const continuation = useFlashContinuation(nativeEngine, native, flash, parameters);
  const recipeAutoDuration = parameters?.auto_duration === true;
  const recipeAdapters = native.profile?.adapters ?? [];
  const invalidRecipeFields = recipe && parameters ? invalidFields(recipe, parameters, recipeAdapters) : [];
  const recipeInstall = recipe && (nativeEngine === 'hotstep' || managedRecipe(nativeEngine)) && modelInstallPath(nativeEngine, native.profile?.install_path);
  const hotstepCatalogue = '/v1/music/native/hotstep/profiles';
  const filter = nativeEngine === 'hotstep' && recipe?.family === 'ace_music' && native.profile?.installable === true
    && recipeInstall === `/v1/music/native/hotstep/${native.profile.id}/install` ? native.profile.hissyfilter : undefined;
  const filterMissing = filter?.ready === false && Number.isSafeInteger(filter.missing_bytes) && filter.missing_bytes >= 0;
  const filterInstalling = filterMissing && native.profile?.installing === true && native.profile.missing?.length === 0;
  const offlineAdapter = recipe?.adapter_runtime === 'flash-corpus' && Boolean(parameters?.adapter);
  const refreshAfterFilter = useEffectEvent(native.refresh);
  useEffect(() => {
    if (!filterInstalling) return;
    // Only a new catalogue read can confirm cancellation or failure, not a cached idle row.
    const cache = queryClient.getQueryCache();
    const queryKey = ['catalogue', hotstepCatalogue];
    return cache.subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual ||
        event.query !== cache.find({ queryKey, exact: true })) return;
      const row = queryClient.getQueryData<{ models: CatalogueModel[] }>(queryKey)?.models.find(item => item.id === native.selectedId);
      if (row?.ready && !row.installing && row.hissyfilter?.ready === false) refreshAfterFilter();
    });
  }, [filterInstalling, native.selectedId]);
  const nativeSets = musicEngine === 'acestep-cpp' || musicEngine === 'minimaxmusic-cpp';
  const audioCppYue = audioCpp && native.profile?.id === audioCppYueProfile;
  const audioCppAce = audioCpp && native.profile?.id === audioCppAceProfile;
  const hotstepSa3 = nativeEngine === 'hotstep' && native.profile?.id === hotStepSa3Profile;
  const hotstepHeart = nativeEngine === 'hotstep' && native.profile?.id === hotStepHeartmulaProfile;
  const hotstepMiniMax = nativeEngine === 'hotstep' && native.profile?.id === hotStepMiniMaxProfile;
  const hotstepAce = nativeEngine === 'hotstep' && native.profile?.id === hotStepAceProfile;
  const hotstepYue = nativeEngine === 'hotstep' && native.profile?.id === hotStepYueProfile;
  const [planFollowTags, setPlanFollowTags] = useState(false);
  const tagChoice = yueTagChoice[language];
  const packedYue = audioCppYue || hotstepYue;
  const [codes, setCodes] = useState<YueCodeDraft>();
  const currentCodes = codes?.engine === musicEngine ? codes : undefined;
  const semanticTokens = currentCodes?.value ?? '';
  const audioMode = currentCodes?.mode ?? 'prefix';
  const setSemanticTokens = (value: string) => setCodes({ engine: musicEngine, value, mode: audioMode });
  const packedTokens = packedYue && /\P{White_Space}/u.test(semanticTokens) ? semanticTokens : '';
  const audioComplete = audioCppYue && audioMode === 'complete' && !!packedTokens;
  useEffect(() => {
    if (codes && (codes.engine !== musicEngine || (native.profile && !packedYue))) {
      setCodes(undefined);
    }
  }, [codes, musicEngine, packedYue, native.profile]);
  const audioPerformance = audioCppYue && !audioComplete;
  const dualGuidance = audioCppYue || (hotstepYue && native.profile?.lyrics_guidance === true && !packedTokens);
  const lyricsControl = audioCppYue ? 'lyrics_guidance_scale' : 'cfg_lyrics';
  const hotstep = nativeEngine === 'hotstep' && native.profile?.id === 'heartmula-mulacover' && !recipe;
  const [hotstepHeartDraft, setHotstepHeartDraft] = useState<HotStepSa3Draft>({});
  const [hotstepSa3Draft, setHotstepSa3Draft] = useState<HotStepSa3Draft>({});
  const [mulaCoverDraft, setMulaCoverDraft] = useState<HotStepCoverDraft>({ original: '', abc: '' });
  const audioFamily = audioCpp ? native.profile?.id : undefined;
  const linkedFamily = linkedMusicFamilies.find(family => family.pairs.some((pair: LinkedMusicPair) =>
    pair.engine === musicEngine && (!('profile' in pair) || pair.profile === native.selectedId)));
  const miDasheng = audioFamily === miDashengModel;
  const magenta = audioFamily === magentaModel;
  const [magentaOptions, setMagentaOptions] = useState(() => restoreMagentaOptions(undefined));
  const magentaLibrary = useLibrarySongs(magenta);
  const magentaTracks = magenta ? (magentaLibrary.data ?? []).filter(song => song.audioUrl && !song.isGenerating) : [];
  const magentaReference = magentaOptions.reference_song_id;
  const [scene, setScene] = useState(() => restoreMiDashengPrompt(undefined));
  const heartMuLa = audioFamily === 'heartmula';
  const mulaCover = audioFamily === 'mulacover';
  const stableAudio = audioFamily === 'stable_audio';
  const vevo2 = audioFamily === 'vevo2';
  const soulxConversion = audioFamily === 'soulx_singer_svc';
  const soulx = audioFamily === 'soulx_singer' || soulxConversion;
  const [soulxInputs, setSoulxInputs] = useState<SoulXInputs>({ reference_song_id: '' });
  const miniMaxH3 = audioFamily === 'minimax_h3';
  const [crossCover, setCrossCover] = useState<Song | null>(null);
  const extra = studioAdditions[language];
  const hasLyricsField = recipe ? recipe.lyrics : !miDasheng && !magenta && !miniMaxH3 && !stableAudio && !hotstepSa3 && !soulx;
  const [heartSettings, setHeartSettings] = useState(emptyHeartMuLaDraft);
  const [stableSettings, setStableSettings] = useState(emptyStableAudioDraft);
  const [vevoReferences, setVevoReferences] = useState<Vevo2References>({ voice_song_id: '' });
  const nativeStrings = nativeMusicSourceStrings[language];
  const durationHintId = React.useId();
  const miDashengDuration = miDashengDurationStrings[language];
  const yue = musicEngine === 'local';
  const packedAceRanges = {
    duration_seconds: { min: 1, max: 300 },
    steps: { min: 1, max: 100, integer: true },
    seed: { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true },
    guidance_scale: { min: 0, exclusive: true },
  } as const;
  const controlRanges: Record<string, { min: number; max?: number; integer?: boolean; exclusive?: boolean }> = recipe ? {
    ...(!recipeAutoDuration && { duration_seconds: { min: recipe.min_seconds, max: recipe.max_seconds } }),
    seed: { min: -1, max: 0xffffffff, integer: true },
  } : audioCppAce ? packedAceRanges : {
    ...(packedYue && !audioComplete && { duration_seconds: packedAceRanges.duration_seconds }),
    ...(dualGuidance && { [lyricsControl]: { min: 0, max: 20 } }),
  };
  const invalidControls = Object.entries(controlRanges).flatMap(([key, range]) => {
    const value = native.settings[key as keyof typeof packedAceRanges | typeof lyricsControl];
    if (value === undefined || value.trim() === '') return [];
    const number = Number(value);
    const valid = Number.isFinite(number)
      && (range.exclusive ? number > range.min : number >= range.min)
      && (range.max === undefined || number <= range.max)
      && (!range.integer || Number.isInteger(number));
    return valid ? [] : [key];
  });
  const nativeControls = [
    ['duration_seconds', miDasheng ? miDashengDuration.limit : nativeStrings.duration],
    ['steps', nativeStrings.steps],
    ['seed', nativeStrings.seed],
    ...(nativeEngine === 'minimaxmusic-cpp'
      ? [['lm_seed', nativeStrings.lmSeed], ['lm_cfg', t('lmCfgScale')], ['lm_top_k', lmTopKLabel],
         ['dit_cfg', `DiT ${cfgScaleLabel}`], ['fade_in', t('fadeInLabel')], ['fade_out', t('fadeOutLabel')]] as const
      : [['guidance_scale', 'CFG']] as const),
    ...(dualGuidance ? [[lyricsControl, `CFG · ${t('lyrics')}`]] as const : []),
  ] as const;
  const provider = useOpenRouterSettings<{ configured: boolean }>();
  const configured = provider.data?.configured === true;
  const [musicModelId, setMusicModelId] = useState(() => {
    try { return window.localStorage.getItem('yue:openrouter-music-model') ?? ''; } catch { return ''; }
  });
  const [musicCatalog, setMusicCatalog] = useState<
    { state: 'idle' | 'loading' | 'error' } | { state: 'ready'; models: NativeOpenRouterModel[] }
  >({ state: 'idle' });
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const refreshCatalog = useRef(false);
  const readMusicCatalog = configured && (cloud || Boolean(onMusicEngineChange));
  useEffect(() => {
    if (!readMusicCatalog) {
      setMusicCatalog({ state: 'idle' });
      return;
    }
    let active = true;
    setMusicCatalog({ state: 'loading' });
    const read = refreshCatalog.current ? refreshNativeOpenRouterCatalog : loadNativeOpenRouterCatalog;
    refreshCatalog.current = false;
    void read().then(models => {
      if (active) setMusicCatalog({ state: 'ready', models: modelsForCapability(models, 'music_generation') });
    }, () => {
      if (active) setMusicCatalog({ state: 'error' });
    });
    return () => { active = false; };
  }, [readMusicCatalog, catalogAttempt]);
  const musicModels = musicCatalog.state === 'ready' ? musicCatalog.models : [];
  const selectedMusicModel = !provider.isError && configured ? musicModels.find(model => model.id === musicModelId) : undefined;
  const [musicParameterDrafts, setMusicParameterDrafts] = useState<Record<string, Partial<Record<OpenRouterMusicParameter, string>>>>({});
  const modelParameters = openRouterMusicParameters.filter(key => selectedMusicModel?.supported_parameters?.includes(key));
  const modelDraft = musicParameterDrafts[musicModelId] ?? {};
  const enteredParameters = modelParameters.filter(key => modelDraft[key]?.trim());
  const invalidParameters = enteredParameters.filter(key => {
    const value = Number(modelDraft[key]);
    const field = openRouterMusicFields[key];
    return !Number.isFinite(value) || value < field.min || value > field.max
      || (field.step === 1 && !Number.isSafeInteger(value));
  });
  const changeMusicModel = useCallback((model: string) => {
    setMusicModelId(model);
    try { window.localStorage.setItem('yue:openrouter-music-model', model); } catch { /* kept until a reload */ }
  }, []);
  const [linkedEngines, setLinkedEngines] = useState<Record<string, string>>(() => {
    try {
      const prior = JSON.parse(localStorage.getItem(linkedMusicPreferences) ?? '{}');
      return prior && typeof prior === 'object' ? prior : {};
    } catch { return {}; }
  });
  useEffect(() => {
    const family = recipeFamily?.value ?? linkedFamily?.id;
    if (!family) return;
    // While restoring a song, audio.cpp temporarily exposes its default
    // MiniMax ID before the catalogue has resolved the archived profile.
    // That placeholder is not a user choice for the MiniMax family.
    if (!recipeFamily && !native.profile && linkedFamily?.pairs.some((pair: LinkedMusicPair) =>
      pair.engine === musicEngine && 'profile' in pair)) return;
    const engine = recipeRoute?.key ?? musicEngine;
    setLinkedEngines(previous => previous[family] === engine ? previous : { ...previous, [family]: engine });
  }, [linkedFamily, musicEngine, native.profile?.id, recipeFamily?.value, recipeRoute?.key]);
  useEffect(() => {
    try { localStorage.setItem(linkedMusicPreferences, JSON.stringify(linkedEngines)); } catch { /* Keep the choice in the session. */ }
  }, [linkedEngines]);
  const modelChoice = recipeFamily ? recipeFamily.value : linkedFamily ? linkedFamily.id
    : audioCpp && native.selectedId ? `audio:${native.selectedId}`
    : nativeEngine === 'hotstep' && native.selectedId && native.hotstepProfiles.some(profile => profile.id === native.selectedId) ? `hotstep:${native.selectedId}`
    : cloud && selectedMusicModel ? `cloud:${selectedMusicModel.id}` : musicEngine;
  const pairSource: PairSource | undefined = yue ? { kind: 'local' }
    : cloud && selectedMusicModel ? { kind: 'openrouter', model: selectedMusicModel.id }
    : nativeEngine && native.selectedId ? nativeEngine === 'audio.cpp' ? { kind: 'audio_cpp', model: native.selectedId }
      : { kind: 'native', engine: nativeEngine, model: native.selectedId } : undefined;
  const setupQuery = useSetupStatus<SetupStatus>();
  const pair = useMusicPair(pairSource, Boolean(onMusicEngineChange), setupQuery.data?.music_pair_instance_id);
  const pairText = musicPairStrings[language];
  const waitingJobId = pair.status?.stage === 'waiting_for_generation' ? pair.status.waiting_job_id : undefined;
  const [cancellingPairJob, setCancellingPairJob] = useState(false);
  const cancelPairJob = async (id: string) => {
    if (!onCancelJob || cancellingPairJob) return;
    setCancellingPairJob(true);
    try { await onCancelJob(id); } finally { setCancellingPairJob(false); }
  };
  const refreshNativeChoice = () => {
    native.refresh();
    if (pair.matching && pair.status?.stage === 'needs_install') pair.select();
  };
  const chooseRoute = (engine: MusicEngine) => {
    onMusicEngineChange?.(engine);
    pair.select();
    setError(null);
    setTakeChoiceOpen(false);
  };
  const chooseLinkedPair = (pair: LinkedMusicPair) => {
    const key = JSON.stringify([pair.engine, 'profile' in pair ? pair.profile : '']);
    const transfer = reuseTargets.current && !reuseTargets.current.has(key) && (yue || nativeEngine);
    if ('profile' in pair) {
      const sameFamily = linkedFamily?.pairs.some(item => 'profile' in item && item.profile === pair.profile);
      const common = transfer ? {
        duration_seconds: yue ? (isAutoDuration(duration) ? '' : duration) : native.settings.duration_seconds,
        seed: yue ? (randomizeSeed ? '' : seed) : native.settings.seed,
        output_format: yue ? format : native.settings.output_format,
        ...(sameFamily ? {
          steps: yue ? steps : native.settings.steps,
          guidance_scale: yue ? cfgScale : native.settings.guidance_scale,
        } : {}),
      } : undefined;
      native.select(pair.profile, pair.engine, undefined, common);
    } else if (transfer && pair.engine === 'local' && !yue) {
      const seconds = savedSongDuration(native.settings);
      setDuration(seconds ? String(Math.min(MAX_DURATION_SECONDS, Math.round(seconds))) : AUTO_DURATION);
      setSeed(native.settings.seed ?? '');
      setRandomizeSeed(!native.settings.seed);
      setLmSeed('');
      setSteps(packedYue ? native.settings.steps ?? '' : '');
      setCfgScale(packedYue ? native.settings.guidance_scale ?? '' : '');
      if (!packedYue) {
        setSemanticTokens('');
        setCot('off');
      }
    }
    reuseTargets.current?.add(key);
    chooseRoute(pair.engine);
  };
  const reuseTargets = useRef<Set<string> | null>(null);
  const reuseMetadata = useRef<Record<string, unknown>>({});
  // An archived *output* score is not necessarily an input to the next engine.
  // Keep it editable; an edit or explicit selection opts into using it.
  const [inactiveScore, setInactiveScore] = useState<string | null>(null);
  const [skipRecipeVocals, setSkipRecipeVocals] = useState(false);
  const chooseRecipe = (route: RecipeRoute, profileId?: string) => {
    const key = JSON.stringify([route.profiles[0].recipe.family, route.key]);
    // Restoring a song selects its profile before the catalogue (and route key) may be loaded.
    const previous = native.selectedByEngine[route.engine];
    const returning = previous && reuseTargets.current?.has(JSON.stringify([route.engine, previous]))
      && route.profiles.some(profile => profile.id === previous);
    const variant = profileId ?? preferredVariant(route, returning ? previous : native.variants[key]).id;
    const target = route.profiles.find(p => p.id === variant)?.recipe;
    const destination = JSON.stringify([route.engine, variant]);
    if (reuseTargets.current && !recipe) {
      if (yue) reuseMetadata.current.lm_seed = randomizeSeed ? undefined : lmSeed;
      if (aceEngine) reuseMetadata.current = { ...reuseMetadata.current, ...aceStudio };
    }
    const transfer = target && reuseTargets.current && !reuseTargets.current.has(destination) && (yue || nativeEngine)
      ? reuseRecipeInputs(target, yue ? undefined : recipe, native.settings.parameters, yue ? duration : native.settings.duration_seconds,
        yue ? (randomizeSeed ? '' : seed) : native.settings.seed,
        { legacy: reuseMetadata.current, outputFormat: yue ? format : native.settings.output_format
          ?? (typeof reuseMetadata.current.output_format === 'string' ? reuseMetadata.current.output_format : undefined) })
      : undefined;
    reuseTargets.current?.add(destination);
    native.select(variant, route.engine, key, transfer);
    chooseRoute(route.engine);
  };
  const chooseModelFamily = (value: string) => {
    const routes = recipes.get(value)?.routes;
    if (routes) {
      chooseRecipe(preferredRoute(routes, linkedEngines[value]));
      return;
    }
    const family = linkedMusicFamilies.find(family => family.id === value);
    if (family) {
      chooseLinkedPair(family.pairs.find(pair => pair.engine === linkedEngines[family.id]) ?? family.pairs[0]);
    } else if (value.startsWith('audio:')) {
      native.select(value.slice(6), 'audio.cpp');
      chooseRoute('audio.cpp');
    } else if (value.startsWith('hotstep:')) {
      native.select(value.slice('hotstep:'.length), 'hotstep');
      chooseRoute('hotstep');
    } else if (value.startsWith('cloud:')) {
      changeMusicModel(value.slice(6));
      chooseRoute('openrouter');
    } else if (isMusicEngine(value)) chooseRoute(value);
  };
  const returnToActivePair = () => {
    const active = pair.status?.active;
    if (!active) return;
    if (active.kind === 'native') {
      native.select(active.model, active.engine);
      chooseRoute(active.engine);
    } else if (active.kind === 'audio_cpp') {
      native.select(active.model, 'audio.cpp');
      chooseRoute('audio.cpp');
    } else if (active.kind === 'openrouter') {
      changeMusicModel(active.model);
      chooseRoute('openrouter');
    } else chooseRoute('local');
  };
  const requestCatalogRefresh = () => {
    refreshCatalog.current = true;
    setCatalogAttempt(attempt => attempt + 1);
  };

  const [draft] = useState(keptDraft);
  const [name, setName] = useState(() => keptText(draft, 'name'));
  // a name the form was filled with (an example, a reused song, the assistant) goes with one song; a typed one stays
  const [nameFilled, setNameFilled] = useState(() => draft.nameFilled === '1');
  const nameNow = useRef(name);
  nameNow.current = name;
  const typeName = (value: string) => { setName(value); setNameFilled(false); };
  const aceTextEdits = useRef({ style: 0, lyrics: 0 });
  const [style, setStyleState] = useState(() => keptText(draft, 'style'));
  const setStyle = useCallback((value: React.SetStateAction<string>) => {
    aceTextEdits.current.style += 1;
    setStyleState(value);
  }, []);
  const styleHints = useMemo(() => musicEngine === 'local' ? styleLint(style, styleAdvice[language]) : [],
    [style, musicEngine, language]);
  const styleHintsId = React.useId();
  const magentaReady = magentaReference ? magentaTracks.some(track => track.id === magentaReference) : Boolean(style.trim());
  const [lyrics, setLyricsState] = useState(() => keptText(draft, 'lyrics'));
  const [expandedText, setExpandedText] = useState<'style' | 'lyrics' | null>(null);
  const setLyrics = useCallback((value: React.SetStateAction<string>) => {
    aceTextEdits.current.lyrics += 1;
    setLyricsState(value);
  }, []);
  useEffect(() => {
    if (style !== joinCaption(mmPanes.globalMetadata, mmPanes.vocalDetails, mmPanes.arrangement)) setMmPanes(splitCaption(style));
  }, [style]); // eslint-disable-line react-hooks/exhaustive-deps
  const setMmPane = (key: 'globalMetadata' | 'vocalDetails' | 'arrangement', value: string) => {
    const next = { ...mmPanes, [key]: value };
    setMmPanes(next);
    setStyle(joinCaption(next.globalMetadata, next.vocalDetails, next.arrangement));
  };
  const promptQuery = usePromptCheck(style, lyrics, false, miniMaxEngine);
  const promptCheck = miniMaxEngine ? promptQuery.data : undefined;
  const overBudget = promptCheck?.issues.some(issue => issue.code === 'prompt_too_long') === true;
  const [scoreVersion, setScoreVersion] = useState<ScoreVersion>(() => ({
    abc: keptText(draft, 'abc'),
    abcUpdatedAt: typeof draft.abcUpdatedAt === 'number' ? draft.abcUpdatedAt : 0,
  }));
  const { abc, abcUpdatedAt } = scoreVersion;
  const openingRecoveryRevision = typeof draft.abcRecoveryRevision === 'string' ? draft.abcRecoveryRevision : undefined;
  const scoreVersionRef = useRef(scoreVersion);
  // Only the editor's Apply and an explicit reuse of a saved YuE2 take
  // establish which text belongs to an edit. A pasted mark is not consent.
  const boundScore = useRef<{ abc: string; style: string; lyrics: string; cot: string } | null>(null);
  const storedScoreVersion = useRef<(ScoreVersion & { revision: string }) | null | undefined>(undefined);
  // The ABC is what the engine reads; the complete MIDI of the score editor lives beside it in one record of the draft store.
  const [scoreSession] = useState(() => {
    const store = draftStore();
    const opening = scoreVersion;
    let firstRead = true;
    return new ScoreDraftSession({
      async read() {
        const record: TimedScoreDraft | null = await store.read();
        const recover = firstRead && scoreVersionRef.current === opening && record
          && (openingRecoveryRevision === undefined || openingRecoveryRevision === record.revision)
          && opening.abc !== record.abc && opening.abcUpdatedAt > (record.abcUpdatedAt ?? 0);
        firstRead = false;
        storedScoreVersion.current = record && { revision: record.revision, abc: record.abc, abcUpdatedAt: record.abcUpdatedAt ?? 0 };
        if (recover) {
          // An unversioned recovery copy can prove it is newer only by its timestamp.
          const recovered = await store.replace(record.revision, { draftId: record.draftId, ...opening, midi: null });
          storedScoreVersion.current = { revision: recovered.revision, ...opening };
          return recovered;
        }
        return record;
      },
      async replace(expected, next) {
        const current = scoreVersionRef.current;
        const writeTime = next.abc === current.abc ? current.abcUpdatedAt : Math.max(Date.now(), current.abcUpdatedAt + 1);
        const timed = { ...next, abcUpdatedAt: writeTime };
        const written = await store.replace(expected, timed);
        const stored = { revision: written.revision, abc: written.abc, abcUpdatedAt: writeTime };
        storedScoreVersion.current = stored;
        if (scoreVersionRef.current === current && written.abc === current.abc) {
          scoreVersionRef.current = stored;
          setScoreVersion(stored);
        }
        return written;
      },
    }, abc);
  });
  const scoreDoc = useSyncExternalStore(scoreSession.subscribe, scoreSession.getView);
  const followScoreRecord = useCallback((view: SessionView) => {
    const stored = storedScoreVersion.current;
    if (view.status !== 'ready' || view !== scoreSession.getView() || stored?.abc !== view.abc) return;
    scoreVersionRef.current = stored;
    setScoreVersion(stored);
  }, [scoreSession]);
  useEffect(() => {
    let alive = true;
    void scoreSession.load().then(view => { if (alive) followScoreRecord(view); });
    return () => { alive = false; };
  }, [scoreSession, followScoreRecord]);
  const [cot, setCotState] = useState<YueCot | ''>(() =>
    draft.cot === 'off' || draft.cot === 'melody' || draft.cot === 'full' ? draft.cot : '');
  const [scoreOpening, setScoreOpening] = useState(() => draft.scoreOpening === true || draft.continueScore === '1' || draft.abc_continue === true);
  const [scoreCover, setScoreCover] = useState<ScoreCover | null>(() => {
    const title = keptText(draft, 'scoreCoverTitle');
    const songId = keptText(draft, 'scoreCoverSongId');
    return title ? { title } : songId ? { songId } : null;
  });
  const coverScoreLibrary = useLibrarySongs(Boolean(scoreCover && 'songId' in scoreCover));
  const scoreCoverTitle = scoreCover && ('title' in scoreCover ? scoreCover.title
    : coverScoreLibrary.data?.find(song => song.id === scoreCover.songId)?.title);
  const [editingEmptyAbc, setEditingEmptyAbc] = useState(false);
  useEffect(() => {
    try {
      const stored = storedScoreVersion.current;
      const kept = keptDraft();
      let localScore = kept;
      if (scoreDoc.status === 'failed') {
        localScore = { abc, abcUpdatedAt, abcRecoveryRevision: stored === undefined ? openingRecoveryRevision : stored?.revision };
      } else if (scoreDoc.status === 'ready' && stored && scoreDoc.abc === abc) {
        if (scoreVersion === stored) {
          localScore = { abc, abcUpdatedAt };
        } else if (kept.abc === undefined || kept.abcRecoveryRevision === stored.revision
          || (kept.abc === stored.abc && kept.abcUpdatedAt === stored.abcUpdatedAt)) {
          // A pending copy must not overwrite a different tab's cache or recover over a later database revision.
          localScore = { abc, abcUpdatedAt, abcRecoveryRevision: stored.revision };
        }
      }
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify({
        name, style, lyrics, abc: localScore.abc, abcUpdatedAt: localScore.abcUpdatedAt,
        abcRecoveryRevision: localScore.abcRecoveryRevision, cot, nameFilled: nameFilled ? '1' : '',
        scoreOpening: scoreOpening || undefined,
        scoreCoverTitle: scoreCover && 'title' in scoreCover ? scoreCover.title : undefined,
        scoreCoverSongId: scoreCover && 'songId' in scoreCover ? scoreCover.songId : undefined,
      }));
    } catch { /* kept until a reload */ }
  }, [name, style, lyrics, abc, abcUpdatedAt, cot, nameFilled, scoreOpening, scoreCover, scoreDoc.status, scoreDoc.abc, scoreVersion, openingRecoveryRevision]);

  // Strings, so an empty field can mean "engine default".
  // The ceiling last set by hand, kept between sessions like the playlist:
  // a song made longer once is not cut at 2:10 after the next start.
  // "auto" sends no ceiling: the engine's whole budget, and the song is as long as its plan.
  const [duration, setDuration] = useState(keptCreateDuration);
  const autoDuration = isAutoDuration(duration);
  const chooseDuration = (value: string) => {
    setDuration(value);
    try {
      const manual = isAutoDuration(value) ? keptCreateDuration() : value;
      if (!isAutoDuration(manual)) window.localStorage.setItem('studio.createDurationManual', manual);
      window.localStorage.setItem('studio.createDuration', value);
    } catch { /* kept until a reload */ }
  };
  const [kept] = useState(keptSettings);
  const [lmBatch, setLmBatch] = useState(() => keptText(kept, 'lmBatch'));
  const [synthBatch, setSynthBatch] = useState(() => keptText(kept, 'synthBatch'));
  const [steps, setSteps] = useState(() => keptText(kept, 'steps'));
  const [solver, setSolver] = useState<'' | 'midpoint' | 'ab2'>(() => (kept.solver === 'ab2' || kept.solver === 'midpoint' ? kept.solver : ''));
  const [cfgScale, setCfgScale] = useState(() => keptText(kept, 'cfgScale'));
  const [randomizeSeed, setRandomizeSeed] = useState(() => keptFlag(kept, 'randomizeSeed', true));
  const [lmSeed, setLmSeed] = useState(() => keptText(kept, 'lmSeed'));
  const [seed, setSeed] = useState(() => keptText(kept, 'seed'));
  const invalidLmSeed = yue && !randomizeSeed && !validGenerationSeedInput(lmSeed);
  const invalidSoundSeed = yue && !randomizeSeed && !validGenerationSeedInput(seed);
  const seedProblem = invalidLmSeed || invalidSoundSeed
    ? createButtonStrings[language].checkFields(`${tt(invalidLmSeed ? 'lmSeedYue' : 'noiseSeed')} (−1, 0–${Number.MAX_SAFE_INTEGER})`) : null;
  const [artistReference, setArtistReference] = useState<YueArtistReference | null>(null);
  function referenceProblem() {
    if (!artistReference) return null;
    const messages = recordingRange[language];
    if (!artistLibrary.data || artistLibrary.isError)
      return { text: messages.libraryUnavailable };
    const source = artistLibrary.data.find(song => song.id === artistReference.song_id);
    if (!source)
      return { text: formCardStrings[language].missingSong, action: { label: t('remove'), run: () => setArtistReference(null) } };
    const referenceSetup = setupQuery.isError ? undefined : setupQuery.data;
    if (canContinueSong(source, referenceSetup)) return null;
    const needsTokenizer = source.ditModel === 'imported-audio' && !referenceSetup?.audio_tokenizer?.ready;
    return { text: needsTokenizer ? messages.notReady : messages.sourceUnavailable };
  }
  const artistLibrary = useLibrarySongs(Boolean(yue && artistReference));
  const [compositionTitle, setCompositionTitle] = useState('');
  const compositionLocked = audioCppYue ? audioComplete
    : !recipe?.abc && Boolean(hotstepYue ? packedTokens : semanticTokens.trim());
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [takeChoiceOpen, setTakeChoiceOpen] = useState(false);
  const [abcSampling, setAbcSampling] = useState<SamplingText>(() => keptFields(kept.abcSampling, emptySampling()));
  const [semanticSampling, setSemanticSampling] = useState<SamplingText>(() => keptFields(kept.semanticSampling, emptySampling()));
  const [audioAbcSampling, setAudioAbcSampling] = useState<SamplingText>(emptySampling);
  const [audioSemanticSampling, setAudioSemanticSampling] = useState<SamplingText>(emptySampling);
  const [harmony, setHarmony] = useState<HarmonyText>(() => {
    const value = keptFields(kept.harmony, emptyHarmony());
    return value.identity === '' || value.identity === 'root' || value.identity === 'spelling' ? value : { ...value, identity: '' };
  });
  const harmonyField = (key: keyof HarmonyText) => (value: string) => setHarmony(current => ({ ...current, [key]: key === 'follow_lyrics' ? value === 'true' : value }));
  const [transpose, setTranspose] = useState('0');
  const [vocalsOnly, setVocalsOnly] = useState(false);
  const [fadeIn, setFadeIn] = useState(() => keptText(kept, 'fadeIn'));
  const [fadeOut, setFadeOut] = useState(() => keptText(kept, 'fadeOut'));
  const [lyricTiming, setLyricTiming] = useState(() => keptFlag(kept, 'lyricTiming', true));
  // the decoder companion: auto leaves it to the service (on only under a LoRA trained in the studio)
  const [realaudio, setRealaudio] = useState<'auto' | 'on' | 'off'>(() => (kept.realaudio === 'on' || kept.realaudio === 'off' ? kept.realaudio : 'auto'));
  // The engine default of 128 kbps throws away what the VAE produced.
  const [mp3Bitrate, setMp3Bitrate] = useState(() => keptText(kept, 'mp3Bitrate', '320'));
  useEffect(() => {
    const settings = { lmBatch, synthBatch, steps, solver, cfgScale, randomizeSeed, lmSeed, seed, abcSampling, semanticSampling, harmony, fadeIn, fadeOut, lyricTiming, realaudio, mp3Bitrate };
    try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* kept until a reload */ }
  }, [lmBatch, synthBatch, steps, solver, cfgScale, randomizeSeed, lmSeed, seed, abcSampling, semanticSampling, harmony, fadeIn, fadeOut, lyricTiming, realaudio, mp3Bitrate]);
  const [format, setFormat] = useState<YueOutputFormat>(keptFormat);
  const chooseFormat = (value: YueOutputFormat) => {
    setFormat(value);
    try { window.localStorage.setItem('studio.createFormat', value); } catch { /* kept until a reload */ }
  };

  const setup = setupQuery.isError ? null : setupQuery.data ?? null;
  const speedReferenceId = React.useId();
  let speedProfile: CreateSpeedProfile | undefined;
  if (nativeEngine === 'minimaxmusic-cpp') {
    if (native.profile?.id === 'minimal') speedProfile = 'minimax-minimal';
    if (native.profile?.id === 'quality-q8') speedProfile = 'minimax-quality-q8';
  } else if (audioFamily === audioCppMiniMax) {
    speedProfile = 'audio-cpp-minimax-q8';
  } else if (yue && !setup?.own_model && !setup?.profile_files?.vae_decoder
    && setup?.profile_files?.backbone === 'YuE2-3B-Q8_0.gguf' && setup?.profile_files?.vae === 'YuE2-Vae-F32.gguf') {
    speedProfile = 'yue2-quality-q8';
  }
  const serviceDown = setupQuery.isError;
  const [catalog, setCatalog] = useState<EngineCatalog | null>(null);
  const assistantQuery = useAssistantStatus<{ available?: boolean }>();
  const assistantReady = !assistantQuery.isError && assistantQuery.data?.available === true;
  const [assisting, setAssisting] = useState<'all' | 'lyrics' | 'style' | 'score' | 'sections' | null>(null);
  const [assistStage, setAssistStage] = useState<string | null>(null);
  const [assistModel, setAssistModel] = useState<string | null>(null);
  const [assistDraft, setAssistDraft] = useState('');
  const [assistSeconds, setAssistSeconds] = useState(0);
  const [coverPrompt, setCoverPrompt] = useState('');
  const [adapters, setAdapters] = useState<AdapterUse[]>([]);

  // A picked LoRA's trigger word leads the style; removing the LoRA takes it out again.
  const applyTrigger = useCallback((word: string, present: boolean) => {
    setStyle(current => {
      const parts = current.split(',').map(part => part.trim()).filter(Boolean);
      const has = parts.some(part => part.toLowerCase() === word.toLowerCase());
      // into an empty style the word comes with its comma, so what is typed next stays apart
      if (present) return has ? current : parts.length ? [word, ...parts].join(', ') : `${word}, `;
      return has ? parts.filter(part => part.toLowerCase() !== word.toLowerCase()).join(', ') : current;
    });
  }, []);
  const activityQuery = useActivity();
  const activity = activityQuery.data ?? NO_ACTIVITY;
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [mode, setMode] = useState<'studio' | 'simple' | 'cover'>('studio');
  const [assistInstruction, setAssistInstruction] = useState('');
  const [writerLanguage, setWriterLanguage] = useState('');
  const [writerLines, setWriterLines] = useState('');
  const [writerExtra, setWriterExtra] = useState('');
  const [scoreInstruction, setScoreInstruction] = useState('');
  const [scorePitchOnly, setScorePitchOnly] = useState(false);
  /** A step of the form that failed: what did not work in the window's words, and the service's own reason. */
  const [error, setErrorNote] = useState<{ title: string; detail?: string } | null>(null);
  // a file the person picked that the form cannot read, told at its own button
  const [fileProblem, setFileProblem] = useState<{ field: 'prompt' | 'score'; text: string } | null>(null);
  const failText = createFailureStrings[language];
  const setError = (title: string | null, reason?: unknown) => setErrorNote(title === null ? null
    : { title, detail: reason === undefined ? undefined : reason instanceof Error ? reason.message : String(reason) });
  const setAssistantFailure = (reason: unknown) => {
    const detail = reason instanceof Error ? reason.message : String(reason);
    setError(classifyCliFailure(detail, t)?.title ?? createLocale.assistantRequestFailed, detail);
  };
  const [acePlanning, setAcePlanning] = useState<'inspire' | 'format' | null>(null);
  const acePlanSelection = useRef(0);
  const activeAcePlan = useRef<{ id: string; controller: AbortController; stopping: boolean } | null>(null);
  const cancelAcePlan = useCallback(() => {
    acePlanSelection.current += 1;
    const active = activeAcePlan.current;
    if (!active || active.stopping) return;
    active.stopping = true;
    void fetch(apiUrl(`/v1/ace/plan/${active.id}/cancel`), { method: 'POST', keepalive: true })
      .catch(() => undefined)
      .finally(() => active.controller.abort());
  }, []);
  // Invalidate the plan even if the person leaves this selection and then comes back to it.
  useLayoutEffect(() => {
    window.addEventListener('yue:cancel-all', cancelAcePlan);
    return () => {
      window.removeEventListener('yue:cancel-all', cancelAcePlan);
      cancelAcePlan();
    };
  }, [musicEngine, native.selectedId, aceTask.task, cancelAcePlan]);
  // what the planner replaced, for the undo link under the card it was asked from
  const [aceUndo, setAceUndo] = useState<{ mode: 'inspire' | 'format'; style?: string; lyrics?: string; draft: AceStudioDraft; duration: string } | null>(null);
  // Submit on the render that holds the written style and lyrics, if this is still their selection.
  const [createAfterPlan, setCreateAfterPlan] = useState<number | null>(null);
  const planAce = async (mode: 'inspire' | 'format', idea = '', create = false) => {
    if (!native.profile || activeAcePlan.current) return;
    const selection = acePlanSelection.current;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const active = { id, controller: new AbortController(), stopping: false };
    activeAcePlan.current = active;
    const edits = { ...aceTextEdits.current };
    setAcePlanning(mode);
    setError(null);
    const chosen = typeof aceStudio.vocal_language === 'string' ? aceStudio.vocal_language : '';
    const language = chosen || scriptLanguage(mode === 'inspire' ? idea : lyrics) || 'unknown';
    const number = (value: unknown) => Number(typeof value === 'string' ? value : '') || 0;
    const request = mode === 'inspire'
      ? { caption: idea.trim(), lyrics: '', vocal_language: language }
      : { caption: style.trim(), lyrics: lyrics.replace(/\r\n?/g, '\n').trim(), vocal_language: language, bpm: number(aceStudio.bpm),
          keyscale: aceStudio.keyscale || '', timesignature: aceStudio.timesignature || '', duration: number(native.settings.duration_seconds) };
    try {
      const response = await fetch(apiUrl('/v1/ace/plan'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, profile: native.profile.id, request, cancel_id: id }),
        signal: active.controller.signal,
      });
      const body = await response.json().catch(() => null) as { plan?: Record<string, unknown>; error?: string } | null;
      if (selection !== acePlanSelection.current) return;
      if (!response.ok || !body?.plan) throw new Error(body?.error || String(response.status));
      const plan = body.plan;
      const caption = typeof plan.caption === 'string' && edits.style === aceTextEdits.current.style ? plan.caption.trim() : '';
      const words = typeof plan.lyrics === 'string' && edits.lyrics === aceTextEdits.current.lyrics ? plan.lyrics.trim() : '';
      setAceUndo({ mode, style: caption ? style : undefined, lyrics: words ? lyrics : undefined, draft: aceStudio, duration: native.settings.duration_seconds });
      if (caption) setStyle(caption);
      if (words) setLyrics(words);
      if (typeof plan.duration === 'number' && plan.duration > 0) native.set('duration_seconds', String(Math.round(plan.duration)));
      setAceStudio(current => ({ ...current, ...restoreAceStudio({ bpm: typeof plan.bpm === 'number' && plan.bpm > 0 ? plan.bpm : undefined, keyscale: plan.keyscale, timesignature: plan.timesignature, vocal_language: plan.vocal_language }) }));
      if (create) setCreateAfterPlan(selection);
    } catch (reason) {
      if (selection === acePlanSelection.current) setError(failText.planAce, reason);
    } finally {
      activeAcePlan.current = null;
      setAcePlanning(null);
    }
  };
  const [aceIdea, setAceIdea] = useState('');
  const undoAcePlan = () => {
    if (!aceUndo) return;
    if (aceUndo.style !== undefined) setStyle(aceUndo.style);
    if (aceUndo.lyrics !== undefined) setLyrics(aceUndo.lyrics);
    setAceStudio(aceUndo.draft); native.set('duration_seconds', aceUndo.duration); setAceUndo(null);
  };
  const [aceListening, setAceListening] = useState<'describe' | 'codes' | null>(null);
  const activeAceAnalysis = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const cancel = () => {
      const active = activeAceAnalysis.current;
      if (!active) return;
      activeAceAnalysis.current = null;
      active.abort();
      setAceListening(null);
    };
    window.addEventListener('yue:cancel-all', cancel);
    return () => {
      window.removeEventListener('yue:cancel-all', cancel);
      cancel();
    };
  }, [musicEngine, native.profile?.id, aceTask.task, aceTask.source]);
  // the engine listens to the source song: its caption, lyrics and metadata, or the audio codes a render can follow
  const listenAce = async (what: 'describe' | 'codes') => {
    if (!native.profile || !aceTask.source || activeAceAnalysis.current) return;
    const active = new AbortController();
    activeAceAnalysis.current = active;
    setAceListening(what);
    setError(null);
    try {
      const response = await fetch(apiUrl('/v1/ace/understand'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ song_id: aceTask.source, profile: native.profile.id }),
        signal: active.signal,
      });
      const body = await responseJson<{ request?: Record<string, unknown> }>(response);
      if (activeAceAnalysis.current !== active) return;
      if (!body?.request) throw new Error('ACE-Step analysis returned no request');
      const heard = body.request;
      if (what === 'codes') {
        if (typeof heard.audio_codes === 'string') setAceStudio(current => ({ ...current, audio_codes: heard.audio_codes as string }));
        return;
      }
      setAceUndo({ mode: 'format', style, lyrics, draft: aceStudio, duration: native.settings.duration_seconds });
      if (typeof heard.caption === 'string' && heard.caption.trim()) setStyle(heard.caption.trim());
      if (typeof heard.lyrics === 'string' && heard.lyrics.trim()) setLyrics(heard.lyrics.trim());
      if (typeof heard.duration === 'number' && heard.duration > 0) native.set('duration_seconds', String(Math.round(heard.duration)));
      setAceStudio(current => ({ ...current, ...restoreAceStudio({ bpm: typeof heard.bpm === 'number' && heard.bpm > 0 ? heard.bpm : undefined, keyscale: heard.keyscale, timesignature: heard.timesignature, vocal_language: heard.vocal_language }) }));
    } catch (reason) {
      if (activeAceAnalysis.current === active) setError(failText.listenAce, reason);
    } finally {
      if (activeAceAnalysis.current === active) {
        activeAceAnalysis.current = null;
        setAceListening(null);
      }
    }
  };
  const [engineAction, setEngineAction] = useState(false);
  // the form scrolls above the Create button: a refusal at its foot is brought into view, or a click seems to do nothing
  const errorBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!error) return undefined;
    // after the frame the assistant's card leaves: a scroll started before it shrinks the form stops short
    const frame = window.requestAnimationFrame(() => errorBox.current?.scrollIntoView({ block: 'nearest' }));
    return () => window.cancelAnimationFrame(frame);
  }, [error]);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [transcribing, setTranscribing] = useState<string | null>(null);
  const [coverRetry, setCoverRetry] = useState<{ source: { file?: File; songId?: string }; melodyOnly: boolean; name: string } | null>(null);
  const [composing, setComposing] = useState(false);
  const [waitingToCompose, setWaitingToCompose] = useState<'compose' | 'extend' | null>(null);
  const cancelQueuedComposition = useCallback(() => {
    queuedScoreComposition.current = null;
    setWaitingToCompose(null);
  }, [queuedScoreComposition]);
  const [compositionStopped, setCompositionStopped] = useState(false);
  const [planCount, setPlanCount] = useState(1);
  const queuedVariantCount = useRef<number | undefined>(undefined);
  const scoreFoldState = useState(() => keptFolded().includes('score'));
  const [instrumentalDrafts, setInstrumentalDrafts] = useState<InstrumentalDraft[]>([]);
  const [plans, setPlans] = useState<ScoreVariant[]>([]);
  const [selectedPlan, setSelectedPlan] = useState(0);
  const [scoreUndo, setScoreUndo] = useState<ScoreUndo | null>(null);
  const [checkedScore, setCheckedScore] = useState<{ abc: string; signal: AbortSignal; problem: ScoreProblem } | null>(null);
  const [scoreCheckFailure, setScoreCheckFailure] = useState<{ abc: string; detail: string } | null>(null);
  const [scoreFix, setScoreFix] = useState<{ signal: AbortSignal; error?: string } | null>(null);
  const scoreProblemId = React.useId();
  const createScoreReasonId = React.useId();
  const [scoreOrigin, setScoreOrigin] = useState<ScoreOrigin | null>(null);
  const [melodySource, setMelodySource] = useState<'mic' | 'track' | null>(null);
  const melodyPanel = useRef(0);
  const [panelId, setPanelId] = useState(0);
  const [melodyPick, setMelodyPick] = useState<SoundPick | null>(null);
  const invalidateMelodyPick = useCallback(() => {
    setPanelId(++melodyPanel.current);
    setMelodyPick(null);
  }, []);
  // Any change of the ABC that is not the editor's Apply takes the MIDI of the old ABC with it, unless the caller
  // hands back the attachment that goes with the new text.
  const setAbc = useCallback((value: string, attachment?: { draftId: string; midi: ArrayBuffer | null }) => {
    boundScore.current = null;
    invalidateMelodyPick();
    const current = scoreVersionRef.current;
    if (value !== current.abc || attachment) {
      const stored = storedScoreVersion.current;
      const version = !attachment && stored?.abc === value && scoreSession.getView().abc === value
        ? stored : { abc: value, abcUpdatedAt: Math.max(Date.now(), current.abcUpdatedAt + 1) };
      scoreVersionRef.current = version;
      setScoreVersion(version);
    }
    if (attachment) scoreSession.mutate({ ...attachment, abc: value });
    else scoreSession.replaceAbc(value);
  }, [invalidateMelodyPick, scoreSession]);
  const setCot = useCallback((value: YueCot | '') => {
    invalidateMelodyPick();
    if (value === 'off') cancelQueuedComposition();
    setCotState(value);
  }, [cancelQueuedComposition, invalidateMelodyPick]);
  const [melodyReading, setMelodyReading] = useState(false);
  const [melodyProblem, setMelodyProblem] = useState<{ text: string; detail?: string; stopped?: boolean; retryMelodyOnly?: boolean } | null>(null);
  const [modelCatalogueRead, setModelCatalogueRead] = useState<ModelCatalogueRead | null>(null);
  const [recogniserDownload, setRecogniserDownload] = useState<ModelDownload | 'starting' | null>(null);
  const [cancellingRecogniser, setCancellingRecogniser] = useState(false);
  const composeRun = useRef<AbortController | null>(null);
  const [continueCommand, setContinueCommand] = useState(false);
  const [bedOpen, setBedOpen] = useState(false);
  const [backingSongId, setBackingSongId] = useState('');
  const backingLabel = {
    en: 'Sing over a library backing track', ru: 'Спеть поверх аккомпанемента из библиотеки',
    pt: 'Cantar sobre um acompanhamento da biblioteca', zh: '在曲库伴奏上演唱',
    ja: 'ライブラリの伴奏に歌を重ねる', ko: '라이브러리 반주에 노래 얹기',
    hu: 'Éneklés könyvtári kíséretre',
    de: 'Über eine Begleitspur aus der Bibliothek singen',
    sl: 'Petje na spremljavo iz knjižnice',
  }[language];
  const [bedBpm, setBedBpm] = useState('100');
  const [bedKey, setBedKey] = useState('C');
  const [bedMeter, setBedMeter] = useState('4/4');
  const [bedBusy, setBedBusy] = useState(false);
  const [bedProblem, setBedProblem] = useState<string | null>(null);
  const [bedWritten, setBedWritten] = useState<BedSection[] | null>(null);
  const [coverSource, setCoverSource] = useState<string>('');
  // the library song a cover's melody was taken from, which the new song names
  const [coverSongId, setCoverSongId] = useState<string | null>(null);
  // The recording being covered, so it can be listened to next to its score.
  const [coverAudio, setCoverAudio] = useState<string | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [sectionProposal, setSectionProposal] = useState<SectionProposal | null>(null);
  const [matchingSections, setMatchingSections] = useState(false);
  // A proposal is for the lyrics, score and recording it was made from; any change makes it stale, a run still going too.
  const sectionRun = useRef(0);
  useEffect(() => { sectionRun.current += 1; setSectionProposal(null); }, [abc, lyrics, coverSongId, coverFile]);
  const coverPlayer = useRef<HTMLAudioElement | null>(null);
  const [coverVolume, setCoverVolume] = usePreviewVolume(coverPlayer);
  const [coverPlaying, setCoverPlaying] = useState(false);
  const [coverTime, setCoverTime] = useState(0);
  const [coverDuration, setCoverDuration] = useState(0);
  const [coverMelodyOnly, setCoverMelodyOnly] = useState(true);
  // a track's MIDI sent to a cover, waiting in the MIDI import for its parts to be chosen
  const [midiCover, setMidiCover] = useState<{ name: string; data: string } | null>(null);
  const [midiScore, setMidiScore] = useState<File | null>(null);
  const promptFile = useRef<HTMLInputElement | null>(null);
  const styleFile = useRef<HTMLInputElement | null>(null);
  const [styleFileInvalid, setStyleFileInvalid] = useState(false);
  const promptRead = useRef(0);
  const pendingStyleRead = useRef<number | null>(null);
  const resetStyleImport = useCallback(() => {
    pendingStyleRead.current = null;
    setStyleFileInvalid(false);
  }, []);
  useLayoutEffect(() => () => {
    pendingStyleRead.current = null;
  }, [musicEngine, mode, coverSongId, coverFile, initialData?.timestamp, style]);
  const scoreFile = useRef<HTMLInputElement | null>(null);
  const midiScoreFile = useRef<HTMLInputElement | null>(null);
  const audioFile = useRef<HTMLInputElement | null>(null);
  const lyricsBox = useRef<HTMLTextAreaElement | null>(null);
  const placedLyricsCaret = useRef<HTMLTextAreaElement | null>(null);
  const lyricsAltDigits = useRef<string | null>(null);

  const ready = !serviceDown && setup?.ready === true && setup.engine_ready === true && setup.selection_matches_engine !== false;
  const enginePaused = setup?.engine_paused === true;
  const engineControl = enginePauseStrings[language];
  const unavailableTitle = enginePaused ? engineControl.paused : !setup ? t('modelLoading') : !setup.ready ? t('profileRequired')
    : setup.engine_error ? t('localGenerationUnavailable') : t('engineStartingTitle');
  const unavailableHint = enginePaused ? engineControl.paused : !setup ? t('modelLoading') : !setup.ready ? t('downloadProfileFirst')
    : (setup.engine_error ? engineErrorText(setup.engine_error_code, language) ?? setup.engine_error : null) || (setup.selection_matches_engine === false ? t('switchProfileHint') : t('engineStartingHint'));
  const changeEnginePause = async () => {
    setEngineAction(true);
    setError(null);
    try {
      const response = await fetch(enginePaused ? '/engine/resume' : '/engine/pause', { method: 'POST' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || engineControl.failed);
      }
    } catch (reason) {
      setError(failText.enginePause, reason);
    } finally {
      setupStatusChanged();
      setEngineAction(false);
    }
  };
  const presetDefaults = setup?.preset_defaults;
  const defaults: EngineDefaults = !presetDefaults ? catalog?.defaults ?? {} : {
    ...catalog?.defaults, ...presetDefaults,
    abc_sampling: { ...catalog?.defaults?.abc_sampling, ...presetDefaults.abc_sampling },
    semantic_sampling: { ...catalog?.defaults?.semantic_sampling, ...presetDefaults.semantic_sampling },
  };
  const effectiveSolver = solver || (presetDefaults?.solver === 'ab2' ? 'ab2' : 'midpoint');
  const companionSupported = setup?.companion_supported !== false;
  const placeholder = (key: string) => asText(defaults[key]);
  const maxBatch = Math.max(1, catalog?.max_batch ?? setup?.effective_max_batch ?? 1);
  const transcriberReady = Boolean(catalog?.transcriber);
  const [modelCatalogueAttempt, setModelCatalogueAttempt] = useState(0);
  const retryModelCatalogue = () => setModelCatalogueAttempt(attempt => attempt + 1);
  const recommendedId = setup?.hardware?.recommended;
  const needsModelCatalogue = Boolean(recommendedId || (melodySource && !transcriberReady));
  const { data: catalogueSequence } = useQuery({
    queryKey: ['component-catalogue-sequence'],
    queryFn: async ({ signal }) => {
      const response = await fetch(apiUrl('/v1/components'), { signal, headers: SELF_READ, cache: 'no-store' });
      const status = await responseJson<{ sequence: number }>(response);
      if (!Number.isSafeInteger(status?.sequence)) throw new Error('Invalid component catalogue sequence');
      return status.sequence;
    },
    enabled: needsModelCatalogue,
    refetchInterval: 2_000,
  }, queryClient);
  const currentCatalogueRead = modelCatalogueRead?.sequence === catalogueSequence ? modelCatalogueRead : null;
  const modelCatalogue = currentCatalogueRead && 'data' in currentCatalogueRead ? currentCatalogueRead.data : null;
  const modelCatalogueProblem = currentCatalogueRead && 'problem' in currentCatalogueRead ? currentCatalogueRead.problem : null;
  const recommendedProfile = modelCatalogue?.profiles.find(profile => profile.id === recommendedId);
  const recommendedBackbone = recommendedProfile && modelCatalogue?.components.find(component =>
    component.kind === 'backbone' && recommendedProfile.components.includes(component.id));
  const recommendedPrecision = recommendedBackbone && componentPrecision(recommendedBackbone);
  const recommendedLabel = recommendedProfile?.labels?.[language] ?? recommendedProfile?.labels?.en ?? recommendedProfile?.label
    ?? (recommendedId && setLabel(t, { id: recommendedId, label: recommendedId }));
  useEffect(() => {
    if (modelCatalogue || !needsModelCatalogue) return;
    const controller = new AbortController();
    setModelCatalogueRead(null);
    void fetch('/setup/catalog', { signal: controller.signal, cache: 'no-store' }).then(responseJson<ModelCatalogue>)
      .then(result => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(result?.components) || !Array.isArray(result?.profiles)) {
          setModelCatalogueRead({ sequence: catalogueSequence, problem: { kind: 'invalid' } });
          return;
        }
        setModelCatalogueRead({ sequence: catalogueSequence, data: result });
      })
      .catch(reason => {
        if (!controller.signal.aborted) {
          setModelCatalogueRead({ sequence: catalogueSequence, problem: { kind: 'request', detail: String(reason) } });
        }
      });
    return () => controller.abort();
  }, [catalogueSequence, melodySource, transcriberReady, modelCatalogue, needsModelCatalogue, modelCatalogueAttempt, recommendedId]);
  const recogniserSet = useMemo(() => {
    if (!modelCatalogue || !setup) return null;
    const { components, profiles } = modelCatalogue;
    const selected = setup.selected_component_ids?.length ? setup.selected_component_ids
      : profiles.find(profile => profile.id === (setup.selected_profile_id || setup.recommended_profile_id))?.components;
    if (!selected || !setup.installed_components) return null;
    const installed = setup.installed_components;
    const byKind = Object.fromEntries(components.filter(component => selected.includes(component.id)).map(component => [component.kind, component.id]));
    const options = components.filter(component => component.kind === 'transcriber'
      && (!byKind.transcriber || component.id === byKind.transcriber));
    const sets = options.flatMap(head => {
      const base = components.find(component => component.kind === 'transcriber-base' && componentPrecision(head) === componentPrecision(component));
      if (!base) return [];
      const ids = completeCustomComponentIds(components, { ...byKind, transcriber: head.id });
      return ids ? [{
        ids,
        bytes: selectedComponentBytes(components, ids.filter(id => !installed.includes(id))),
        installed: byKind.transcriber === head.id && installed.includes(head.id) && installed.includes(base.id),
      }] : [];
    });
    return sets.sort((left, right) => left.bytes - right.bytes)[0] ?? null;
  }, [modelCatalogue, setup]);
  const downloadJob = recogniserDownload && recogniserDownload !== 'starting'
    ? setup?.active?.id === recogniserDownload.id ? setup.active : recogniserDownload : null;
  const installingRecogniser = recogniserDownload === 'starting' || downloadJob?.status === 'downloading' || downloadJob?.status === 'completed';
  useEffect(() => {
    if (transcriberReady) setRecogniserDownload(null);
  }, [transcriberReady]);

  const downloadRecogniser = async () => {
    if (!recogniserSet || installingRecogniser) return;
    setMelodyProblem(null);
    setRecogniserDownload('starting');
    try {
      const response = await fetch('/setup/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ component_ids: recogniserSet.ids }),
      });
      const job = await responseJson<ModelDownload>(response);
      if (!job?.id) throw new Error(`HTTP ${response.status}: No download job returned`);
      setRecogniserDownload(job);
      setupStatusChanged();
    } catch (reason) {
      setRecogniserDownload(null);
      setMelodyProblem({ text: tt('scoreRecogniserInstallFailed'), detail: String(reason) });
    }
  };
  const cancelRecogniser = async () => {
    if (cancellingRecogniser || downloadJob?.status !== 'downloading'
      || (setup?.active && setup.active.id !== downloadJob.id)) return;
    setCancellingRecogniser(true);
    setMelodyProblem(null);
    try {
      await responseJson(await fetch('/setup/cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }));
    } catch (reason) {
      setMelodyProblem({ text: tt('scoreRecogniserCancelFailed'), detail: String(reason) });
    } finally {
      setupStatusChanged();
      setCancellingRecogniser(false);
    }
  };
  const effectiveCot: YueCot = audioComplete ? 'off' : recipe?.abc ? 'full' : cot || (!audioCppYue && defaults.cot as YueCot) || 'full';
  const hasScore = Boolean(abc.trim());
  const scoreDisabled = effectiveCot === 'off';
  const checkScoreEnabled = (yue || packedYue) && !scoreDisabled && hasScore && !(hotstepYue && packedTokens);
  useEffect(() => {
    if (!checkScoreEnabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const { problem } = await checkScore(abc, signal);
        if (signal.aborted) return;
        setScoreCheckFailure(null);
        setCheckedScore(problem ? { abc, signal, problem } : null);
      } catch (reason) {
        if (signal.aborted) return;
        setCheckedScore(null);
        setScoreCheckFailure({ abc, detail: reason instanceof Error ? reason.message : String(reason) });
      }
    }, 500);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [abc, checkScoreEnabled]);
  const currentScoreCheck = checkScoreEnabled && checkedScore?.abc === abc && !checkedScore.signal.aborted ? checkedScore : null;
  const scoreProblem = currentScoreCheck?.problem;
  const keyOnlyMissing = scoreProblem?.fields?.length === 1 && scoreProblem.fields[0] === 'K:';
  const scoreProblemText = scoreProblem && tt({
    header_missing: keyOnlyMissing ? 'scoreHeaderMissing' : 'scoreHeaderIncomplete',
    no_voice_bars: 'scoreNoVoiceBars',
    stray_colons: 'scoreStrayColons',
  }[scoreProblem.code]);
  const scoreCheckError = checkScoreEnabled && scoreCheckFailure?.abc === abc ? scoreCheckFailure : null;
  const currentScoreFix = currentScoreCheck && scoreFix?.signal === currentScoreCheck.signal ? scoreFix : null;
  const scoreBusy = composing || waitingToCompose !== null || bedBusy || melodyReading || assisting === 'score'
    || (currentScoreFix !== null && currentScoreFix.error === undefined);
  const scoreEditsDisabled = compositionLocked || scoreBusy;
  const audioPlanning = audioPerformance && !scoreDisabled && !hasScore && !scoreEditsDisabled;
  const invalidPlan = audioPlanning ? invalidSamplingKeys(audioAbcSampling) : [];
  const audioDuration = numberOrUndefined(native.settings.duration_seconds ?? '') ?? AUDIO_CPP_YUE_DEFAULT_SECONDS;
  const audioFrameLimit = Math.round(audioDuration * SEMANTIC_CODES_PER_SECOND);
  const codesError = packedYue ? audioYueCodesError(semanticTokens, audioMode, audioFrameLimit, language) : '';
  const invalidPerformance = audioPerformance ? invalidSamplingKeys(audioSemanticSampling, audioFrameLimit) : [];
  const continueUnavailable = !yue;
  const continueDisabled = scoreEditsDisabled || continueUnavailable || !ready || !hasScore || scoreDisabled;
  const variantLimit = Math.min(maxBatch, 9);
  const variantCount = Math.min(planCount, variantLimit);

  const profileLabel = useMemo(() => setupLabel(t, language, setup), [setup, t, language]);
  const modelOptions: { value: string; label: string; group: string; ready?: boolean; experimental?: boolean }[] = [
    ...linkedMusicFamilies.map(family => {
      // a family that runs only on audio.cpp or HOT-Step is ready when one of its profiles is
      const profiled = family.pairs.every((pair: LinkedMusicPair) => 'profile' in pair && pair.profile);
      const ready = profiled ? family.pairs.some((pair: LinkedMusicPair) => 'profile' in pair
        && [...native.audioProfiles, ...native.hotstepProfiles].some(profile => profile.id === pair.profile && profile.ready)) : undefined;
      const experimental = profiled && family.pairs.some((pair: LinkedMusicPair) => 'profile' in pair
        && [...native.audioProfiles, ...native.hotstepProfiles].some(profile => profile.id === pair.profile && profile.status === 'experimental'));
      return { value: family.id, label: family.name, group: musicStrings.groupLocal, ready, experimental };
    }),
    ...Array.from(recipes.values(), ({ value, label, ready, experimental }) => ({ value, label, ready, experimental, group: musicStrings.groupLocal })),
    ...native.hotstepProfiles.filter(profile => !profile.recipe && !linkedMusicFamilies.some(family => family.pairs.some((pair: LinkedMusicPair) =>
      pair.engine === 'hotstep' && 'profile' in pair && pair.profile === profile.id)))
      .map(profile => ({ value: `hotstep:${profile.id}`, label: profile.label.split(' · ')[0], group: musicStrings.groupLocal, ready: profile.ready, experimental: profile.status === 'experimental' })),
    ...native.audioProfiles.filter(profile => !profile.recipe && !linkedMusicFamilies.some(family => family.pairs.some((pair: LinkedMusicPair) =>
      pair.engine === 'audio.cpp' && 'profile' in pair && pair.profile === profile.id)))
      .map(profile => ({ value: `audio:${profile.id}`, label: profile.label.split(' · ')[0], group: musicStrings.groupLocal, ready: profile.ready, experimental: profile.status === 'experimental' })),
    ...(nativeEngine === 'hotstep' && modelChoice === 'hotstep' ? [{ value: 'hotstep', label: 'HOT-Step', group: musicStrings.groupLocal }] : []),
    ...(audioCpp && !recipe && !linkedFamily && !native.audioProfiles.some(profile => `audio:${profile.id}` === modelChoice)
      ? [{ value: modelChoice, label: 'audio.cpp', group: musicStrings.groupLocal }] : []),
    { value: 'openrouter', label: 'OpenRouter', group: musicStrings.groupCloud },
    ...musicModels.map(model => ({ value: `cloud:${model.id}`, label: model.name || model.id, group: musicStrings.groupCloud })),
    ...(modelChoice.startsWith('cloud:') && !musicModels.some(model => `cloud:${model.id}` === modelChoice)
      ? [{ value: modelChoice, label: modelChoice.slice('cloud:'.length), group: musicStrings.groupCloud }] : []),
  ];
  const nativeUnloaded = Boolean(nativeEngine && pair.matching && pair.status?.manually_unloaded);
  const nativePrepared = Boolean(nativeEngine && !nativeUnloaded && ((pair.matching && pair.status?.stage === 'ready') || (pairSource && pairKey(pair.status?.active) === pairKey(pairSource))));
  const nativeOnDemand = nativeEngine === 'audio.cpp' || nativeEngine === 'hotstep' || managedRecipe(nativeEngine);
  const modelReady = yue ? ready : cloud ? Boolean(configured && selectedMusicModel) : native.ready && !nativeUnloaded;
  const modelBusy = Boolean(pair.sending || (pair.matching && pair.busy) || native.loading
    || (yue && !serviceDown && (!setup || (setup.ready && !ready && !enginePaused && !setup.engine_error))));
  const modelFailed = Boolean(pair.error || (pair.matching && pair.status?.stage === 'error') || native.error || (yue && (serviceDown || setup?.engine_error)));
  const modelState = !yue && modelFailed ? 'error' : modelReady && !modelBusy ? 'ready' : modelFailed ? 'error' : (yue && enginePaused || nativeUnloaded) ? 'paused' : modelBusy ? 'busy' : 'missing';
  const modelStateText = modelState === 'ready' ? nativeModelSetStrings[language].ready : modelState === 'paused' ? engineControl.paused : modelState === 'busy' ? (setup || !yue ? t('engineStartingTitle') : t('modelLoading'))
    : modelState === 'error' ? (yue ? unavailableTitle : pairText.error) : yue ? unavailableTitle : nativeStrings.unavailable;
  const modelStateMark = modelState === 'ready' ? <Check size={14} className="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
    : modelState === 'busy' ? <Loader2 size={14} className="shrink-0 animate-spin text-[var(--color-warn)]" aria-hidden />
    : modelState === 'error' ? <CircleAlert size={14} className="shrink-0 text-[var(--color-bad)]" aria-hidden />
    : modelState === 'paused' ? <Pause size={14} className="shrink-0 text-[var(--color-warn)]" aria-hidden />
    : cloud ? <CircleAlert size={14} className="shrink-0 text-[var(--color-warn)]" aria-hidden />
    : <Download size={14} className="shrink-0 text-[var(--color-warn)]" aria-hidden />;
  const nativeQuality = native.profile ? native.profile.labels?.[language] ?? native.profile.labels?.en ?? native.profile.label : undefined;
  const badgeEngine = isProfileMusicEngine(musicEngine) ? profileMusicEngines[musicEngine] : 'OpenRouter';
  const badgeModel = cloud ? selectedMusicModel?.id : nativeQuality;
  const badgeInstance = setupQuery.data?.music_pair_instance_id;
  const probeAce = nativeEngine === 'acestep-cpp' && modelState === 'ready';
  const aceReachable = pair.matching && pair.status?.stage === 'ready' && pair.status.instance_id === badgeInstance
    && pairKey(pair.status.active) === pairKey(pairSource) ? pair.status.ace_reachable : undefined;
  const badgeState = probeAce && aceReachable !== true ? (aceReachable === false ? 'paused' : 'missing') : modelState;
  const badgeDetail = probeAce && aceReachable !== true ? (aceReachable === false ? t('engineUnavailable') : nativeQuality ?? badgeEngine) : modelStateText;
  useEffect(() => {
    onPairBadge?.(yue ? undefined : {
      engine: musicEngine, label: badgeModel ? `${badgeEngine} · ${badgeModel}` : badgeEngine,
      detail: badgeDetail, state: badgeState, instance: badgeInstance,
    });
  }, [onPairBadge, yue, musicEngine, badgeEngine, badgeModel, badgeDetail, badgeState, badgeInstance]);
  const settingsValue = recipeRoute ? `${recipe.variant} · ${recipeRoute.label}` : yue ? profileLabel : nativeSets && nativeQuality ? nativeQuality
    : linkedFamily?.pairs.find((entry: LinkedMusicPair) => entry.engine === musicEngine)?.label ?? musicStrings.modelSettings;
  // a model without quality sets shows its engine in this slot, and says so
  const settingsShowsEngine = !yue && !(nativeSets && nativeQuality) && Boolean(linkedFamily?.pairs.some((entry: LinkedMusicPair) => entry.engine === musicEngine));
  const modelHints: Record<string, string> = { ...musicStrings.hintModels, local: musicStrings.hintYue, 'acestep-cpp': musicStrings.hintAce, 'minimaxmusic-cpp': musicStrings.hintMiniMax, openrouter: musicStrings.hintCloud };
  const modelHasSettings = Boolean(recipeRoute) || Boolean(linkedFamily && linkedFamily.pairs.length > 1) || yue || (nativeSets && native.profiles.length > 0);
  // the model card stays in the form only while it asks for something: a download, a choice the settings cannot make
  const nativeCardNeeded = !onMusicEngineChange || native.loading || Boolean(native.error) || !native.ready || Boolean(native.originalModels)
    || Boolean(vevo2 && native.profile?.model_directory) || Boolean(native.installed && native.adapterRuntimeUpdate && nativeSets)
    || (native.profiles.length > 0 && !nativeSets && !nativeOnDemand);
  // the model's own side first (its quality, its synthesis model), how it runs last
  const modelSettings = <>
    {recipeRoute && <RecipePicker route={recipeRoute} routes={recipeFamily.routes} selected={native.selectedId} onSelect={chooseRecipe} control={CONTROL} />}
    {nativeSets && native.profiles.length > 0 && <NativeModelSetPicker key={`settings-${musicEngine}`} engine={musicEngine} name={profileMusicEngines[musicEngine]}
      profiles={native.profiles} selected={native.profile} engineInstalled={native.installed}
      onSelect={id => { native.select(id); pair.select(); }} onChanged={refreshNativeChoice} onReady={pair.select} />}
    {yue && !serviceDown && <YueModelSetPicker onChanged={() => { void setupQuery.refetch(); pair.select(); }} />}
    {aceEngine && native.profile?.ready && <AceDitPicker value={aceDit}
      setDit={native.profile.roles?.dit} download={aceDitDownload} />}
    {linkedFamily && linkedFamily.pairs.length > 1 && <div className="space-y-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{musicStrings.engine}</p>
      <CatalogSegments<string> fill label={musicStrings.engine} value={musicEngine} options={linkedFamily.pairs.map(entry => ({ value: entry.engine, label: entry.label }))}
        onChange={value => { const linked = linkedFamily.pairs.find(entry => entry.engine === value); if (linked) chooseLinkedPair(linked); }} />
      {speedProfile && <CreateSpeedReference profile={speedProfile} id={speedReferenceId} />}
    </div>}
    <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-2 dark:border-white/10">
      {onOpenEngines && <button type="button" className="min-h-6 text-xs font-medium text-zinc-500 hover:text-pink-600 dark:text-zinc-400"
        onClick={() => onOpenEngines(musicEngine)}>{enginePageStrings[language][0]} ↗</button>}
    </div>
  </>;

  // A cover or a lyric timing finished: the library is read again for it.
  // What was finished before the page opened is in the library already.
  const finishedWork = useRef<string | null>(null);
  // Failures already on the server when the page opened are old news; only
  // one that happens while the studio is open is told, once, as a toast.
  const reportedFailures = useRef<Set<string> | null>(null);
  useEffect(() => {
    const entries = activityQuery.data;
    if (!entries) return;
    const done = entries.filter(entry => entry.state === 'done').map(entry => `${entry.song_id}:${entry.kind}`).join(',');
    if (finishedWork.current !== null && done !== finishedWork.current) libraryChanged();
    finishedWork.current = done;
    const failed = entries.filter(entry => entry.state === 'failed');
    const keyOf = (entry: ActivityEntry) => `${entry.song_id}:${entry.kind}:${entry.detail ?? ''}`;
    if (reportedFailures.current === null) {
      reportedFailures.current = new Set(failed.map(keyOf));
      return;
    }
    for (const entry of failed) {
      const key = keyOf(entry);
      if (reportedFailures.current.has(key)) continue;
      reportedFailures.current.add(key);
      const what = entry.kind === 'cover' ? t('coverArt') : t('karaokeSection');
      const why = karaokeReason(tt, entry.detail) ?? '';
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: `${what} · ${entry.title}: ${why}`, type: 'info' } }));
    }
  }, [activityQuery.data, t, tt]);

  useEffect(() => {
    if (!assisting) return;
    setAssistSeconds(0);
    const started = Date.now();
    const timer = window.setInterval(() => setAssistSeconds(Math.round((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [assisting]);


  const selectionKey = JSON.stringify([setup?.selected_profile_id, setup?.selected_component_ids, setup?.own_model]);
  const recogniserInstalled = recogniserSet?.installed === true;
  useEffect(() => {
    if (!ready) { setCatalog(null); return; }
    const controller = new AbortController();
    void fetch('/v1/local-models/music', { headers: SELF_READ, signal: controller.signal })
      .then(response => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((body: { catalog?: EngineCatalog }) => { if (!controller.signal.aborted) setCatalog(body.catalog ?? null); })
      .catch(() => { if (!controller.signal.aborted) setCatalog(null); });
    return () => controller.abort();
  }, [ready, recogniserInstalled, selectionKey]);


  const coverRead = useRef<AbortController | null>(null);
  const cancelCoverRead = useCallback(() => {
    coverRead.current?.abort();
    coverRead.current = null;
    setTranscribing(null);
    setCoverRetry(null);
    setMidiCover(null);
    setMidiScore(null);
    setMelodyReading(false);
  }, []);
  const beginCoverRead = () => {
    cancelCoverRead();
    const read = new AbortController();
    coverRead.current = read;
    return read.signal;
  };
  const selectMode = (next: typeof mode) => {
    if (next !== 'cover') cancelCoverRead();
    if (next !== mode) invalidateMelodyPick();
    setMode(next);
  };

  const resetScoreVariants = useCallback(() => {
    setPlans([]);
    setSelectedPlan(0);
    setScoreUndo(null);
    setScoreOrigin(null);
    cancelQueuedComposition();
    setCompositionStopped(false);
    setEditingEmptyAbc(false);
  }, [cancelQueuedComposition]);

  const editScore = (value: string, keepsNotes = false) => {
    if (keepsNotes) setAbc(value, { draftId: scoreDoc.draftId, midi: scoreDoc.midi });
    else setAbc(value);
    if (value !== abc) {
      setPlans(current => current.map((plan, index) => index === selectedPlan ? { ...plan, abc: value, edited: true } : plan));
    }
  };

  // Follow deliberate text edits to this score only. Changing notation mode,
  // replacing the ABC or unchecking Keep must not silently grant permission.
  useLayoutEffect(() => {
    const prior = boundScore.current;
    if (!yue || !prior || prior.abc !== abc || prior.cot !== effectiveCot || effectiveCot === 'off') return;
    if (finishedStyle(prior.style) === finishedStyle(style) && prior.lyrics.trim() === lyrics.trim()) return;
    const kept = abc.replace(/^(%yue2-words [a-f0-9]{16})(?=[ \t]*\r?$)/gm, '$1 keep');
    if (kept !== abc && scoreVersionRef.current.abc === abc) editScore(kept, true);
  }, [abc, style, lyrics, effectiveCot, yue]);

  const replaceScore = (value: string, keepOrigin = false, fix?: { removed?: number; added?: string[] }, importedMidi?: ArrayBuffer | null) => {
    const clearedCodes = { engine: musicEngine, value: '', mode: audioMode };
    setScoreUndo({ abc, opening: scoreOpening, cover: scoreCover, codes: currentCodes, clearedCodes,
      compositionTitle, plans, selectedPlan, origin: scoreOrigin,
      attachment: { draftId: scoreDoc.draftId, midi: scoreDoc.midi }, fix: fix && { abc: value, ...fix } });
    setAbc(value, importedMidi === undefined ? undefined : { draftId: newDraftToken(), midi: importedMidi });
    if (!keepOrigin) {
      resetStyleImport();
      setScoreCover(null);
    }
    setScoreOpening(keepOrigin && scoreOpening);
    setScoreOrigin(null);
    setCodes(latest => latest === codes ? clearedCodes : latest);
    setCompositionTitle('');
    setPlans([]);
    setSelectedPlan(0);
    setEditingEmptyAbc(false);
  };

  const undoScore = () => {
    if (!scoreUndo) return;
    cancelCoverRead();
    setAbc(scoreUndo.abc, scoreUndo.attachment);
    setScoreOpening(scoreUndo.opening);
    setScoreCover(scoreUndo.cover);
    // Even typing and clearing again is a separate draft, not part of the score replacement.
    if (currentCodes === scoreUndo.clearedCodes) setCodes(scoreUndo.codes);
    setCompositionTitle(scoreUndo.compositionTitle);
    setPlans(scoreUndo.plans);
    setSelectedPlan(scoreUndo.selectedPlan);
    setScoreOrigin(scoreUndo.origin);
    setEditingEmptyAbc(false);
    setScoreUndo(null);
  };

  // What the editor opens on, taken once the draft record is read and every earlier write of this tab has landed:
  // Apply only goes through while the score still has this identity.
  const [editor, setEditor] = useState<{
    opening: { requestId: number | undefined } | null;
    base: (EditorBase & { midi: ArrayBuffer | null }) | null;
  } | null>(null);
  const editingScore = editor?.opening === null;
  const openScoreEditor = () => {
    if (editingScore) return;
    cancelCoverRead();
    setEditor({ opening: { requestId: request?.id }, base: null });
  };
  const superseded = editor?.opening && editor.opening.requestId !== request?.id;
  const editorBase = superseded ? null : editor?.base;
  const editorOpen = Boolean((yue || packedYue || recipe?.abc) && editorBase && !compositionLocked);

  useEffect(() => {
    if (!editor) return;
    if (superseded) {
      setEditor(current => current === editor ? null : current);
      return;
    }
    if (editor.base) return;
    let active = true;
    void scoreSession.base().then(base => {
      if (!active) return;
      const midi = scoreSession.getView().midi;
      setEditor(current => current === editor ? { ...editor, base: { ...base, midi } } : current);
    });
    return () => { active = false; };
  }, [editor, scoreSession, superseded]);

  useLayoutEffect(() => {
    if (!editorOpen) {
      if (editor?.opening === null) setEditor(null);
      return;
    }
    if (!editor?.opening) return;
    setEditor(current => current === editor ? { ...editor, opening: null } : current);
    if (request?.kind === 'score' && request.edit) onScoreEditorOpened?.(request.id);
  }, [editor, editorOpen, request, onScoreEditorOpened]);

  const repairScore = async () => {
    if (!currentScoreCheck || scoreEditsDisabled || !currentScoreCheck.problem.fixable) return;
    const { signal, problem } = currentScoreCheck;
    setScoreFix({ signal });
    try {
      const fixed = await fixScore(abc, problem.code);
      if (signal.aborted) return;
      replaceScore(fixed.abc, true, problem.code === 'stray_colons' ? { removed: fixed.removed } : { added: fixed.added });
      setScoreFix(null);
    } catch (reason) {
      if (!signal.aborted) setScoreFix({ signal, error: String(reason) });
    }
  };

  const clearScore = () => {
    cancelCoverRead();
    replaceScore('');
    setMelodySource(null);
    setMelodyProblem(null);
    setBedOpen(false);
    setFileProblem(problem => (problem?.field === 'score' ? null : problem));
  };

  /** Fills the form from a stored request: a reused track, a file, an example. */
  const applyRequest = useCallback((request: Record<string, unknown>, title?: string, coverTitle?: string, source?: 'file' | 'song') => {
    setPlanFollowTags(false);
    const restoreBatch = source === 'file';
    setArtistReference(null);
    cancelCoverRead();
    composeRun.current?.abort();
    setFileProblem(null);
    setResingFrom(null);
    instrumentalRun.current += 1;
    instrumentalChange.current = null;
    const savedAdapters = usesFromSettings(request);
    const keepInstrumental = request.instrumental_only === true ||
      (request.instrumental_only === undefined && typeof request.lyrics === 'string' &&
        hasOnlySectionTags(request.lyrics) && savedAdapters.some(adapter => adapter.id === INSTRUMENTAL_LORA));
    setInstrumental(keepInstrumental);
    setInstrumentalLoraLoading(false);
    setInstrumentalAdapterPrepared(keepInstrumental);
    if (title !== undefined) { setName(title); setNameFilled(title.trim() !== ''); }
    if (typeof request.style === 'string') setStyle(request.style);
    if (typeof request.lyrics === 'string') setLyrics(request.lyrics);
    setAbc(typeof request.abc === 'string' ? request.abc.trimEnd() : '');
    if (source === 'song' && typeof request.abc === 'string' && typeof request.style === 'string' && typeof request.lyrics === 'string') {
      boundScore.current = { abc: request.abc.trimEnd(), style: request.style, lyrics: request.lyrics, cot: request.cot === 'melody' || request.cot === 'off' ? request.cot : 'full' };
    }
    resetScoreVariants();
    setScoreCover(typeof request.cover_of === 'string' && request.cover_of
      ? coverTitle ? { title: coverTitle } : { songId: request.cover_of } : null);
    setCot(request.cot === 'full' || request.cot === 'melody' || request.cot === 'off' ? request.cot : '');
    const recorded = source === 'song' ? savedSongDuration(request) : undefined;
    setDuration(recorded === undefined
      ? durationAfterLoad(Number(request.duration ?? request.duration_seconds), keptCreateDuration(), MAX_DURATION_SECONDS)
      : String(Math.max(1, Math.min(MAX_DURATION_SECONDS, Math.round(recorded)))));
    // A prompt file restores its batch; reusing a single song still starts at one.
    setLmBatch(restoreBatch ? asText(request.lm_batch_size) : '');
    setSynthBatch(restoreBatch ? asText(request.synth_batch_size) : '');
    setSteps(asText(request.steps));
    setSolver(request.solver === 'ab2' || request.solver === 'midpoint' ? request.solver : '');
    setCfgScale(typeof request.cfg_scale === 'number' && request.cfg_scale >= 0 ? String(request.cfg_scale) : '');
    const storedLmSeed = generationSeedText(request.lm_seed);
    const storedSeed = generationSeedText(request.seed);
    setLmSeed(storedLmSeed);
    setSeed(storedSeed);
    setRandomizeSeed(!storedLmSeed && !storedSeed);
    setCodes(typeof request.semantic_tokens === 'string'
      ? { engine: 'local', value: request.semantic_tokens, mode: 'prefix' } : undefined);
    setCompositionTitle(title || '');
    setAbcSampling(samplingText(request.abc_sampling));
    setSemanticSampling(samplingText(request.semantic_sampling));
    setHarmony(harmonyText(request.harmony));
    setScoreOpening(request.abc_continue === true);
    setTranspose(asText(request.transpose) || '0');
    setVocalsOnly(request.vocals_only === true);
    setBackingSongId(typeof request.backing_song_id === 'string' ? request.backing_song_id : '');
    setFadeIn(request.fade_in ? asText(request.fade_in) : '');
    setFadeOut(request.fade_out ? asText(request.fade_out) : '');
    if (typeof request.lyric_timing === 'boolean') setLyricTiming(request.lyric_timing);
    setRealaudio(request.companion_scale === undefined ? 'auto' : request.companion_scale === 0 ? 'off' : 'on');
    if (request.mp3_bitrate !== undefined) setMp3Bitrate(asText(request.mp3_bitrate));
    if (request.output_format === 'mp3' || request.output_format === 'flac' || request.output_format === 'wav32') setFormat(request.output_format);
    if (Array.isArray(request.adapters)) setAdapters(savedAdapters);
    setError(null);
  }, [cancelCoverRead, resetScoreVariants, setAbc, setCot]);

  // Create is kept in a React Activity: showing it again reruns this effect with the same Reuse, which would put the
  // song's request back over what was edited since; each Reuse is applied once, by its timestamp
  const appliedReuse = useRef<number | null>(null);
  useEffect(() => {
    if (!initialData?.song || appliedReuse.current === initialData.timestamp) return;
    appliedReuse.current = initialData.timestamp;
    reuseTargets.current = new Set();
    promptRead.current += 1;
    setStyleFileInvalid(false);
    cancelCoverRead();
    setFileProblem(null);
    const song = initialData.song;
    if (song.ditModel === 'yue2-cpp') reuseTargets.current.add(JSON.stringify(['local', '']));
    setCrossCover(null);
    const settings = reuseGenerationSettings((song.generationParams ?? {}) as Record<string, unknown>, initialData.seedMode);
    reuseMetadata.current = { ...settings };
    setSkipRecipeVocals(settings.instrumental_only === true);
    const archivedScore = typeof settings.abc === 'string' ? settings.abc.trimEnd() : '';
    setInactiveScore(!settings.recipe ? archivedScore || scoreVersionRef.current.abc
      : 'input_abc' in settings && !settings.input_abc ? archivedScore : null);
    const length = savedSongDuration(settings, song.durationSeconds);
    if (length !== undefined) settings.duration_seconds = length;
    const profile = isProfileMusicEngine(song.ditModel) ? savedMusicProfile(song.ditModel, song.lmModel, settings) : undefined;
    const reuseAudioYue = song.ditModel === 'audio.cpp' && profile === audioCppYueProfile;
    setAudioAbcSampling(samplingText(reuseAudioYue ? settings.abc_sampling : undefined));
    setAudioSemanticSampling(samplingText(reuseAudioYue ? settings.semantic_sampling : undefined));
    const reuseComplete = reuseAudioYue && settings.parameters && typeof settings.parameters === 'object'
      && 'semantic_mode' in settings.parameters && settings.parameters.semantic_mode === 'complete'
      && typeof settings.semantic_tokens === 'string' && /\P{White_Space}/u.test(settings.semantic_tokens);
    setCodes(undefined);
    if (isProfileMusicEngine(song.ditModel) || song.ditModel === 'openrouter') {
      if (isProfileMusicEngine(song.ditModel)) {
        if (song.ditModel === 'acestep-cpp') {
          clearPendingSelection();
          setAceTask(restoreAceTask(settings));
          setAceStudio(restoreAceStudio(settings));
          const saved = Array.isArray(settings.adapters) ? settings.adapters
            : typeof settings.adapter === 'string' && settings.adapter
              ? [{ name: settings.adapter, scale: settings.adapter_scale }]
              : [];
          setAceAdapters(usesFromSettings({ adapters: saved.map(entry =>
            typeof entry?.scale === 'number' ? { ...entry, dit_scale: entry.scale } : entry) }));
        }
        if (song.ditModel === 'minimaxmusic-cpp') setMiniMaxAdapters(usesFromSettings(settings));
        if (settings.recipe) {
          composeRun.current?.abort();
          resetScoreVariants();
          setAbc(typeof settings.input_abc === 'string' && settings.input_abc.trim() ? settings.input_abc : archivedScore);
          setScoreOpening(false);
          setScoreCover(null);
          setSemanticTokens('');
        }
        setPlanFollowTags(song.ditModel === 'hotstep' && profile === hotStepYueProfile && !!settings.parameters
          && typeof settings.parameters === 'object' && 'plan_follow_tags' in settings.parameters
          && settings.parameters.plan_follow_tags === true);
        if (reuseAudioYue || (song.ditModel === 'hotstep' && profile === hotStepYueProfile)) {
          composeRun.current?.abort();
          resetScoreVariants();
          setAbc(typeof settings.abc === 'string' ? settings.abc : '');
          setScoreOpening(settings.abc_continue === true);
          setScoreCover(typeof settings.cover_of === 'string' && settings.cover_of
            ? song.derived?.fromTitle ? { title: song.derived.fromTitle } : { songId: settings.cover_of } : null);
          setCot(settings.cot === 'off' || settings.cot === 'melody' || settings.cot === 'full' ? settings.cot : '');
          setCodes({ engine: song.ditModel, mode: reuseComplete ? 'complete' : 'prefix',
            value: typeof settings.semantic_tokens === 'string' ? settings.semantic_tokens : '' });
          setCompositionTitle(song.title);
          if (!reuseAudioYue) setSemanticSampling(samplingText(settings.semantic_sampling));
        }
        if (profile === magentaModel) setMagentaOptions(restoreMagentaOptions(settings.magenta));
        if (profile === miDashengModel) setScene(restoreMiDashengPrompt(settings.midasheng));
        if (profile === 'heartmula') setHeartSettings(heartMuLaDraft(settings.heartmula as YueRequest['heartmula']));
        if (profile === 'mulacover') {
          const original = typeof settings.cover_of === 'string' ? settings.cover_of : song.derived?.from ?? '';
          setMulaCoverDraft(previous => previous.original === original ? previous : { original, abc: '' });
        }
        if (profile === 'stable_audio') setStableSettings(stableAudioDraft(settings.stable_audio as YueRequest['stable_audio']));
        if (profile === 'soulx_singer' || profile === 'soulx_singer_svc') setSoulxInputs((settings.soulx as YueRequest['soulx']) ?? { reference_song_id: '' });
        if (profile === 'vevo2') setVevoReferences((settings.vevo2 as YueRequest['vevo2']) ?? { voice_song_id: '' });
        if (profile === hotStepSa3Profile) setHotstepSa3Draft((settings.hotstep_sa3 as YueRequest['hotstep_sa3']) ?? {});
        if (profile === hotStepHeartmulaProfile) setHotstepHeartDraft((settings.hotstep_heartmula as YueRequest['hotstep_heartmula']) ?? {});
        if (song.ditModel === 'hotstep' && !settings.recipe && profile !== hotStepSa3Profile && profile !== hotStepHeartmulaProfile && profile !== hotStepMiniMaxProfile && profile !== hotStepAceProfile && profile !== hotStepYueProfile) setMulaCoverDraft({
          original: typeof settings.cover_of === 'string' ? settings.cover_of : song.derived?.from ?? '',
          abc: typeof settings.abc === 'string' ? settings.abc : '',
        });
        reuseTargets.current.add(JSON.stringify([song.ditModel, profile ?? '']));
        // Subsecond renders get their length from the draft, not the editable performance duration.
        native.restore(song.ditModel, profile ?? '', reuseAudioYue ? { ...settings, semantic_tokens: undefined } : settings);
        if (profile) pair.select();
      } else {
        setPlanFollowTags(false);
        const model = typeof settings.model === 'string' ? settings.model : '';
        changeMusicModel(model);
        if (model) {
          const options = (settings.request as Partial<YueRequest> | undefined)?.openrouter;
          const draft = Object.fromEntries(openRouterMusicParameters.flatMap(key =>
            typeof options?.[key] === 'number' ? [[key, String(options[key])]] : []));
          setMusicParameterDrafts(previous => ({ ...previous, [model]: draft }));
        }
      }
      setStyle(song.style ?? '');
      setLyrics(song.lyrics ?? '');
      setName(song.title || '');
      setNameFilled(Boolean(song.title?.trim()));
      setError(null);
      setMode('studio');
      return;
    }
    if (song.ditModel === 'yue2-cpp') pair.select();
    applyRequest({ ...settings, style: song.style ?? settings.style, lyrics: song.lyrics ?? settings.lyrics }, song.title || '', song.derived?.fromTitle, song.ditModel === 'yue2-cpp' ? 'song' : undefined);
    // A song made without LoRA reuses without it, whatever was picked before.
    setAdapters(usesFromSettings(settings));
    setMode('studio');
  }, [initialData, applyRequest, changeMusicModel, clearPendingSelection, native.restore, pair.select, resetScoreVariants, setAbc, setCot]);

  useEffect(() => {
    setCoverPlaying(false);
    setCoverTime(0);
    setCoverDuration(0);
    return () => { if (coverAudio?.startsWith('blob:')) URL.revokeObjectURL(coverAudio); };
  }, [coverAudio]);

  // A request from another page is applied once, by its id: the form's effects
  // run again each time it is shown, and must not repeat what they already did.
  const appliedRequest = useRef<number | null>(null);
  const [pendingLyrics, setPendingLyrics] = useState<{ text: string; origin?: ScoreOrigin } | null>(null);
  const lyricsProfileMissing = nativeOnDemand && !native.profile;
  const lyricsProfilePending = lyricsProfileMissing && (native.loading || native.error);
  useEffect(() => {
    if (!request || appliedRequest.current === request.id) return;
    // Leave the current score and its draft revision intact until MidiEditor confirms close.
    if (request.kind === 'score' && request.edit && editingScore) return;
    if (request.kind === 'lyrics' && lyricsProfilePending) return;
    appliedRequest.current = request.id;
    if (request.kind !== 'cross-model-cover') setCrossCover(null);
    if (request.kind === 'lyrics') {
      const onlyTagsOrBlank = /^\s*(?:\[[^\[\]\r\n]+\]\s*)*$/.test(lyrics);
      if (lyricsProfileMissing || !hasLyricsField || onlyTagsOrBlank) applyIncomingLyrics(request.text);
      else setPendingLyrics({ text: request.text });
      return;
    }
    resetStyleImport();
    setPendingLyrics(null);
    if (request.kind === 'cross-model-cover') {
      cancelCoverRead();
      setCrossCover(request.song);
      setError(null);
      return;
    }
    if (request.kind === 'transcribe') {
      invalidateMelodyPick();
      // a library track to cover: its recording becomes the score, and its own
      // words start the lyric sheet when there is nothing there yet
      const { song, melodyOnly } = request;
      setCoverSource(song.title);
      setCoverSongId(song.id);
      setCoverFile(null);
      setCoverAudio(song.audioUrl ?? null);
      if (song.lyrics?.trim()) setLyrics(current => (current.trim() ? current : song.lyrics));
      setMode('cover');
      if (request.instrumental) {
        if (!yue) chooseRoute('local');
        setArtistReference(null);
        setSemanticTokens('');
        if (song.style?.trim()) setStyle(current => current.trim() ? current : song.style);
        if (!instrumental) void switchInstrumental(true);
        const score = song.generationParams?.abc;
        if (typeof score === 'string' && score.trim()) {
          cancelCoverRead();
          replaceScore(score.trim());
          setScoreCover({ title: song.title });
          setCot('full');
          return;
        }
      }
      void runTranscription({ songId: song.id }, melodyOnly, song.title);
    } else if (request.kind === 'resing') {
      setSkipRecipeVocals(false);
      setInactiveScore(null);
      // the song again with other words: its score and seeds stay, its sung take goes, as the take would
      // sing the old words whatever the lyrics say
      const { song } = request;
      const settings = (song.generationParams ?? {}) as Record<string, unknown>;
      applyRequest({ style: song.style, lyrics: song.lyrics, ...settings }, song.title || '', song.derived?.fromTitle, song.ditModel === 'yue2-cpp' ? 'song' : undefined);
      const source = settings.music_source as YueRequest['music_source'] | undefined;
      if (source?.kind === 'native' && (source.engine === 'hotstep' || managedRecipe(source.engine)) && (settings.recipe as { abc?: boolean })?.abc) {
        native.restore(source.engine, source.model, settings);
        chooseRoute(source.engine);
      } else if (!yue && !packedYue && !recipe?.abc) {
        chooseRoute('local');
      }
      setAdapters(usesFromSettings(settings));
      setSemanticTokens('');
      setMode('studio');
      setResingFrom({ title: song.title, lyrics: song.lyrics ?? '' });
    } else if (request.kind === 'midi') {
      invalidateMelodyPick();
      // a track made or edited in the MIDI editor: its MIDI becomes the score,
      // through the MIDI import, where the voice's part is chosen
      if (!yue) chooseRoute('local');
      const { song } = request;
      setCoverSource(song.title);
      setCoverSongId(song.id);
      setCoverFile(null);
      setCoverAudio(song.audioUrl ?? null);
      if (song.lyrics?.trim()) setLyrics(current => (current.trim() ? current : song.lyrics));
      setMode('cover');
      setError(null);
      const signal = beginCoverRead();
      trackMidiBase64(song.id)
        .then(data => { if (!signal.aborted) setMidiCover({ name: `${song.title}.mid`, data }); })
        .catch(reason => { if (!signal.aborted) setError(failText.songMidi, reason); });
    } else {
      cancelCoverRead();
      composeRun.current?.abort();
      // a score from elsewhere: a transcribed library track, an edited plan
      setAbc(request.abc.trimEnd());
      resetScoreVariants();
      setScoreOpening(false);
      setScoreCover(null);
      if (request.cot) setCot(request.cot);
      if (request.lyrics) setLyrics(current => (current.trim() ? current : request.lyrics ?? ''));
      if (request.title && !nameNow.current.trim()) { setName(request.title); setNameFilled(true); }
      setSemanticTokens('');
      setMode('studio');
      if (request.edit) {
        if (!yue && !recipe?.abc && !packedYue) chooseRoute('local');
        openScoreEditor();
      }
    }
    // The request uses the form state and actions from the render that received it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, lyricsProfilePending, lyricsProfileMissing, editingScore]);

  const clearDraft = () => {
    setCrossCover(null);
    cancelCoverRead();
    composeRun.current?.abort();
    promptRead.current += 1;
    setStyleFileInvalid(false);
    setFileProblem(null);
    setResingFrom(null);
    typeName('');
    reuseTargets.current = null;
    setSkipRecipeVocals(false);
    setInactiveScore(null);
    setStyle(''); setLyrics(''); setAbc(''); setCot('');
    setPlanFollowTags(false);
    setScoreOpening(false);
    setScoreCover(null);
    setMagentaOptions({});
    setSoulxInputs({ reference_song_id: '' });
    resetScoreVariants();
    setError(null);
  };

  const reset = () => {
    clearDraft();
    instrumentalChange.current = null;
    resetParameters(true);
    setCoverPrompt('');
    setAdapters([]);
  };

  const resetCreation = () => {
    setArtistReference(null);
    clearDraft();
    setTakeChoiceOpen(false);
    if (nativeEngine) native.resetSettings();
    if (audioCppYue) {
      setAudioAbcSampling(emptySampling());
      setAudioSemanticSampling(emptySampling());
    }
    setCodes(undefined);
    if (!yue) return;

    instrumentalRun.current += 1;
    instrumentalChange.current = null;
    setInstrumental(false);
    setInstrumentalLoraLoading(false);
    setInstrumentalAdapterPrepared(false);
    setCoverPrompt('');
    setAdapters([]);
    setFadeIn(''); setFadeOut('');
    setCoverSource(''); setCoverSongId(null); setCoverAudio(null); setCoverFile(null);
    setCoverPlaying(false); setCoverTime(0); setCoverDuration(0); setCoverMelodyOnly(true);
    if (audioFile.current) audioFile.current.value = '';
    setAssistInstruction(''); setWriterLanguage(''); setWriterLines(''); setWriterExtra('');
    setScoreInstruction(''); setScorePitchOnly(false); setPlanCount(1);
    setBedBpm('100'); setBedKey('C'); setBedMeter('4/4'); setBedWritten(null);
    resetParameters();
  };

  /** A new prompt keeps the user's length, file format and lyric timing. */
  const resetParameters = (keepChoices = false) => {
    if (!keepChoices) {
      chooseDuration(String(DEFAULT_DURATION_SECONDS));
      chooseFormat('flac');
      setLyricTiming(true);
    }
    setLmBatch(''); setSynthBatch(''); setSteps(''); setSolver(''); setCfgScale('');
    setRandomizeSeed(true); setLmSeed(''); setSeed(''); setSemanticTokens('');
    setAbcSampling(emptySampling()); setSemanticSampling(emptySampling()); setHarmony(emptyHarmony());
    setMp3Bitrate('320');
    setTranspose('0'); setVocalsOnly(false); setRealaudio('auto');
    setBackingSongId('');
  };

  const loadExample = (id?: string) => {
    resetStyleImport();
    const example = (id && EXAMPLES.find(entry => entry.id === id)) || randomExample();
    applyRequest({ style: example.style, lyrics: example.lyrics, cot: example.cot, abc: example.abc }, example.title);
    setExamplesOpen(false);
  };

  // A saved prompt keeps the seeds only when they were pinned: with the random
  // switch on, the file stays a prompt rather than one particular take.
  const buildRequest = (forFile = false): YueRequest => {
    const request: YueRequest = {
      style: finishedStyle(style),
      lyrics: lyrics.replace(/\r\n?/g, '\n').trim(),
      output_format: format,
    };
    if (instrumental) request.instrumental_only = true;
    if (!forFile) request.music_source = { kind: 'local' };
    if (!forFile && yue && artistReference) request.artist_reference = artistReference;
    if (abc.trim() && effectiveCot !== 'off') request.abc = abc.trim();
    if (abc.trim() && effectiveCot !== 'off' && !semanticTokens.trim() && Number(transpose) !== 0) request.transpose = Number(transpose);
    if (yue && !lyricTiming) request.lyric_timing = false;
    if (companionSupported && realaudio !== 'auto') request.companion_scale = realaudio === 'on' ? 1 : 0;
    if (vocalsOnly) request.vocals_only = true;
    const fadeInValue = numberOrUndefined(fadeIn);
    if (fadeInValue !== undefined && fadeInValue > 0) request.fade_in = fadeInValue;
    const fadeOutValue = numberOrUndefined(fadeOut);
    if (fadeOutValue !== undefined && fadeOutValue > 0) request.fade_out = fadeOutValue;
    if (cot) request.cot = cot;
    const durationValue = numberOrUndefined(duration);
    if (durationValue !== undefined) request.duration_seconds = Math.min(Math.max(durationValue, 1), MAX_DURATION_SECONDS);
    // Keep the submitted count, slider and displayed total in agreement, even
    // when the configured maximum changes or an imported prompt is out of range.
    if (lmBatch.trim()) request.lm_batch_size = generationCount(lmBatch, maxBatch);
    if (synthBatch.trim()) request.synth_batch_size = generationCount(synthBatch, 9);
    const stepsValue = numberOrUndefined(steps);
    if (stepsValue !== undefined) request.steps = stepsValue;
    if (solver) request.solver = solver;
    const cfgValue = numberOrUndefined(cfgScale);
    if (cfgValue !== undefined) request.cfg_scale = cfgValue;
    // Seeds are drawn here, within 32 bits, so the stored request replays the
    // exact track: the engine's own random draw is 64-bit and does not survive
    // a JavaScript number.
    const randomSeed = () => Math.floor(Math.random() * 0x100000000);
    const lmSeedValue = randomizeSeed ? undefined : pinnedGenerationSeed(lmSeed);
    const seedValue = randomizeSeed ? undefined : pinnedGenerationSeed(seed);
    if (!forFile || lmSeedValue !== undefined) request.lm_seed = lmSeedValue ?? randomSeed();
    if (!forFile || seedValue !== undefined) request.seed = seedValue ?? randomSeed();
    if (semanticTokens.trim()) request.semantic_tokens = semanticTokens.trim();
    if (!forFile && mode === 'cover' && coverSongId && request.abc) request.cover_of = coverSongId;
    if (musicEngine === 'local' && mode !== 'cover' && backingSongId) request.backing_song_id = backingSongId;
    const abcPreset = samplingFrom(abcSampling);
    if (abcPreset) request.abc_sampling = abcPreset;
    const semanticPreset = samplingFrom(semanticSampling);
    if (semanticPreset) request.semantic_sampling = semanticPreset;
    const harmonyValue = harmonyFrom(harmony, lyrics);
    if (harmonyValue) request.harmony = harmonyValue;
    const bitrate = numberOrUndefined(mp3Bitrate);
    if (bitrate !== undefined && format === 'mp3') request.mp3_bitrate = bitrate;
    if (name.trim()) request.title = name.trim();
    if (coverPrompt.trim()) request.cover_prompt = coverPrompt.trim();
    if (adapters.length > 0) request.adapters = adapters.filter(row => !row.disabled).map(({ id, scales }) => ({ id, scales }));
    if (!forFile && chosenPlaylist) request.playlist_id = chosenPlaylist;
    return request;
  };

  const download = (filename: string, text: string, type: string) => void saveFile(filename, { blob: new Blob([text], { type }) });

  const safeName = () => (name.trim() || 'request').replace(/[\\/:*?"<>|]/g, '');

  const savePrompt = (format: RequestFileFormat) => {
    setSaveMenuOpen(false);
    if (seedProblem) { setError(seedProblem); return; }
    download(`${safeName()}.${format}`, serializeRequest(buildRequest(true), format), format === 'json' ? 'application/json' : 'application/x-yaml');
  };

  const openPrompt = async (file: File) => {
    const read = ++promptRead.current;
    try {
      const text = await file.text();
      if (read !== promptRead.current) return;
      const parsed = parseRequestFile(file.name, text);
      applyRequest(parsed, requestFileTitle(file.name, parsed), undefined, 'file');
      setStyleFileInvalid(false);
      setFileProblem(null);
      setError(null);
    } catch {
      if (read !== promptRead.current) return;
      setFileProblem({ field: 'prompt', text: t('promptFileInvalid') });
    }
  };

  const openStyle = async (file: File) => {
    const read = ++promptRead.current;
    pendingStyleRead.current = read;
    const current = () => read === promptRead.current && read === pendingStyleRead.current;
    try {
      const text = await file.text();
      if (!current()) return;
      const { style } = parseRequestFile(file.name, text);
      const value = typeof style === 'string' && finishedStyle(style);
      if (!value) {
        setStyleFileInvalid(true);
        return;
      }
      setStyle(value);
      setStyleFileInvalid(false);
    } catch {
      if (current()) setStyleFileInvalid(true);
    }
  };

  const openScore = async (file: File) => {
    if (scoreEditsDisabled || scoreDisabled) return;
    const signal = beginCoverRead();
    try {
      const text = await file.text();
      if (signal.aborted) return;
      if (!/^[ \t]*K:[ \t]*\S/m.test(text)) throw new Error(tt('scoreFileInvalid'));
      setFileProblem(current => current?.field === 'score' ? null : current);
      replaceScore(text.trimEnd());
      setScoreOrigin({});
    } catch (reason) {
      if (!signal.aborted) setFileProblem({ field: 'score', text: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const openMelodySource = (source: MelodySource) => {
    if (scoreDisabled || scoreEditsDisabled) return;
    cancelCoverRead();
    invalidateMelodyPick();
    setMelodySource(source === 'mic' || source === 'track' ? source : null);
    setMelodyProblem(null);
    setCompositionStopped(false);
    setBedOpen(source === 'bed');
    setBedProblem(null);
    setBedWritten(null);
    if (source !== 'abc') setFileProblem(current => current?.field === 'score' ? null : current);
    if (source === 'abc') scoreFile.current?.click();
    if (source === 'midi') midiScoreFile.current?.click();
  };

  const readMelody = async (pick: SoundPick, melodyOnly = effectiveCot === 'melody') => {
    if (!transcriberReady || scoreEditsDisabled || scoreDisabled) return;
    const signal = beginCoverRead();
    setMelodyProblem(null);
    setMelodyReading(true);
    try {
      const duration = pick.seconds ?? pick.song?.durationSeconds;
      if (duration !== undefined && duration > SCORE_AUDIO_MINUTES * 60) {
        setMelodyProblem({ text: tt('scoreBadAudio').replace('{minutes}', String(SCORE_AUDIO_MINUTES)) });
        return;
      }
      const score = await transcribe({ songId: pick.songId }, melodyOnly, signal);
      if (signal.aborted) return;
      replaceScore(score.trimEnd());
      setScoreOrigin({ words: pick.origin === 'library' ? pick.song?.lyrics?.trim() || undefined : undefined });
      setMelodySource(null);
    } catch (reason) {
      if (signal.aborted) return;
      const detail = reason instanceof Error ? reason.message : String(reason);
      setMelodyProblem(detail === 'score.interrupted'
        ? { text: tt('scoreRecognitionStopped'), retryMelodyOnly: melodyOnly }
        : { text: failText.transcribe, detail });
    } finally {
      if (!signal.aborted) setMelodyReading(false);
    }
  };

  // Create lives in a React Activity: a failure read while it was hidden unfolds its card when it is shown again
  const unfoldedFor = useRef<typeof fileProblem>(null);
  useEffect(() => {
    if (!fileProblem || unfoldedFor.current === fileProblem) return;
    unfoldedFor.current = fileProblem;
    window.dispatchEvent(new CustomEvent('yue:unfold-card', { detail: fileProblem.field === 'prompt' ? 'style' : 'score' }));
  }, [fileProblem]);

  const lyricsAltCodeHandlers = {
    onKeyDown(event) {
      if (lyricsBox.current === event.currentTarget && !event.nativeEvent.isComposing && (
        /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(event.key)
        || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
      )) {
        placedLyricsCaret.current = event.currentTarget;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) {
        lyricsAltDigits.current = null;
        return;
      }
      if (event.repeat) return;
      if (event.key === 'Alt') {
        lyricsAltDigits.current = '';
        return;
      }
      const digits = lyricsAltDigits.current;
      if (digits === null) return;
      const digit = /^Numpad([0-9])$/.exec(event.code)?.[1];
      const next = `${digits}${digit}`;
      lyricsAltDigits.current = digit && STRESS_ALT_CODE.startsWith(next) ? next : null;
    },
    onKeyUp(event) {
      if (event.key !== 'Alt') return;
      const digits = lyricsAltDigits.current;
      lyricsAltDigits.current = null;
      if (digits !== STRESS_ALT_CODE) return;

      // Windows decimal Alt codes use a legacy code page, not Unicode code points.
      event.preventDefault();
      const box = event.currentTarget;
      const { scrollTop } = box;
      // The native edit preserves undo history and fires input for the controlled textarea.
      const inserted = flushSync(() => box.ownerDocument.execCommand('insertText', false, '\u0301'));
      if (!inserted) setError(createLocale.createStressMarkFailed);
      box.scrollTop = scrollTop;
    },
    onBlur() { lyricsAltDigits.current = null; },
  } satisfies React.TextareaHTMLAttributes<HTMLTextAreaElement>;

  const verseTag = useMemo(() => nextVerseTag(lyrics), [lyrics]);
  const insertTag = (tag: string) => {
    const box = lyricsBox.current;
    if (!box) return;
    const { scrollTop } = box;
    let at = placedLyricsCaret.current === box ? box.selectionStart : lyrics.length;
    // a tag never splits a word: inside one it goes before the word
    while (at > 0 && WORD_CHARACTER.test(lyrics[at - 1]) && WORD_CHARACTER.test(lyrics[at] ?? '')) at -= 1;
    // nor goes inside a tag that is already there: it goes before that tag
    const open = at > 0 ? lyrics.lastIndexOf('[', at - 1) : -1;
    if (open >= 0 && !/[\]\n]/.test(lyrics.slice(open, at))) {
      const close = lyrics.indexOf(']', at);
      if (close >= 0 && !lyrics.slice(at, close).includes('\n')) at = open;
    }
    const before = lyrics.slice(0, at);
    const after = lyrics.slice(at);
    const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
    flushSync(() => setLyrics(`${before}${prefix}${tag}\n${after}`));
    const caret = before.length + prefix.length + tag.length + 1;
    box.focus({ preventScroll: true });
    box.setSelectionRange(caret, caret);
    box.scrollTop = scrollTop;
  };

  /** Reads a recording into a score with SheetSage2, for a cover. */
  const runTranscription = async (source: { file?: File; songId?: string }, melodyOnly: boolean, name: string) => {
    setError(null);
    const signal = beginCoverRead();
    setTranscribing(name);
    try {
      const score = await transcribe(source, melodyOnly, signal);
      if (signal.aborted) return;
      composeRun.current?.abort();
      cancelQueuedComposition();
      setCompositionStopped(false);
      replaceScore(score.trimEnd());
      setScoreCover({ title: name });
      // The model card: covers take a melody-only score in melody mode.
      setCot(melodyOnly ? 'melody' : 'full');
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof Error && reason.message === 'score.interrupted') setCoverRetry({ source, melodyOnly, name });
      else setError(failText.transcribe, reason);
    } finally {
      if (!signal.aborted) setTranscribing(null);
    }
  };

  // Reuse a saved score first. Only switch engines after a transcription succeeds.
  const prepareCrossCover = async (target: 'ace' | 'yue' | 'mula' | RecipeRoute) => {
    const song = crossCover;
    if (!song || queueBusy || transcribing) return;
    setError(null);
    const signal = beginCoverRead();
    setTranscribing(song.title);
    try {
      const needsScore = target === 'yue' || typeof target === 'object';
      const saved = song.generationParams?.abc;
      const score = needsScore ? (typeof saved === 'string' && saved.trim()
        ? saved.trim() : (await transcribe({ songId: song.id }, false, signal)).trim()) : '';
      if (signal.aborted) return;
      if (needsScore && !score) throw new Error(tt('scoreEmptyTitle'));
      const seconds = song.durationSeconds;
      setStyle(song.style);
      setLyrics(song.lyrics ?? '');
      setName(song.title);
      setNameFilled(true);
      setArtistReference(null);
      setSemanticTokens('');
      setScoreOpening(false);
      setScoreCover(null);
      setAceTask(newAceTask);
      setMulaCoverDraft({ original: '', abc: '' });
      setMode('studio');
      if (typeof target === 'object') {
        const profile = preferredVariant(target, target.key === recipeRoute?.key ? native.selectedId : undefined);
        setInactiveScore(null);
        setSkipRecipeVocals(false);
        replaceScore(score);
        setScoreCover({ songId: song.id });
        native.restore(target.engine, profile.id, {
          ...(seconds && seconds >= profile.recipe.min_seconds && seconds <= profile.recipe.max_seconds
            ? { duration_seconds: Math.round(seconds) } : {}),
        });
        chooseRoute(target.engine);
      } else if (target === 'ace') {
        setAceTask({ ...newAceTask, task: 'cover', source: song.id });
        chooseRoute('acestep-cpp');
      } else if (target === 'mula') {
        setMulaCoverDraft({ original: song.id, abc: '' });
        native.select('mulacover', 'audio.cpp');
        chooseRoute('audio.cpp');
      } else {
        setCoverSource(song.title);
        setCoverSongId(song.id);
        setCoverAudio(song.audioUrl ?? null);
        setCoverFile(null);
        replaceScore(score);
        setScoreCover({ title: song.title });
        setCot('full');
        setMode('cover');
        if (seconds && seconds > 0) setDuration(durationAfterLoad(seconds, keptCreateDuration(), MAX_DURATION_SECONDS));
        chooseRoute('local');
      }
      setCrossCover(null);
    } catch (reason) {
      if (!signal.aborted) setError(failText.transcribe, reason);
    } finally {
      if (!signal.aborted) setTranscribing(null);
    }
  };

  /** A library track to cover, chosen in the form: its recording becomes the score, as the song menu's cover does. */
  const coverFromSong = (songId: string, title: string, words?: string) => {
    setCoverSource(title);
    setCoverSongId(songId);
    setCoverFile(null);
    setCoverAudio(apiUrl(`/v1/library/media/${encodeURIComponent(songId)}`));
    if (words?.trim()) setLyrics(current => (current.trim() ? current : words));
    void runTranscription({ songId }, coverMelodyOnly, title);
  };

  const readCoverRecording = (file: File) => {
    setCoverSource(file.name);
    setCoverSongId(null);
    setCoverFile(file);
    setCoverAudio(URL.createObjectURL(file));
    void runTranscription({ file }, coverMelodyOnly, file.name);
  };

  /** The score the model writes from the form's style and lyrics, nothing sung. */
  const writeScoreAlone = (signal: AbortSignal, opening?: string) => {
    if (!ready) throw new Error(unavailableHint);
    if (!style.trim() && !lyrics.trim()) throw new Error(tt('styleOrLyricsRequired'));
    const pinned = randomizeSeed ? undefined : pinnedGenerationSeed(lmSeed);
    return composeScore({
      durationSeconds: numberOrUndefined(duration),
      style: finishedStyle(style),
      lyrics: lyrics.replace(/\r\n?/g, '\n').trim(),
      cot: effectiveCot,
      lmSeed: pinned,
      abcSampling: samplingFrom(abcSampling),
      harmony: harmonyFrom(harmony, lyrics),
      opening,
    }, signal);
  };

  /** Writes the score alone, so it can be read and edited before a song is sung from it. */
  const runComposition = async (extend = false, fromQueue = false, count?: number) => {
    if (invalidLmSeed) { setError(seedProblem); return; }
    if (composeRun.current || compositionLocked || bedBusy || melodyReading || assisting === 'score'
      || scoreDisabled || (!fromQueue && waitingToCompose) || (extend && (continueUnavailable || !hasScore))) return;
    if (!ready) { setError(unavailableHint); return; }
    if (!style.trim() && !lyrics.trim()) { setFieldIssue('style'); goToField('style'); return; }
    setCompositionStopped(false);
    if (queueBusy && !fromQueue) {
      queuedVariantCount.current = count;
      queuedScoreComposition.current = () => {
        setWaitingToCompose(null);
        void runComposition(extend, true, queuedVariantCount.current);
      };
      setWaitingToCompose(extend ? 'extend' : 'compose');
      return;
    }
    cancelCoverRead();
    setError(null);
    setComposing(true);
    const controller = new AbortController();
    composeRun.current = controller;
    try {
      if (extend) {
        const completed = await writeScoreAlone(controller.signal, abc);
        if (controller.signal.aborted) return;
        replaceScore(completed, true);
        setScoreOpening(false);
      } else {
        const pinned = randomizeSeed ? undefined : pinnedGenerationSeed(lmSeed);
        const choices = await composePlans({
          durationSeconds: numberOrUndefined(duration),
          style: finishedStyle(style), lyrics: lyrics.replace(/\r\n?/g, '\n').trim(), cot: effectiveCot,
          lmSeed: pinned, abcSampling: samplingFrom(abcSampling), harmony: harmonyFrom(harmony, lyrics), count: count ?? variantCount,
        }, controller.signal);
        if (controller.signal.aborted) return;
        if (!choices.length) {
          setError(createLocale.scoreNoVariants);
          return;
        }
        const earlier = hasScore || plans.length
          ? [{ ...plans[selectedPlan], abc, opening: scoreOpening, cover: scoreCover, origin: scoreOrigin }, ...plans.filter((_, index) => index !== selectedPlan)]
          : [];
        setPlans([...earlier, ...choices]);
        setScoreUndo(null);
        setSelectedPlan(earlier.length);
        setAbc(choices[0].abc);
        setScoreOpening(false);
        setScoreCover(null);
        setScoreOrigin(null);
        setEditingEmptyAbc(false);
      }
    } catch (reason) {
      if (!controller.signal.aborted && !(reason instanceof DOMException && reason.name === 'AbortError')) {
        const noVariants = reason instanceof Error && reason.message === 'The composition returned no plans';
        setError(noVariants ? createLocale.scoreNoVariants : failText.compose, reason);
      }
    } finally {
      composeRun.current = null;
      setComposing(false);
    }
  };
  useLayoutEffect(() => {
    if (!waitingToCompose || !queuedScoreComposition.current) return;
    queuedScoreComposition.current = () => {
      setWaitingToCompose(null);
      void runComposition(waitingToCompose === 'extend', true, queuedVariantCount.current);
    };
  });

  const stopComposition = () => {
    if (!composing && !waitingToCompose) return;
    composeRun.current?.abort();
    cancelQueuedComposition();
    setCompositionStopped(true);
  };

  // Without an assistant the wands open its settings: hidden, they left no
  // sign that the studio can write a style or lyrics at all.
  const openAssistantSetup = () => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models:assistant' }));

  const assistRun = useRef<AbortController | null>(null);
  const stopAssistant = () => {
    assistRun.current?.abort();
    assistRun.current = null;
    setAssisting(null);
    setAssistStage(null);
    setAssistDraft('');
  };

  const askAssistant = async (target: 'all' | 'lyrics' | 'style' | 'score') => {
    if (!assistantReady || assisting || (target === 'score' && scoreEditsDisabled)) return;
    if (target === 'score') cancelCoverRead();
    const run = new AbortController();
    assistRun.current = run;
    setAssisting(target);
    setError(null);
    // An idea in the simple mode is a new song: nothing left in the form from
    // the last one - its words, its sound, its score - is carried into it.
    const freshSong = mode === 'simple' && target === 'all';
    const pitchOnly = target === 'score' && scorePitchOnly;
    const revisionInstruction = pitchOnly
      ? scoreInstruction.trim() + '\nReturn the full ABC. Change only note letters and accidentals. Preserve octave marks, rests, durations, voices, fields, lyrics, barlines, whitespace and line breaks exactly.'
      : scoreInstruction.trim();
    if (freshSong) {
      composeRun.current?.abort();
      setAbc('');
      setSemanticTokens('');
      setScoreOpening(false);
      setScoreCover(null);
      resetScoreVariants();
    }
    try {
      const lyricsLangName = LYRIC_LANGUAGES.find(lang => lang.code === writerLanguage)?.name ?? '';
      const payload = JSON.stringify({
        target,
        description: freshSong ? '' : name.trim(),
        instruction: target === 'score' ? revisionInstruction : freshSong ? writerInstruction(assistInstruction, lyricsLangName, writerLines, writerExtra) : assistInstruction.trim(),
        lyrics: freshSong ? '' : lyrics.trim(),
        style: freshSong ? '' : finishedStyle(style),
        abc: freshSong ? '' : pitchOnly ? abc : abc.trim(),
        duration_seconds: numberOrUndefined(duration) ?? 120,
        // the chosen text language, or the UI locale as the fallback (#198)
        locale: writerLanguage || language,
      });
      setAssistStage('preparing');
      setAssistDraft('');
      let streamed = '';
      const live = await fetch('/v1/assistant/write/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: run.signal,
      });
      if (assistRun.current !== run) return;
      if (!live.ok || !live.body) {
        const refused = await live.json().catch(() => null);
        throw new Error(refused?.error || String(live.status));
      }
      let body: Record<string, unknown> | null = null;
      {
        const reader = live.body.getReader();
        const decoder = new TextDecoder();
        let carry = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (assistRun.current !== run) return;
          if (done) break;
          carry += decoder.decode(value, { stream: true });
          let split = carry.indexOf('\n\n');
          while (split !== -1) {
            const frame = carry.slice(0, split).trim();
            carry = carry.slice(split + 2);
            split = carry.indexOf('\n\n');
            if (!frame.startsWith('data:')) continue;
            let event: { stage?: string; delta?: string; text?: string; error?: string; model?: string; draft?: Record<string, unknown> };
            try {
              event = JSON.parse(frame.slice(5).trim());
            } catch {
              continue;
            }
            if (event.error) throw new Error(event.error);
            if (event.stage) setAssistStage(event.stage);
            if (event.draft) body = event.draft;
            if (event.model) setAssistModel(event.model);
            if (event.delta) {
              streamed += event.delta;
              setAssistDraft(streamed);
            }
          }
        }
      }
      if (run.signal.aborted) return;
      if (!body) {
        setError(t('assistantNoAnswer'));
        return;
      }
      if (pitchOnly) {
        if (compositionLocked || scoreVersionRef.current.abc !== abc || scoreVersionRef.current.abcUpdatedAt !== abcUpdatedAt
            || typeof body.abc !== 'string' || !isPitchOnlyRevision(abc, body.abc)) {
          setError(tt('scorePitchRejected'));
          return;
        }
        editScore(body.abc);
        return;
      }
      if (typeof body?.lyrics === 'string') setLyrics(body.lyrics);
      if (typeof body?.style === 'string') setStyle(body.style);
      if (typeof body?.abc === 'string' && !compositionLocked) editScore(body.abc.trimEnd());
      if (typeof body?.title === 'string' && body.title.trim() && target !== 'score') { setName(body.title.trim()); setNameFilled(true); }
      if (typeof body?.cover_prompt === 'string' && body.cover_prompt.trim()) setCoverPrompt(body.cover_prompt.trim());
      if (typeof body?.duration_seconds === 'number' && body.duration_seconds >= 10 && target === 'all') {
        setDuration(durationAfterLoad(body.duration_seconds, keptCreateDuration(), MAX_DURATION_SECONDS));
      }
    } catch (reason) {
      const cancelled = reason instanceof DOMException && reason.name === 'AbortError';
      if (assistRun.current === run && !cancelled) setAssistantFailure(reason);
    } finally {
      if (assistRun.current === run) {
        assistRun.current = null;
        setAssisting(null);
        setAssistStage(null);
        setAssistDraft('');
      }
    }
  };

  // Tags the lyrics already in the form: the assistant marks where each
  // section starts, the words stay exactly as written.
  const layOutLyrics = async () => {
    if (!assistantReady || assisting || !lyrics.trim()) return;
    const run = new AbortController();
    assistRun.current = run;
    setAssisting('sections');
    setError(null);
    try {
      const response = await fetch('/v1/assistant/sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lyrics }),
        signal: run.signal,
      });
      const body = await response.json().catch(() => null);
      if (assistRun.current !== run) return;
      if (!response.ok || typeof body?.lyrics !== 'string') throw new Error(body?.error || String(response.status));
      setLyrics(body.lyrics);
    } catch (reason) {
      const cancelled = reason instanceof DOMException && reason.name === 'AbortError';
      if (assistRun.current === run && !cancelled) setAssistantFailure(reason);
    } finally {
      if (assistRun.current === run) {
        assistRun.current = null;
        setAssisting(null);
      }
    }
  };

  // A cover of a recording that came without a style: MOSS-Music hears the
  // source and the style is written from that.
  const [hearingLyrics, setHearingLyrics] = useState(false);
  const [confirmHearLyrics, setConfirmHearLyrics] = useState(false);
  const recognitionRun = useRef<symbol | null>(null);
  // the words taken from the source's full mix say so beside the button until another source is chosen
  const [heardFromMix, setHeardFromMix] = useState(false);
  React.useLayoutEffect(() => {
    setHearingLyrics(false);
    setConfirmHearLyrics(false);
    return () => { recognitionRun.current = null; };
  }, [coverSongId, coverFile, lyrics, mode, musicEngine]);
  React.useLayoutEffect(() => { setHeardFromMix(false); }, [coverSongId, coverFile, mode, musicEngine]);
  /** The karaoke recogniser hears what the cover's source sings; the lyrics take it, to be edited. */
  const hearLyrics = async () => {
    if ((!coverSongId && !coverFile) || recognitionRun.current) return;
    const run = Symbol();
    recognitionRun.current = run;
    setHearingLyrics(true);
    setError(null);
    try {
      const heard = await recogniseLyricsFrom(coverSongId ? { songId: coverSongId } : { file: coverFile! });
      if (recognitionRun.current === run) {
        setLyrics(heard.text);
        setHeardFromMix(heard.source === 'mix');
      }
    } catch (reason) {
      if (recognitionRun.current !== run) return;
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(karaokeReason(t, message) ?? failText.hearLyrics, message);
    } finally {
      if (recognitionRun.current === run) {
        recognitionRun.current = null;
        setHearingLyrics(false);
      }
    }
  };

  const [describing, setDescribing] = useState(false);
  const [describeQuality, setDescribeQuality] = useState<'fast' | 'detailed'>('fast');
  const [installingFastMoss, setInstallingFastMoss] = useState(false);
  const [describeRuntimeVersion, setDescribeRuntimeVersion] = useState(0);
  const [describeElapsed, setDescribeElapsed] = useState(0);
  const [describeRuntime, setDescribeRuntime] = useState<{
    device: 'GPU' | 'CPU';
    seconds: number;
    reason: string;
    model: string;
    quality: 'fast' | 'detailed';
    fast_model_installed: boolean;
    installed: boolean;
    gpu_name: string | null;
    driver_major: number | null;
  } | null>(null);
  useEffect(() => {
    if (mode !== 'cover' || (!coverSongId && !coverFile)) {
      setDescribeRuntime(null);
      return;
    }
    const controller = new AbortController();
    void fetch(`/v1/describe-style/runtime?quality=${describeQuality}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(runtime => { if (!controller.signal.aborted && typeof runtime?.model === 'string') setDescribeRuntime(runtime); })
      .catch(() => { if (!controller.signal.aborted) setDescribeRuntime(null); });
    return () => controller.abort();
  }, [mode, coverSongId, coverFile, describeQuality, describeRuntimeVersion]);
  const installFastMoss = async () => {
    setInstallingFastMoss(true);
    setError(null);
    try {
      const response = await fetch('/v1/describe-style/fast-model', { method: 'POST' });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || `HTTP ${response.status}`);
      setDescribeRuntimeVersion(version => version + 1);
    } catch (reason) {
      setError(failText.describeByEar, reason);
    } finally {
      setInstallingFastMoss(false);
    }
  };
  useEffect(() => {
    if (!describing) return;
    const started = Date.now();
    const timer = window.setInterval(() => setDescribeElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [describing]);
  const descriptionRun = useRef<{ controller: AbortController; deadline: number } | null>(null);
  const cancelDescription = () => {
    const run = descriptionRun.current;
    if (!run) return;
    descriptionRun.current = null;
    window.clearTimeout(run.deadline);
    run.controller.abort();
  };
  const stopWaiting = () => {
    cancelDescription();
    setDescribing(false);
  };
  React.useLayoutEffect(() => {
    setDescribing(false);
    return cancelDescription;
  }, [coverSongId, coverFile, mode, lyrics, style, describeQuality]);
  const describeByEar = async () => {
    if (descriptionRun.current || (!coverSongId && !coverFile)) return;
    const controller = new AbortController();
    const minutes = describeQuality === 'fast' ? 5 : 8;
    const deadline = window.setTimeout(() => {
      if (descriptionRun.current?.controller !== controller) return;
      stopWaiting();
      setError(failText.describeTimeout.replace('{minutes}', String(minutes)));
    }, minutes * 60_000);
    descriptionRun.current = { controller, deadline };
    setDescribeElapsed(0);
    setDescribing(true);
    setError(null);
    try {
      let response: Response;
      if (coverSongId) {
        response = await fetch(`/v1/library/songs/${encodeURIComponent(coverSongId)}/describe-style?quality=${describeQuality}`, { method: 'POST', signal: controller.signal });
      } else {
        const form = new FormData();
        form.append('audio', coverFile!, coverFile!.name);
        form.append('lyrics', lyrics);
        response = await fetch(`/v1/describe-style?quality=${describeQuality}`, { method: 'POST', body: form, signal: controller.signal });
      }
      if (controller.signal.aborted) return;
      const body = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(body?.error || `HTTP ${response.status}`);
      if (typeof body?.style !== 'string' || !body.style.trim()) {
        setError(failText.describeEmpty, body?.error);
        return;
      }
      setStyle(body.style);
    } catch (reason) {
      if (!controller.signal.aborted) setError(failText.describeByEar, reason);
    } finally {
      if (descriptionRun.current?.controller === controller) {
        window.clearTimeout(deadline);
        descriptionRun.current = null;
        setDescribing(false);
      }
    }
  };

  const [newPlaylistOpen, setNewPlaylistOpen] = useState(false);
  const choosePlaylist = onChoosePlaylist;
  // a playlist deleted elsewhere is no longer offered or sent
  const chosenPlaylist = playlists.some(entry => entry.id === playlistId) ? playlistId : '';
  const chosenPlaylistName = playlists.find(entry => entry.id === chosenPlaylist)?.name;

  // Without stopping: the request as it was when the button was pressed goes
  // again with new seeds whenever the queue runs low, until switched off. A
  // snapshot, so editing the form meanwhile does not change the next songs.
  const [forever, setForever] = useState(false);
  const foreverRequest = useRef<YueRequest | null>(null);
  const cancelPause = useRef<(() => void) | null>(null);
  const [pauseSeconds, setPauseSeconds] = useState<number | null>(null);
  const [pauseMode, setPauseMode] = useState<GenerationPauseMode>('none');
  const [pauseMinutes, setPauseMinutes] = useState(1);
  const [pauseMinimum, setPauseMinimum] = useState(1);
  const [pauseMaximum, setPauseMaximum] = useState(3);
  /** A song has been started in this run of "without stopping", so there is something to repeat. */
  const [foreverStarted, setForeverStarted] = useState(false);
  const pauseText = generationPauseStrings[language];
  const pauseStart = pauseMode === 'fixed' ? pauseMinutes : pauseMinimum;
  const pauseEnd = pauseMode === 'fixed' ? pauseMinutes : pauseMaximum;
  const setPauseRange = (from: number, to: number) => {
    setPauseMinimum(Math.min(from, to));
    setPauseMaximum(Math.max(from, to));
  };
  // the voice of the score becomes rests before anything is sung, so the model plays without singing
  const [instrumental, setInstrumental] = useState(false);
  // the model was trained to sing: the Instrumental LoRA is what keeps it from it, so the switch takes it along
  const [instrumentalLoraLoading, setInstrumentalLoraLoading] = useState(false);
  const [instrumentalAdapterPrepared, setInstrumentalAdapterPrepared] = useState(false);
  // the latest press of the switch: a LoRA download outlives a click, and only the latest press acts on its result
  const instrumentalRun = useRef(0);
  useEffect(() => () => { instrumentalRun.current += 1; }, []);
  // what the switch did to the form's LoRAs, so switching it off undoes that and nothing the user chose
  const instrumentalChange = useRef<{ id: string; added: boolean } | null>(null);
  // the song being sung again with new words, and the sung lines whose syllable counts left the old ones
  const [resingFrom, setResingFrom] = useState<{ title: string; lyrics: string } | null>(null);
  const [syllableChanges, setSyllableChanges] = useState<SyllableChange[]>([]);
  useEffect(() => {
    if (!resingFrom) { setSyllableChanges([]); return; }
    const timer = window.setTimeout(() => {
      void Promise.all([lyricSyllables(resingFrom.lyrics), lyricSyllables(lyrics)])
        .then(([before, after]) => setSyllableChanges(syllableChangesOf(before, after)))
        .catch(reason => setError(failText.syllables, reason));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [resingFrom, lyrics]);
  const switchInstrumental = async (on: boolean) => {
    setInstrumental(on);
    setInstrumentalAdapterPrepared(false);
    const run = ++instrumentalRun.current;
    const latest = () => instrumentalRun.current === run;
    if (!on) {
      setInstrumentalLoraLoading(false);
      const change = instrumentalChange.current;
      instrumentalChange.current = null;
      if (change) {
        setAdapters(current => change.added
          ? current.filter(use => use.id !== change.id)
          : current.map(use => (use.id === change.id ? { ...use, disabled: true } : use)));
      }
      return;
    }
    setInstrumentalLoraLoading(true);
    try {
      const installed = async () => {
        const state = await fetchAdapters();
        return { state, lora: state.installed.find(adapter => adapter.origin.catalog_id === INSTRUMENTAL_LORA && !adapter.error) };
      };
      let { state, lora } = await installed();
      if (!lora) {
        // a download an earlier press started is waited for, not asked for again
        if (!state.installing.includes(INSTRUMENTAL_LORA)) await installCatalogAdapters([INSTRUMENTAL_LORA]);
        for (;;) {
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          if (!latest()) return;
          ({ state, lora } = await installed());
          if (lora) break;
          if (state.download?.error) throw new Error(state.download.error);
          if (!state.installing.includes(INSTRUMENTAL_LORA) && !state.download) throw new Error(tt('instrumentalLoraFailed'));
        }
        window.dispatchEvent(new CustomEvent('yue:adapters-changed'));
      }
      if (!latest()) return;
      const chosen = lora;
      setInstrumentalAdapterPrepared(true);
      setAdapters(current => {
        const present = current.find(use => use.id === chosen.id);
        if (present && !present.disabled) return current;
        instrumentalChange.current = { id: chosen.id, added: !present };
        return present
          ? current.map(use => (use.id === chosen.id ? { ...use, disabled: false } : use))
          : [...current, { id: chosen.id, scales: startingScales(chosen, state.slots) }];
      });
    } catch (reason) {
      if (latest()) setError(failText.instrumentalLora, reason);
    } finally {
      if (latest()) setInstrumentalLoraLoading(false);
    }
  };
  /** Turns "without stopping" off; with a `reason` it was the studio, not the person, and a running mode says why. */
  const stopForever = useCallback((reason?: keyof typeof pauseText.off) => {
    cancelPause.current?.();
    const running = foreverRequest.current !== null;
    foreverRequest.current = null;
    setForever(false);
    setForeverStarted(false);
    if (reason && running) {
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: pauseText.offToast.replace('{reason}', pauseText.off[reason]), type: 'info' } }));
    }
  }, [pauseText]);
  useEffect(() => {
    const cancelled = () => stopForever('cancelled');
    const failed = () => stopForever('failed');
    window.addEventListener('yue:cancel-all', cancelled);
    window.addEventListener('yue:generation-failed', failed);
    return () => {
      window.removeEventListener('yue:cancel-all', cancelled);
      window.removeEventListener('yue:generation-failed', failed);
    };
  }, [stopForever]);
  const stopForeverOnChange = useEffectEvent(() => stopForever('changed'));
  useEffect(() => stopForeverOnChange(), [selectionKey, musicEngine]);
  const currentPairKey = pairKey(pairSource);
  const stopForeverOnPairChange = useEffectEvent(() => {
    const snapshot = foreverRequest.current;
    // The profile catalog can temporarily have no selection while it reloads.
    if (snapshot && currentPairKey && pairKey(snapshot.music_source) !== currentPairKey) stopForever('changed');
  });
  useLayoutEffect(() => stopForeverOnPairChange(), [currentPairKey]);

  const generate = (request: YueRequest) => {
    cancelPause.current?.();
    const snapshot = rvcAfter && chosenRvcVoice && !instrumental
      ? { ...request, rvc_after: { voice_id: rvcVoice, backend: readRvcBackend(), semitone_shift: rvcShift, retrieval_blend: chosenRvcVoice.index_name ? Number(rvcBlendPercent) / 100 : 0 } }
      : request;
    if (forever) {
      foreverRequest.current = { ...snapshot };
      setForeverStarted(true);
    }
    const source = snapshot.music_source?.kind;
    if (onGenerateFlashStream && recipe?.family === 'ace_music' && !offlineAdapter
      && snapshot.parameters?.stream === true && (source === 'native' || source === 'audio_cpp')) {
      onGenerateFlashStream(snapshot);
    } else {
      onGenerate(snapshot);
    }
    if (nameFilled) { setName(''); setNameFilled(false); }
  };
  const repeat = useEffectEvent((snapshot: YueRequest) => {
    if (foreverRequest.current !== snapshot || pairKey(snapshot.music_source) !== currentPairKey || generationPaused || (yue && enginePaused)) return;
    const randomSeed = () => Math.floor(Math.random() * 0x100000000);
    onGenerate({
      ...snapshot,
      seed: randomSeed(),
      ...(snapshot.lm_seed === undefined ? {} : { lm_seed: randomSeed() }),
    });
  });
  const repeatWaitingForIdle = !yue && queueBusy;
  useEffect(() => {
    const snapshot = foreverRequest.current;
    if (!forever || cloud || !modelReady || !snapshot || generationPaused || (yue && enginePaused) || pauseMode !== 'none' || activeJobCount >= 2 || repeatWaitingForIdle) return;
    repeat(snapshot);
  }, [forever, activeJobCount, modelReady, cloud, pauseMode, repeatWaitingForIdle, generationPaused, yue, enginePaused]);

  const nextPause = useEffectEvent(() => generationPauseMs(pauseMode, pauseStart, pauseEnd));
  useEffect(() => {
    const snapshot = foreverRequest.current;
    if (!forever || cloud || !modelReady || !snapshot || generationPaused || (yue && enginePaused) || pauseMode === 'none' || queueBusy) return;
    const wait = nextPause();
    if (wait === null) return;
    const cancel = afterGenerationPause(wait, () => {
      setPauseSeconds(null);
      repeat(snapshot);
    }, setPauseSeconds);
    cancelPause.current = cancel;
    return () => {
      cancel();
      if (cancelPause.current === cancel) cancelPause.current = null;
      setPauseSeconds(null);
    };
  }, [forever, foreverStarted, modelReady, cloud, queueBusy, pauseMode, generationPaused, yue, enginePaused]);

  /** An instrumental: the score - the form's, or one written now - with its voice moved to the
   *  instrument, and the lyrics' section tags without their words, so nothing is left to sing. */
  const createInstrumental = async () => {
    // "No score" is honoured: the song is made from the section tags and the style alone
    if (effectiveCot === 'off') {
      const request = buildRequest();
      request.cot = 'off';
      delete request.abc;
      delete request.semantic_tokens;
      request.lyrics = sectionTagsOnly(lyrics);
      generate(request);
      return;
    }
    setComposing(true);
    const controller = new AbortController();
    composeRun.current = controller;
    try {
      // the instrumental score belongs to this request only: a score written for it is not left in the form for
      // the next song, and a score the person gave stays as they wrote it
      const written = abc.trim() || await writeScoreAlone(controller.signal);
      const instrumentalAbc = await transferInstrumental(written, controller.signal, abc.trim() ? {
        source: { style: finishedStyle(style), lyrics: lyrics.replace(/\r\n?/g, '\n').trim(), cot: effectiveCot },
      } : {
        incompleteMessage: failText.incompleteScore,
        save: draft => {
          // A failed plan is for inspection, never the form's next active variant.
          setInstrumentalDrafts(current => current.some(item => item.abc === draft.abc) ? current : [...current, draft]);
          scoreFoldState[1](false);
        },
      });
      controller.signal.throwIfAborted();
      const request = buildRequest();
      request.abc = instrumentalAbc;
      request.cot = effectiveCot;
      request.lyrics = sectionTagsOnly(lyrics);
      delete request.semantic_tokens;
      generate(request);
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) setError(failText.instrumental, reason);
    } finally {
      composeRun.current = null;
      setComposing(false);
    }
  };

  const variationChoices = Object.entries(samplingPresets.semantic_sampling).filter(([, knobs]) =>
    !presetFields.every(key => numberOrUndefined(semanticSampling[key]) === knobs[key]));
  const canVary = yue && ready && !generationPaused && !enginePaused && !seedProblem && !artistReference && !pair.blocked && !queueBusy && !forever && !composing && !instrumental
    && Boolean(abc.trim()) && effectiveCot !== 'off' && !semanticTokens.trim() && Boolean(style.trim() || lyrics.trim());
  const createVariations = () => {
    if (!canVary) return;
    const base = buildRequest();
    for (const [name, knobs] of variationChoices) {
      const label = yueSamplingStrings[language][name as keyof typeof samplingPresets.semantic_sampling];
      generate({
        ...base, title: base.title ? base.title + ' · ' + label : label,
        abc_continue: false, lm_batch_size: 1, synth_batch_size: 1,
        semantic_sampling: { ...base.semantic_sampling, ...knobs },
      });
    }
  };

  useEffect(() => {
    if (createAfterPlan === null || acePlanning) return;
    setCreateAfterPlan(null);
    if (createAfterPlan === acePlanSelection.current) submit();
  });
  const createText = createButtonStrings[language];
  const effectiveAceDit = aceDit || native.profile?.roles?.dit;
  const aceBaseTask = aceEngine && ['lego', 'extract', 'complete'].includes(aceTask.task);
  /** Why Create cannot start a song now, the one reason shown under the button: what the system lacks first, then
   * what it is waiting for, then a field the person still has to fill. `submit` asks the same function. */
  const createBlock = (): CreateBlock | null => {
    if (crossCover) return { kind: 'wait', text: extra.chooseCover };
    if (yue && generationPaused) return { kind: 'wait', text: t('generationPaused') };
    if (seedProblem) return { kind: 'system', text: seedProblem };
    if (yue && artistReference) {
      const problem = referenceProblem();
      if (problem) return { kind: 'system', ...problem };
      if (mode === 'cover' || abc.trim() || semanticTokens.trim() || backingSongId || instrumental || vocalsOnly || rvcAfter || forever)
        return { kind: 'system', text: extra.artistPrompt };
      if (generationCount(lmBatch, maxBatch) !== 1 || generationCount(synthBatch, 9) !== 1)
        return { kind: 'system', text: extra.artistSingle };
      if (numberOrUndefined(duration) !== undefined && Number(duration) <= artistReference.length_seconds + 5)
        return { kind: 'system', text: extra.artistDuration };
    }
    if (scoreProblemText) return { kind: 'system', text: scoreProblemText, action: { label: tt('scoreGoTo'), run: () => goToField('score') } };
    const system: CreateBlock[] = [];
    const wait: CreateBlock[] = [];
    const field: CreateBlock[] = [];
    const openEngines = onOpenEngines ? { label: `${enginePageStrings[language][0]} ↗`, run: () => onOpenEngines(musicEngine) } : undefined;
    const toModel = nativeCardNeeded ? { label: createText.toModel, run: () => goToField('model') } : openEngines;
    if (pair.blocked) {
      const stage = pair.status?.stage;
      if (pair.error || stage === 'error' || stage === 'needs_install') {
        system.push({ kind: 'system', text: engineErrorText(pair.status?.error_code, language) ?? pairText.error,
          action: pairSource ? { label: pairText.retry, run: pair.select } : undefined });
      } else {
        wait.push({ kind: 'wait', text: pair.matching && pair.busy && stage ? pairText[stage] : pairText.checking_files });
      }
    }
    if (nativeEngine) {
      if (nativeUnloaded) system.push({ kind: 'system', text: engineControl.paused, action: { label: engineControl.resume, run: pair.select } });
      if (!native.ready || !native.profile) system.push({ kind: 'system', text: createText.modelMissing, action: toModel });
      if (mmComponentsPartial) system.push({ kind: 'system', text: createText.mmPartsMissing, action: toModel });
      for (const adapter of enabledNativeAdapters) {
        if (installedNativeAdapters.some(installed => installed.id === adapter.id && !installed.error)) continue;
        const off = () => (aceEngine ? setAceAdapters : setMiniMaxAdapters)(list => list.map(entry => entry.id === adapter.id ? { ...entry, disabled: true } : entry));
        system.push({ kind: 'system', text: createText.loraNotReady(adapter.id),
          action: { label: createText.openLora, run: () => window.dispatchEvent(new CustomEvent('yue:navigate', { detail: 'adapters' })) },
          second: { label: createText.disable, run: off } });
      }
      if (acePlanning) wait.push({ kind: 'wait', text: createText.planning });
      if (recipe) {
        if (!style.trim()) field.push({ kind: 'field', text: recipeText[language].prompt, field: 'style' });
        const invalid = [...invalidControls.map(key => key === 'seed' ? nativeStrings.seed : nativeStrings.duration),
          ...invalidRecipeFields.map(item => fieldLabel(item, language))];
        if (hoppou?.issue) field.push({ kind: 'field', text: flashExtras[language][hoppou.issue], field: 'hoppou-strength' });
        if (continuation?.issue) field.push({ kind: 'field', text: flashExtras[language][continuation.issue], field: continuation.field });
        if (invalid.length) field.push({ kind: 'field', text: createText.checkFields(invalid.join(', ')),
          field: flashDuration && invalidControls.includes('duration_seconds') ? 'flash-duration' : 'parameters' });
      } else if (packedYue) {
        const invalid = [
          ...invalidControls.map(key => key === 'duration_seconds' ? nativeStrings.duration : `CFG · ${t('lyrics')}`),
          ...(codesError ? [tt('semanticTokens')] : []),
          ...invalidPlan.map(key => `${yueSamplingStrings[language].plan}: ${key}`),
          ...invalidPerformance.map(key => `${yueSamplingStrings[language].reading}: ${key}`),
        ];
        if (invalid.length) field.push({ kind: 'field', text: createText.checkFields(invalid.join(', ')), field: 'parameters' });
      } else if (invalidControls.length) field.push({ kind: 'field', text: createText.checkFields(invalidControls.join(', ')), field: 'ace' });
      if (aceBaseTask && !effectiveAceDit?.includes('-base-')) {
        field.push({ kind: 'field', text: `${tt('aceBaseOnlyPick')} ${tt('aceVariant_base')} / ${tt('aceVariant_xl-base')}`, field: 'ace' });
      }
      if (aceEngine && !aceOptions) field.push({ kind: 'field', text: createText.pickAceTask, field: 'ace' });
      if (miDasheng && !miDashengPromptReady(scene)) field.push({ kind: 'field', text: createText.describeScene, field: 'scene' });
      if (magenta && !magentaReady) field.push({ kind: 'field', text: createText.magentaNeeds, field: 'magenta' });
      if ((mulaCover || hotstep) && !mulaCoverDraft.original) field.push({ kind: 'field', text: createText.pickCoverSong, field: 'cover' });
      if (hotstep && !mulaCoverDraft.abc.trim()) field.push({ kind: 'field', text: createText.addCoverScore, field: 'cover' });
      if (hotstep) {
        const encoder = new TextEncoder();
        const styleBytes = encoder.encode(finishedStyle(style)).byteLength;
        if (!styleBytes) field.push({ kind: 'field', text: createText.addCoverStyle, field: 'style' });
        else if (styleBytes > 4096) field.push({ kind: 'field', text: createText.coverStyleTooLong, field: 'style' });
        if (encoder.encode(lyrics.replace(/\r\n?/g, '\n').trim()).byteLength > 32768) {
          field.push({ kind: 'field', text: createText.coverLyricsTooLong, field: 'lyrics' });
        }
      }
      if (soulx && (!soulxInputs.reference_song_id || (soulxConversion
        ? !soulxInputs.source_song_id : !soulxInputs.reference_metadata || !soulxInputs.target_metadata))) {
        field.push({ kind: 'field', text: soulxRequired(language), field: 'voice' });
      }
      if (vevo2 && (!lyrics.trim() || !vevoReferences.voice_song_id)) field.push({ kind: 'field', text: vevo2SingingStrings[language].required, field: 'voice' });
      if (audioFamily === audioCppMiniMax && (!style.trim() || !lyrics.trim())) field.push({ kind: 'field', text: nativeStrings.styleAndLyricsRequired, field: 'style' });
      if (packedYue && !style.trim()) field.push({ kind: 'field', text: tt('styleOrLyricsRequired'), field: 'style' });
      if (miniMaxH3 && !style.trim()) field.push({ kind: 'field', text: nativeStrings.h3PromptRequired, field: 'style' });
      if ((stableAudio || hotstepSa3) && !style.trim()) field.push({ kind: 'field', text: stableAudioPromptRequired(language), field: 'style' });
      if (!hotstep && !magenta && !miDasheng && !miniMaxH3 && !mulaCover && !soulx && !style.trim() && !lyrics.trim()) {
        field.push({ kind: 'field', text: tt('styleOrLyricsRequired'), field: 'style' });
      }
    } else if (cloud) {
      if (provider.isPending) wait.push({ kind: 'wait', text: musicStrings.loading });
      else if (provider.isError) system.push({ kind: 'system', text: musicStrings.catalogError, action: { label: createText.retry, run: () => void provider.refetch() } });
      else if (!configured) {
        system.push({ kind: 'system', text: musicStrings.keyMissing,
          action: { label: musicStrings.openCloudSettings, run: () => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'cloud' })) } });
      } else if (musicCatalog.state === 'idle' || musicCatalog.state === 'loading') wait.push({ kind: 'wait', text: musicStrings.loading });
      if (configured && !provider.isError && musicCatalog.state === 'ready' && !selectedMusicModel) field.push({ kind: 'field', text: createText.pickCloudModel, field: 'cloud-model' });
      if (invalidParameters.length) field.push({ kind: 'field', text: createText.checkFields(invalidParameters.join(', ')), field: 'cloud-model' });
      if (!style.trim() && !lyrics.trim()) field.push({ kind: 'field', text: tt('styleOrLyricsRequired'), field: 'style' });
    } else {
      if (serviceDown) wait.push({ kind: 'wait', text: createText.serviceDown });
      else if (enginePaused) system.push({ kind: 'system', text: engineControl.paused, action: { label: engineControl.resume, run: () => void changeEnginePause() } });
      else if (!setup) wait.push({ kind: 'wait', text: createText.checkingModels });
      else if (!setup.ready) system.push({ kind: 'system', text: createText.yueSetMissing, action: openEngines });
      else if (setup.engine_error) system.push({ kind: 'system', text: engineErrorText(setup.engine_error_code, language) ?? setup.engine_error, action: openEngines });
      else if (setup.selection_matches_engine === false) wait.push({ kind: 'wait', text: t('switchProfileHint') });
      else if (!setup.engine_ready) wait.push({ kind: 'wait', text: t('engineStartingTitle') });
      if (composing) wait.push({ kind: 'wait', text: tt('composingScore') });
      if (instrumental && !instrumentalAdapterPrepared) {
        if (instrumentalLoraLoading) wait.push({ kind: 'wait', text: tt('instrumentalLoraLoading') });
        else system.push({ kind: 'system', text: tt('instrumentalLoraFailed'), action: { label: createText.retry, run: () => void switchInstrumental(true) } });
      }
      if (!style.trim() && !lyrics.trim() && !semanticTokens.trim()) field.push({ kind: 'field', text: tt('styleOrLyricsRequired'), field: 'style' });
    }
    return system[0] ?? wait[0] ?? field[0] ?? null;
  };
  const block = createBlock();
  /** Held for the studio's reason: said on the button's tip; a click says it once more as the studio's toast. */
  const unavailable = block !== null && block.kind !== 'field';
  /** The field a click on Create found empty; its error stays under it until the field is filled. */
  const [fieldIssue, setFieldIssue] = useState<string | null>(null);
  const openIssue = fieldIssue !== null && block?.kind === 'field' && block.field === fieldIssue ? fieldIssue : null;
  const issueAt = (field: string) => (openIssue === field && block ? <FieldError>{block.text}</FieldError> : null);
  const durationControl = recipe && flashDuration && parameters && (
    <div className="col-span-2 min-w-0 space-y-1 text-xs">
      <span className="block">{durationLabels[language].title}</span>
      <FlashDuration recipe={recipe}
        mode={recipeAutoDuration ? 'auto' : parameters.duration_mode}
        seconds={native.settings.duration_seconds ?? ''} invalid={invalidControls.includes('duration_seconds')}
        control={CONTROL} onChange={native.setParameters}
        onSeconds={value => native.set('duration_seconds', value)} />
      {issueAt('flash-duration')}
    </div>
  );
  useEffect(() => {
    if (!openIssue) return;
    const box = document.querySelector<HTMLElement>(`[data-create-field="${openIssue}"]`);
    const fields = box?.matches('textarea, input') ? [box] : [...(box?.querySelectorAll<HTMLElement>('textarea, input:not([type="hidden"])') ?? [])];
    fields.forEach(element => element.setAttribute('aria-invalid', 'true'));
    return () => fields.forEach(element => element.removeAttribute('aria-invalid'));
  }, [openIssue]);
  const buildNativeRequest = (requestParameters = parameters): YueRequest | null => {
    if (!nativeEngine || !native.profile) return null;
    const aceAdapterOptions = aceEngine
      ? enabledNativeAdapters.map(adapter => ({ name: adapter.id, scale: adapter.scales.dit ?? 1 }))
      : [];
    const miniMaxAdapterOptions = miniMaxEngine
      ? enabledNativeAdapters.map(adapter => ({ name: adapter.id, lm_scale: adapter.scales.lm ?? 0, dit_scale: adapter.scales.dit ?? 0 }))
      : [];
    const caption = finishedStyle(style);
    const aceTriggers = aceAdapterOptions.flatMap(adapter => {
      const trigger = installedNativeAdapters.find(installed => installed.id === adapter.name)?.trigger?.trim();
      return trigger && !caption.toLowerCase().includes(trigger.toLowerCase()) ? [trigger] : [];
    });
    const plan = audioPlanning ? samplingFrom(audioAbcSampling) : undefined;
    const performance = audioPerformance ? samplingFrom(audioSemanticSampling) : undefined;
    const settings = nativeGenerationSettings(nativeEngine, recipe ? {
      duration_seconds: recipeAutoDuration ? undefined : native.settings.duration_seconds,
      seed: native.settings.seed, output_format: native.settings.output_format,
      } : (vevo2 || soulx) ? { seed: native.settings.seed, output_format: native.settings.output_format } : miDasheng || magenta ? { ...native.settings, steps: undefined } : native.settings, dualGuidance);
    return {
      music_source: nativeEngine === 'audio.cpp'
        ? { kind: 'audio_cpp', model: native.profile.id }
        : { kind: 'native', engine: nativeEngine, model: native.profile.id },
      style: miDasheng ? scene.caption || scene.music : (vevo2 || soulx) ? '' : [...new Set(aceTriggers), caption].filter(Boolean).join(', ')
        + (aceEngine && aceGenderLine(aceStudio) && !caption.includes(aceGenderLine(aceStudio)) ? `${caption ? '\n' : ''}${aceGenderLine(aceStudio)}` : ''),
      lyrics: miDasheng ? scene.speech_text.trim() : (recipe && (!recipe.lyrics || skipRecipeVocals)) || miniMaxH3 || stableAudio || hotstepSa3 || magenta || soulx ? '' : lyrics.replace(/\r\n?/g, '\n').trim(),
      ...(recipe?.lyrics && skipRecipeVocals ? { instrumental_only: true } : {}),
      ...(name.trim() ? { title: name.trim() } : {}),
      ...(chosenPlaylist ? { playlist_id: chosenPlaylist } : {}),
      ...(miDasheng ? { midasheng: scene } : {}),
      ...(magenta ? { magenta: magentaOptions } : {}),
      ...(recipe ? { parameters: hoppou?.ready && !hoppou.issue && hoppou.scale > 0
        ? { ...requestParameters, hoppou_v3_scale: hoppou.scale }
        : continuation?.patch ? { ...requestParameters, ...continuation.patch } : requestParameters,
        ...(recipe.abc && abc.trim() && abc !== inactiveScore ? {
        abc: abc.trim(), ...(scoreCover && 'songId' in scoreCover ? { cover_of: scoreCover.songId } : {}),
      } : {}) } : {}),
      ...(heartMuLa ? { heartmula: heartMuLaOptions(heartSettings) } : {}),
      ...((hotstep || mulaCover) ? { cover_of: mulaCoverDraft.original } : {}),
      ...(hotstep ? { abc: mulaCoverDraft.abc } : {}),
      ...(packedYue ? {
        ...(abc.trim() && effectiveCot !== 'off' ? { abc: abc.trim() } : {}),
        cot: effectiveCot,
        ...(packedTokens ? { semantic_tokens: packedTokens } : {}),
        ...(plan ? { abc_sampling: plan } : {}),
        ...(performance ? { semantic_sampling: performance } : {}),
        ...(hotstepYue ? { semantic_sampling: samplingFrom(semanticSampling) } : {}),
      } : {}),
      ...(stableAudio ? { stable_audio: stableAudioOptions(stableSettings) } : {}),
      ...(hotstepSa3 ? { hotstep_sa3: hotstepSa3Draft } : {}),
      ...(hotstepHeart ? { hotstep_heartmula: hotstepHeartDraft } : {}),
      ...(vevo2 ? { vevo2: vevoReferences } : {}),
      ...(soulx ? { soulx: soulxConversion ? { reference_song_id: soulxInputs.reference_song_id, source_song_id: soulxInputs.source_song_id } : { reference_song_id: soulxInputs.reference_song_id, reference_metadata: soulxInputs.reference_metadata, target_metadata: soulxInputs.target_metadata, control: soulxInputs.control } } : {}),
      ...settings,
      ...(audioComplete ? {
        duration_seconds: packedTokens.split(',').length / SEMANTIC_CODES_PER_SECOND,
        parameters: { ...settings.parameters, semantic_mode: 'complete' },
      } : {}),
      ...(hotstepYue && planFollowTags && !tagBlock ? {
        parameters: { ...settings.parameters, plan_follow_tags: true },
      } : {}),
      ...(miniMaxAdapterOptions.length || mmChosenComponents ? { minimax: { ...settings.minimax, ...(miniMaxAdapterOptions.length ? { adapters: miniMaxAdapterOptions } : {}), ...(mmChosenComponents ? { components: mmChosenComponents } : {}) } } : {}),
      ...(aceEngine && aceOptions ? {
        ace: { ...aceStudioFields(aceStudio, ditKind(effectiveAceDit), aceTask.task),
          ...(aceBaseTask ? { synth_model: effectiveAceDit } : {}),
          ...(!aceStudio.vocal_language && scriptLanguage(lyrics) ? { vocal_language: scriptLanguage(lyrics) } : {}), ...settings.ace, ...aceOptions, ...(aceAdapterOptions.length ? { adapters: aceAdapterOptions } : {}) },
      } : {}),
    };
  };
  const composeEngine = recipe?.family === 'ace_music' && recipe.adapter_runtime !== 'flash-corpus'
    && recipe.fields.some(field => field.key === 'stream' && field.type === 'boolean')
    && ((nativeEngine === 'hotstep' && recipe.adapter_runtime === 'flash-server'
      && recipe.fields.some(field => field.group === 'flash_plugins'))
      || (nativeEngine === 'audio.cpp' && recipe.abc
        && recipe.fields.some(field => field.key === 'generate_score' && field.type === 'boolean')))
    ? nativeEngine : undefined;
  let composeRequest: YueRequest | null = null;
  if (composeEngine && recipe && !block && !queueBusy && !generationPaused && !enginePaused
    && modelState === 'ready' && !scoreBusy) {
    const offline = recipeParameters(recipe, { ...recipeDraft, stream: false });
    if (!invalidFields(recipe, offline, recipeAdapters).length) {
      const request = buildNativeRequest(offline);
      const encoder = new TextEncoder();
      if (request?.style && encoder.encode(request.style).byteLength <= 4096
        && encoder.encode(request.lyrics).byteLength <= 16384
        && (!request.abc || validFlashScore(request.abc, encoder))) composeRequest = request;
    }
  }

  const submit = () => {
    const reason = createBlock();
    if (reason?.kind === 'field') {
      setFieldIssue(reason.field ?? null);
      if (goToField(reason.field)) return;
    }
    if (reason) {
      const action = reason.action ? { label: reason.action.label, onClick: reason.action.run } : undefined;
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message: reason.text, type: 'info', action } }));
      return;
    }
    setFieldIssue(null);
    setError(null);
    if (nativeEngine) {
      const request = buildNativeRequest();
      if (request) generate(request);
      return;
    }
    if (cloud) {
      if (!selectedMusicModel) return;
      const openrouter: OpenRouterMusicOptions = Object.fromEntries(enteredParameters.map(key => [key, Number(modelDraft[key])]));
      generate({
        music_source: { kind: 'openrouter', model: selectedMusicModel.id },
        ...(enteredParameters.length ? { openrouter } : {}),
        style: finishedStyle(style),
        lyrics: lyrics.replace(/\r\n?/g, '\n').trim(),
        ...(name.trim() ? { title: name.trim() } : {}),
        ...(chosenPlaylist ? { playlist_id: chosenPlaylist } : {}),
      });
      return;
    }
    if (!ready) return;
    if (instrumental) {
      void createInstrumental();
      return;
    }
    // Audio codes hold a performance already sung: ask whether to render that
    // take again or perform the prompt anew, as the engine's own WebUI does.
    if (semanticTokens.trim()) { setTakeChoiceOpen(true); return; }
    generate(buildRequest());
  };

  const renderTake = (fresh: boolean) => {
    setTakeChoiceOpen(false);
    const request = buildRequest();
    if (fresh) {
      delete request.semantic_tokens;
      request.lm_seed = Math.floor(Math.random() * 0x100000000);
      request.seed = Math.floor(Math.random() * 0x100000000);
      setSemanticTokens('');
    }
    generate(request);
  };

  // An agent connected over MCP reads and fills this form as the user sees it
  const formFields: Record<string, [unknown, (value: string) => void]> = {
    playlist_id: [chosenPlaylist, choosePlaylist],
    title: [name, typeName],
    style: [style, setStyle],
    lyrics: [lyrics, setLyrics],
    abc: [abc, value => {
      if (scoreEditsDisabled) return;
      cancelCoverRead();
      editScore(value);
    }],
    cot: [cot, (value) => setCot(value as YueCot | '')],
    duration_seconds: [duration, value => setDuration(value || AUTO_DURATION)],
    lm_batch_size: [lmBatch, setLmBatch],
    synth_batch_size: [synthBatch, setSynthBatch],
    steps: [steps, setSteps],
    solver: [solver, value => setSolver(value === 'ab2' || value === 'midpoint' ? value : '')],
    cfg_scale: [cfgScale, setCfgScale],
    lm_seed: [lmSeed, setLmSeed],
    plan_variety: [presetName('abc_sampling', abcSampling), name => setAbcSampling(value => applyPreset('abc_sampling', value, name))],
    performance: [presetName('semantic_sampling', semanticSampling), name => setSemanticSampling(value => applyPreset('semantic_sampling', value, name))],
    seed: [seed, setSeed],
    cover_prompt: [coverPrompt, setCoverPrompt],
    output_format: [format, (value) => setFormat(value as YueOutputFormat)],
    mp3_bitrate: [mp3Bitrate, setMp3Bitrate],
    transpose: [transpose, setTranspose],
    vocals_only: [vocalsOnly, value => setVocalsOnly(value === 'true')],
    instrumental: [instrumental, value => void switchInstrumental(value === 'true')],
    fade_in: [fadeIn, setFadeIn],
    fade_out: [fadeOut, setFadeOut],
    lyric_timing: [lyricTiming, value => setLyricTiming(value !== 'false')],
    chord_strength: [harmony.strength, harmonyField('strength')],
    chord_identity: [harmony.identity, harmonyField('identity')],
    chord_window: [harmony.window, harmonyField('window')],
    chord_hold_limit: [harmony.hold_limit, harmonyField('hold_limit')],
    outside_bonus: [harmony.outside_bonus, harmonyField('outside_bonus')],
    section_strength: [harmony.section_strength, harmonyField('section_strength')],
    follow_sections: [harmony.follow_lyrics, harmonyField('follow_lyrics')],
    continue_score: [false, value => { if (value === 'true') setContinueCommand(true); }],
    companion_scale: [realaudio === 'auto' ? '' : realaudio === 'on' ? '1' : '0', value => setRealaudio(value === '' ? 'auto' : Number(value) !== 0 ? 'on' : 'off')],
  };
  useEffect(() => {
    if (!continueCommand) return;
    setContinueCommand(false);
    void runComposition(true);
  });
  useBridgeCommand('create_get', () => ({
    mode,
    fields: { ...Object.fromEntries(Object.entries(formFields).map(([key, [value]]) => [key, value])), randomize_seed: randomizeSeed, adapters },
    request: seedProblem ? null : buildRequest(),
    ready: !seedProblem && !pair.blocked && (cloud ? Boolean(selectedMusicModel) : nativeEngine ? native.ready : ready),
    error: seedProblem ?? (error ? [error.title, error.detail].filter(Boolean).join(': ') : null) ?? pair.error ?? pair.status?.error,
    file_problem: fileProblem?.text ?? (yue && styleFileInvalid ? t('promptFileInvalid') : null),
    music_pair: pair.status,
    variations: { ready: canVary, presets: variationChoices.map(([name]) => name) },
    style_hints: styleHints,
    assistant_writing: assisting,
    score: {
      can_undo: scoreUndo !== null,
      composition_kept: compositionLocked,
      busy: scoreBusy,
      variants: plans.length,
      selected_variant: selectedPlan,
      max_variants: variantLimit,
    },
  }));
  const scoreEditRefusal = () => {
    if (scoreDisabled) return 'The mode is Without a score: the score is kept but not used. Set cot to full or melody first.';
    if (compositionLocked) return 'The score is a kept composition of a song and cannot change: call score_composition_release first.';
    if (scoreBusy) return 'The score is being written or read: wait for it to finish (score is shown by create_form_get), then call again.';
    return null;
  };
  useBridgeCommand('score_undo', () => {
    if (!scoreUndo) throw new Error('There is no replaced score to return: Return exists only right after a replacement, until the next one.');
    if (scoreBusy) throw new Error('The score is being written or read: wait for it to finish, then call again.');
    undoScore();
    return { text: 'The previous score is back.' };
  });
  useBridgeCommand('score_composition_release', () => {
    if (!compositionLocked) throw new Error('The score is not a kept composition: nothing to release.');
    if (scoreBusy) throw new Error('The score is being written or read: wait for it to finish, then call again.');
    replaceScore(abc, true);
    return { text: 'The kept composition is released and the score can change; score_undo puts it back.' };
  });
  useBridgeCommand('score_compose_another', (args) => {
    if (invalidLmSeed && seedProblem) throw new Error(seedProblem);
    const count = args.count === undefined ? variantCount : Number(args.count);
    if (!Number.isInteger(count) || count < 1 || count > variantLimit) throw new Error(`count is a whole number from 1 to ${variantLimit}.`);
    const refusal = scoreEditRefusal();
    if (refusal) throw new Error(refusal);
    if (!ready) throw new Error(unavailableHint);
    if (!style.trim() && !lyrics.trim()) throw new Error('Fill in the style or the lyrics first: the model writes the melody for them.');
    setPlanCount(count);
    void runComposition(false, false, count);
    return { text: `Writing ${count} score${count === 1 ? '' : 's'}; create_form_get shows score.busy and score.variants when done.` };
  });
  useBridgeCommand('score_open_abc', (args) => {
    const text = typeof args.abc === 'string' ? args.abc : '';
    if (!/^[ \t]*K:[ \t]*\S/m.test(text)) throw new Error('This is not an ABC score: it has no K: key line.');
    const refusal = scoreEditRefusal();
    if (refusal) throw new Error(refusal);
    cancelCoverRead();
    setFileProblem(current => current?.field === 'score' ? null : current);
    replaceScore(text.trimEnd());
    setScoreOrigin({});
    return { text: 'The score is in the form; score_undo returns the previous one.' };
  });
  useBridgeCommand('create_set', (args) => {
    const fields = (args.fields && typeof args.fields === 'object' ? args.fields : args) as Record<string, unknown>;
    // every field is checked before any changes, so a refused call leaves the form as it was
    const choices: Record<string, string[]> = { mode: ['studio', 'simple', 'cover'], cot: ['full', 'melody', 'off', ''], output_format: ['flac', 'mp3', 'wav32'] };
    const unknown = Object.keys(fields).filter(key => !Object.prototype.hasOwnProperty.call(formFields, key) && !['mode', 'randomize_seed', 'adapters'].includes(key));
    choices.plan_variety = ['', ...Object.keys(samplingPresets.abc_sampling)];
    choices.performance = ['', ...Object.keys(samplingPresets.semantic_sampling)];
    if (unknown.length) throw new Error(`Unknown fields: ${unknown.join(', ')}. The form has: ${[...Object.keys(formFields), 'mode', 'randomize_seed', 'adapters'].join(', ')}.`);
    if (Object.prototype.hasOwnProperty.call(fields, 'playlist_id')) {
      const id = fields.playlist_id;
      if (typeof id !== 'string' || (id !== '' && !playlists.some(entry => entry.id === id))) {
        throw new Error('playlist_id must be an exact playlist or album id from playlist_list. Set playlist_id to "" to clear the selection.');
      }
    }
    for (const [key, allowed] of Object.entries(choices)) {
      if (key in fields && !allowed.includes(String(fields[key] ?? ''))) throw new Error(`${key} is one of: ${allowed.filter(Boolean).join(', ')}.`);
    }
    if ('adapters' in fields && !Array.isArray(fields.adapters)) throw new Error('adapters is a list of {id, scales}.');
    for (const key of ['lm_seed', 'seed']) {
      if (yue && key in fields && !validGenerationSeedInput(fields[key])) {
        throw new Error(`${key} must be blank, -1 or an exact integer from 0 to ${Number.MAX_SAFE_INTEGER}.`);
      }
    }
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'mode') selectMode(value as 'studio' | 'simple' | 'cover');
      else if (key === 'randomize_seed') setRandomizeSeed(Boolean(value));
      else if (key === 'adapters') setAdapters(value as AdapterUse[]);
      else formFields[key][1](value == null ? '' : String(value));
    }
    return { text: 'Filled in; create_form_get shows the form, ui_screenshot shows it on screen.' };
  });
  useBridgeCommand('create_submit', (args) => {
    if (seedProblem) throw new Error(seedProblem);
    if (args.variations === true) {
      if (!canVary) throw new Error('Variations require a ready local YuE2 score, style or lyrics, and an idle queue. Clear fixed audio codes and turn off instrumental and continuous generation.');
      createVariations();
      return { presets: variationChoices.map(([name]) => name) };
    }
    submit();
    return { text: 'Pressed Create. studio_status shows the new job; if the form refused, create_form_get says why under error.' };
  });

  const songs = generationCount(lmBatch, maxBatch);
  const variations = generationCount(synthBatch, 9);
  const totalTracks = songs * variations;
  const durationFallback = Number(defaults.duration ?? DEFAULT_AUTO_DURATION_SECONDS);
  const formatDuration = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
  // The engine caps the audio-code stage at duration x 25 codes: what a
  // larger max tokens would ask for is never drawn.
  const manualDuration = numberOrUndefined(duration);
  const effectiveDuration = Math.min(Math.max(manualDuration ?? durationFallback, 1), MAX_DURATION_SECONDS);
  const semanticBudget = Math.round(effectiveDuration * SEMANTIC_CODES_PER_SECOND);
  const semanticMaxTokens = numberOrUndefined(semanticSampling.max_tokens);
  const budgetText = (key: string) => tt(key).replace('{frames}', String(semanticBudget)).replace('{time}', formatDuration(effectiveDuration));
  const hasManualScoreLimit = musicEngine === 'local' && !scoreDisabled && manualDuration !== undefined && !semanticTokens.trim();
  const durationOfScore = useMemo(() => hasManualScoreLimit ? scoreSeconds(abc) : undefined, [hasManualScoreLimit, abc]);
  // The model card: melody mode does not strip chord symbols by itself.
  const melodyWithChords = effectiveCot === 'melody' && CHORD_SYMBOL.test(abc);
  const toolResultText = toolResultStrings[language];
  const applyIncomingLyrics = (text: string, origin?: ScoreOrigin) => {
    setPendingLyrics(null);
    if (lyricsProfileMissing || !hasLyricsField) {
      const message = lyricsProfileMissing ? toolResultText.selectLyricsProfile : toolResultText.needsLyricsModel;
      window.dispatchEvent(new CustomEvent('yue:toast', { detail: { message, type: 'info' } }));
      return;
    }
    if (assistRun.current) stopAssistant();
    if (instrumental) void switchInstrumental(false);
    setLyrics(text);
    if (origin) setScoreOrigin(current => current === origin ? {} : current);
    window.requestAnimationFrame(() => goToField('lyrics'));
  };

  const scoreContinueAction = { label: tt('composeContinue'), run: () => void runComposition(true), disabled: continueDisabled };
  const selectScoreMode = (value: YueCot) => {
    if (value === effectiveCot) return;
    if (melodyReading) cancelCoverRead();
    setCot(value);
  };
  const closeMelodySource = () => {
    cancelCoverRead();
    invalidateMelodyPick();
    setMelodySource(null);
    setMelodyProblem(null);
  };
  const scoreAudioLabel = melodySource === 'mic' ? tt('scoreSourceMic') : tt('scoreSourceTrack');
  const scoreAudioBusy = melodySource === 'mic' ? tt('scoreListeningMic')
    : tt('scoreListeningTrack').replace('{name}', () => melodyPick?.title || t('untitled'));
  const scoreDownloadProgress = downloadJob && downloadJob.total_bytes > 0
    ? Math.min(100, Math.round(downloadJob.downloaded_bytes / downloadJob.total_bytes * 100)) : 0;
  const scoreEngineAction = enginePaused
    ? { label: engineControl.resume, run: () => void changeEnginePause(), disabled: engineAction }
    : onOpenEngines ? { label: enginePageStrings[language][0], run: () => onOpenEngines(musicEngine) } : undefined;
  const melodySourceVisible = !scoreFoldState[0] && !scoreDisabled && !compositionLocked && Boolean(melodySource);
  const scoreShowsCatalogueAlert = melodySourceVisible && !transcriberReady && !installingRecogniser;
  const catalogueAlert = modelCatalogueProblem && <ErrorNote compact
    text={modelCatalogueProblem.kind === 'invalid' ? createLocale.createModelCatalogueInvalid : failureStrings[language].modelList}
    detail={modelCatalogueProblem.kind === 'request' ? modelCatalogueProblem.detail : undefined}
    action={{ label: createText.retry, run: retryModelCatalogue }} />;
  const tagBlock = scoreDisabled ? 'off' : hasScore ? 'abc' : packedTokens ? 'tokens'
    : scoreEditsDisabled ? 'locked' : null;
  const scoreCard = (
    <Card
      title={tt('scoreCardTitle')}
      fold="score"
      foldState={scoreFoldState}
      icon={<FileMusic size={13} />}
      actions={<>
        <input ref={scoreFile} type="file" accept=".abc,text/plain" className="hidden"
          onChange={event => { const file = event.target.files?.[0]; if (file) void openScore(file); event.target.value = ''; }} />
        <input ref={midiScoreFile} type="file" accept={MIDI_EXTENSIONS.join(',') + ',audio/midi,audio/x-midi'} className="hidden"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file && !scoreEditsDisabled && !scoreDisabled) setMidiScore(file);
            event.target.value = '';
          }} />
      </>}
    >
      <div className="@container">
        {recipe?.abc ? <>
          {hasScore ? <>
            <Switch checked={abc !== inactiveScore} onChange={enabled => setInactiveScore(enabled ? null : abc)}
              label={useSavedScore[language]} disabled={scoreEditsDisabled} />
            <p role="status" className="mt-1 whitespace-normal break-words text-xs text-zinc-600 dark:text-zinc-300">
              {savedScoreStatus[language][abc !== inactiveScore ? 'on' : 'off']}
            </p>
          </> : <p className="text-xs text-zinc-600 dark:text-zinc-300">{recipeText[language].score}</p>}
          <RecipeScorePicker control={CONTROL} disabled={scoreEditsDisabled} onPick={(score, song) => {
            setInactiveScore(null);
            cancelCoverRead();
            replaceScore(score);
            setScoreCover({ title: song.title });
            setScoreOrigin({ words: recipe.lyrics ? song.lyrics?.trim() || undefined : undefined });
          }} />
        </> : <>
        <Segments<YueCot> value={effectiveCot} onChange={selectScoreMode} label={tt('cotMode')} options={[
          { value: 'full', label: tt('cotFull'), marked: scoreDisabled && hasScore, disabled: compositionLocked },
          { value: 'melody', label: tt('cotMelody'), marked: scoreDisabled && hasScore, disabled: compositionLocked },
          { value: 'off', label: tt('cotOff') },
        ]} />
        <p className="mt-2 text-[11px] leading-4 text-zinc-500">
          {tt(effectiveCot === 'full' ? 'cotFullHint' : effectiveCot === 'melody' ? 'cotMelodyHint' : 'cotOffHint')}
        </p>
        {hotstepYue && <div className="mt-2">
          <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-200">
            <input type="checkbox" name="plan_follow_tags" checked={planFollowTags} disabled={!!tagBlock}
              aria-describedby="yue-tag-hint" onChange={event => setPlanFollowTags(event.target.checked)} />
            {tagChoice.label}
          </label>
          <p id="yue-tag-hint" className="mt-1 text-[11px] leading-4 text-zinc-600 dark:text-zinc-300">
            {tagChoice[tagBlock || 'hint']}
          </p>
        </div>}
        </>}
        {scoreDisabled ? hasScore && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{tt('scoreSavedOff')}</p> : (
          <>
            {!recipe && <div className="mt-3 flex flex-col gap-2 @[480px]:flex-row @[480px]:flex-wrap @[480px]:items-center">
              <PrimaryButton
                onClick={() => void runComposition()}
                disabled={scoreEditsDisabled || !ready}
                className="w-full whitespace-normal max-md:min-h-11 @[480px]:w-auto"
              >
                <FileMusic size={13} aria-hidden />
                {hasScore ? tt('composeScoreAgain') : tt('composeScore')}
              </PrimaryButton>
              <div inert={scoreEditsDisabled} className="flex [&>div]:w-full [&_[role=spinbutton]]:flex-1 @[480px]:[&>div]:w-auto">
                <Stepper value={variantCount} min={1} max={variantLimit} onChange={setPlanCount} label={tt('scoreVariantCountLabel')}
                  format={count => tt('scoreVariantCount').replace('{count}', String(count))} />
              </div>
            </div>}
            {fileProblem?.field === 'score' && <div className="mt-2">
              <ErrorNote compact text={fileProblem.text} action={{ label: tt('scoreChooseAnother'), run: () => openMelodySource('abc'), disabled: scoreEditsDisabled }} />
            </div>}
            {scoreDoc.status === 'conflict' && <div className="mt-3">
              <Notice role="alert" text={t('midiEdDraftConflict')}
                action={{ label: t('midiEdDraftReload'), run: () => void scoreSession.reload().then(followScoreRecord) }} />
            </div>}
            {scoreDoc.status === 'failed' && scoreDoc.error && <div className="mt-3">
              <ErrorNote compact text={t('midiEdDraftStoreFailed')} detail={scoreDoc.error.message} />
            </div>}
            {scoreUndo && <div className="mt-3">
              <Notice tone="info" text={tt('scoreReplaced')} action={{ label: tt('scoreUndo'), run: undoScore, disabled: scoreBusy }} />
              {scoreUndo.fix?.abc === abc && <p role="status" className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">
                {scoreUndo.fix.removed !== undefined ? tt('scoreStrayColonsFixed').replace('{n}', String(scoreUndo.fix.removed))
                  : scoreUndo.fix.added?.length === 1 && scoreUndo.fix.added[0] === 'K:C' ? tt('scoreHeaderFixed')
                    : tt('scoreHeaderFixedLines').replace('{lines}', (scoreUndo.fix.added ?? []).join(', '))}
              </p>}
            </div>}
            {compositionLocked && <div className="mt-3">
              <Notice tone="info" text={tt('scoreCompositionKept').replace('{name}', () => compositionTitle || name || t('untitled'))}
                action={{ label: tt('scoreChangeMelody'), run: () => replaceScore(abc, true) }} />
            </div>}
            {!recipe && hasScore && scoreOpening && <div className="mt-3">
              <Notice tone="info" text={tt('scoreOpening')} action={scoreContinueAction} />
            </div>}
            {hasScore && scoreOrigin && <div className="mt-3 space-y-2">
              {!recipe && <Notice tone="info" text={tt('scoreSourceOpening')} action={scoreContinueAction} />}
              {scoreOrigin.words && <Notice tone="info" text={tt('scoreTrackHasWords')} action={{ label: tt('scoreTakeWords'), run: () => {
                if (!scoreOrigin.words) return;
                if (lyrics.trim() && lyrics !== scoreOrigin.words) setPendingLyrics({ text: scoreOrigin.words, origin: scoreOrigin });
                else applyIncomingLyrics(scoreOrigin.words, scoreOrigin);
              } }} />}
            </div>}
            {hasScore && scoreCoverTitle && <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-300">
              {tt('scoreFromCover').replace('{name}', () => scoreCoverTitle)}
            </p>}
            {instrumentalDrafts.map((draft, index) => (
              <details key={draft.abc} className="mt-3 text-xs">
                <summary className="cursor-pointer text-amber-800 dark:text-amber-300">
                  ABC · {tt('scoreVariant').replace('{count}', String(index + 1))} · {draft.incomplete ? failText.incompleteScore : failText.instrumental}
                </summary>
                <textarea readOnly aria-label="ABC" value={draft.abc} rows={8}
                  className={`${CONTROL} mt-2 resize-y font-mono text-[11px] leading-4 custom-scrollbar`} />
                <button type="button" className={CHIP} onClick={() => setInstrumentalDrafts(current => current.filter(item => item !== draft))}>
                  {t('close')}
                </button>
              </details>
            ))}
            {plans.length > 1 && <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              {plans.map((plan, index) => <button key={index} type="button" aria-pressed={index === selectedPlan}
                disabled={scoreEditsDisabled} className={`${CHIP} ${index === selectedPlan ? 'border-pink-500 text-pink-500' : ''}`}
                onClick={() => {
                  cancelCoverRead();
                  setSelectedPlan(index);
                  setAbc(plan.abc);
                  setScoreOpening(plan.opening === true);
                  setScoreCover(plan.cover || null);
                  setScoreOrigin(plan.origin ?? null);
                  setEditingEmptyAbc(false);
                }}>
                {tt('scoreVariant').replace('{count}', String(index + 1))}{plan.edited && ` · ${tt('scoreVariantEdited')}`}
              </button>)}
            </div>}
            {melodyWithChords && (
              <div className="mt-2"><Notice text={tt('melodyScoreHasChords')} action={{ label: tt('stripChords'), run: () => {
                cancelCoverRead();
                editScore(abc.replace(CHORD_SYMBOLS, ''));
              }, disabled: scoreEditsDisabled }} /></div>
            )}
            {scoreCheckError && <div className="mt-2">
              <ErrorNote compact text={tt('scoreCheckFailed')} detail={scoreCheckError.detail} />
            </div>}
            {scoreProblem && <div id={scoreProblemId} data-create-field="score" role="group" aria-label={tt('scoreCardTitle')} tabIndex={-1} className="mt-2">
              <Notice text={scoreProblemText} action={scoreProblem.code === 'no_voice_bars'
                ? { label: tt('scoreOpenEditor'), run: openScoreEditor, disabled: scoreEditsDisabled }
                : scoreProblem.fixable ? {
                  label: tt(scoreProblem.code === 'header_missing' ? (keyOnlyMissing ? 'scoreAddCMajor' : 'scoreAddHeader') : 'scoreRemoveStrayColons'),
                  run: () => void repairScore(),
                  disabled: scoreEditsDisabled,
                } : undefined} />
              {currentScoreFix?.error && <div className="mt-2">
                <ErrorNote compact text={tt('scoreFixFailed')} detail={currentScoreFix.error} />
              </div>}
            </div>}
            {hasScore && <ScoreView key={selectedPlan} className="mt-3" abc={abc} title={name} lyrics={lyrics}
              onChange={value => { cancelCoverRead(); editScore(value); }}
              onEdit={openScoreEditor} editsDisabled={scoreEditsDisabled}
              showSongbook={false}
              afterActions={<div className="mb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input value={scoreInstruction} onChange={event => setScoreInstruction(event.target.value)} data-own-enter
                    disabled={!assistantReady || scoreEditsDisabled}
                    onKeyDown={event => { if (event.key === 'Enter' && scoreInstruction.trim()) void askAssistant('score'); }}
                    placeholder={tt('scoreEditPlaceholder')} aria-label={tt('scoreEditPlaceholder')}
                    className={`${CONTROL} min-w-0 flex-1`} />
                  <SecondaryButton onClick={() => void askAssistant('score')}
                    disabled={!assistantReady || scoreEditsDisabled || assisting !== null || !scoreInstruction.trim()}>
                    {assisting === 'score' ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
                    {tt('scoreEditApply')}
                  </SecondaryButton>
                </div>
                {assistantReady && <label className="mt-2 flex items-start gap-2 text-xs text-zinc-500">
                  <input type="checkbox" className="mt-0.5 accent-pink-500" aria-label={tt('scorePitchOnly')}
                    checked={scorePitchOnly} disabled={scoreEditsDisabled || assisting !== null}
                    onChange={event => setScorePitchOnly(event.target.checked)} />
                  {tt('scorePitchOnly')}
                </label>}
                {!assistantReady && <div className="mt-1.5">
                  <Notice variant="plain" text={t('assistantNeedsModel')} action={{ label: t('setUpAssistant'), run: openAssistantSetup }} />
                </div>}
              </div>} />}
            {(hasScore || editingEmptyAbc || recipe?.abc) && <Disclosure title={tt('scoreAbcText')} open={editingEmptyAbc ? true : undefined}
              className={hasScore || recipe?.abc ? 'mt-3' : '[&>summary]:hidden'}>
              {scoreDoc.midi && <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t('midiEdTextDetaches')}</p>}
              <AutoTextarea
                value={abc}
                minRows={5}
                maxRows={14}
                disabled={scoreEditsDisabled}
                onChange={event => {
                  cancelCoverRead();
                  if (!event.target.value.trim()) setEditingEmptyAbc(true);
                  editScore(event.target.value);
                }}
                aria-label={tt('scoreCardTitle')}
                spellCheck={false}
                className={`${CONTROL} resize-none overflow-y-auto font-mono text-[11px] leading-4 custom-scrollbar`}
              />
            </Disclosure>}
            {!recipe && /%yue2-words [a-f0-9]{16}/.test(abc) && <label className="mt-2 flex items-start gap-2 text-xs text-zinc-500" title={midiImportOptions[language].keepHint}>
              <input type="checkbox" className="mt-0.5 accent-pink-500" disabled={scoreEditsDisabled}
                checked={/%yue2-words [a-f0-9]{16} keep/.test(abc)}
                onChange={event => {
                  cancelCoverRead();
                  editScore(abc.replace(/(%yue2-words [a-f0-9]{16})(?: keep)?/g, `$1${event.target.checked ? ' keep' : ''}`), true);
                }} />
              {midiImportOptions[language].keep}
            </label>}
            {!recipe && !hasScore && !editingEmptyAbc && <p className="mt-3 text-xs text-zinc-600 dark:text-zinc-300">{tt('scoreEmptyTitle')}</p>}
            <div className="mt-3 flex flex-col gap-2 @[480px]:flex-row @[480px]:flex-wrap @[480px]:items-center">
              {!recipe && hasScore && <SecondaryButton onClick={scoreContinueAction.run} disabled={scoreContinueAction.disabled} title={tt('continueScoreHint')}>
                {scoreContinueAction.label}
              </SecondaryButton>}
              {scoreEditsDisabled
                ? <SecondaryButton disabled aria-label={hasScore ? tt('scoreMore') : undefined}>
                  {hasScore ? <Ellipsis size={16} aria-hidden /> : tt('scoreOwnMelodyMenu')}
                </SecondaryButton>
                : <PickerPill key={hasScore ? 'existing' : 'empty'} label={hasScore ? tt('scoreMore') : tt('scoreOwnMelodyMenu')}
                  align={hasScore ? 'right' : 'left'} showLabel={false} sheet
                  icon={hasScore ? <Ellipsis size={16} aria-hidden /> : undefined} value={hasScore ? undefined : tt('scoreOwnMelodyMenu')}
                  className={hasScore ? '[&>button]:w-full @[480px]:[&>button]:w-9' : undefined}>
                  {close => <ScoreSourceMenu existing={hasScore} t={tt} close={close} onPick={openMelodySource} onClear={clearScore} />}
                </PickerPill>}
            </div>
            {waitingToCompose && <div className="mt-2">
              <Notice tone="info" text={tt('scoreComposeWaiting')} action={{ label: tt('scoreDontWait'), run: stopComposition }} />
            </div>}
            {composing && !compositionStopped && <div className="mt-2">
              <Notice tone="info" text={tt('composingScore')} action={{ label: tt('scoreStopRecognition'), run: stopComposition }} />
            </div>}
            {compositionStopped && <div className="mt-2"><Notice tone="info" text={tt('scoreComposeStopped')} /></div>}
            {!recipe && !ready && <div className="mt-2"><Notice text={unavailableHint} action={scoreEngineAction} /></div>}
            {!recipe && hasScore && ready && !composing && !waitingToCompose && !compositionStopped &&
              <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">{tt('composeScoreHint')}</p>}
            {!recipe && hasScore && continueUnavailable && <div className="mt-2">
              <Notice text={tt('scoreContinueLocalOnly')} action={{ label: tt('scoreChooseYue'), run: () => chooseRoute('local') }} />
            </div>}
            {melodySourceVisible && <div className="mt-2 space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-white/10">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold">{scoreAudioLabel}</p>
                <SecondaryButton aria-label={tt('scoreClose')} onClick={closeMelodySource} disabled={melodyReading}>
                  <X size={14} aria-hidden />
                </SecondaryButton>
              </div>
              {!transcriberReady && (installingRecogniser ? (
                <Notice tone="info" text={downloadJob?.status === 'completed' ? unavailableHint : t('downloading')}
                  action={downloadJob?.status === 'downloading' && (!setup?.active || setup.active.id === downloadJob.id)
                    ? { label: t('cancel'), run: () => void cancelRecogniser(), disabled: cancellingRecogniser }
                    : downloadJob?.status === 'completed' && (enginePaused || Boolean(setup?.engine_error)) ? scoreEngineAction : undefined}>
                  <progress className="w-full accent-pink-600" aria-label={t('downloading')}
                    max={100} value={downloadJob?.status === 'completed' ? 100 : scoreDownloadProgress} />
                </Notice>
              ) : recogniserSet && !recogniserInstalled ? (
                <Notice text={tt('scoreRecogniserNeeded').replace('{size}', formatSize(recogniserSet.bytes, language))}
                  action={{ label: t('download'), run: () => void downloadRecogniser(), disabled: setup?.active?.status === 'downloading' }} />
              ) : catalogueAlert ?? (modelCatalogue && setup && !recogniserSet ? (
                <ErrorNote compact text={tt('scoreRecogniserInstallFailed')} detail={unavailableHint} action={scoreEngineAction} />
              ) : <Notice tone="info" text={recogniserInstalled ? unavailableHint : t('modelLoading')} action={scoreEngineAction} />))}
              {!installingRecogniser && downloadJob?.status === 'failed' &&
                <ErrorNote compact text={tt('scoreRecogniserInstallFailed')} detail={downloadJob.error || undefined} />}
              {downloadJob?.status === 'cancelled' && <Notice tone="info" text={tt('scoreRecogniserCancelled')} />}
              {transcriberReady && <div inert={melodyReading}>
                <SoundSource key={panelId} place={melodySource === 'mic' ? 'score-mic' : 'score-track'} label={scoreAudioLabel} showLabel={false}
                  sources={melodySource === 'mic' ? ['mic'] : ['library', 'file']}
                  need={melodySource === 'mic' ? { min: 2, good: 10, max: SCORE_AUDIO_MINUTES * 60 } : undefined}
                  disabled={scoreEditsDisabled} value={melodyPick} onChange={pick => {
                    if (panelId !== melodyPanel.current || melodyReading) return;
                    setMelodyPick(pick);
                    setMelodyProblem(null);
                    if (pick && melodySource === 'track') void readMelody(pick);
                  }} />
              </div>}
              {transcriberReady && melodyPick && !melodyReading && (melodySource === 'mic' || melodyProblem?.stopped) &&
                <SecondaryButton disabled={scoreEditsDisabled} onClick={() => void readMelody(melodyPick)}>
                  {tt('scoreExtractNotes')}
                </SecondaryButton>}
              {melodyReading && <Notice tone="info" text={scoreAudioBusy} action={{ label: tt('scoreStopRecognition'), run: () => {
                cancelCoverRead();
                setMelodyProblem({ text: tt('scoreRecognitionStopped'), stopped: true });
              } }} />}
              {melodyProblem?.retryMelodyOnly !== undefined && melodyPick && <Notice text={melodyProblem.text}
                action={{ label: createText.retry, run: () => void readMelody(melodyPick, melodyProblem.retryMelodyOnly),
                  disabled: !transcriberReady || scoreEditsDisabled }} />}
              {melodyProblem && melodyProblem.retryMelodyOnly === undefined && (melodyProblem.stopped ? <Notice tone="info" text={melodyProblem.text} /> :
                <ErrorNote compact text={melodyProblem.text} detail={melodyProblem.detail}
                  action={melodySource === 'track' && melodyPick ? { label: tt('scoreChooseAnother'), run: () => {
                    setMelodyPick(null);
                    setMelodyProblem(null);
                  } } : undefined} />)}
            </div>}
            {bedOpen && !compositionLocked && (
              <div className="mt-2 rounded-lg border border-zinc-100 p-2 dark:border-white/5">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <p className="text-[11px] leading-4 text-zinc-500">
                    {musicEngine === 'local' && mode !== 'cover'
                      ? tt(backingSongId ? 'chordBedHint' : 'chordBedPickHint')
                      : tt('scoreSourceBed')}
                  </p>
                  <SecondaryButton aria-label={tt('scoreClose')} disabled={bedBusy} onClick={() => setBedOpen(false)}>
                    <X size={14} aria-hidden />
                  </SecondaryButton>
                </div>
                {musicEngine === 'local' && mode !== 'cover' && (
                  <SoundSource place="backing" label={backingLabel} sources={['library', 'file']} none={formCardStrings[language].noBacking}
                    value={backingSongId ? { songId: backingSongId, title: '', origin: 'library' } : null}
                    onChange={pick => setBackingSongId(pick?.songId ?? '')} />
                )}
                {musicEngine === 'local' && mode !== 'cover' && backingSongId && (
                  <div key={backingSongId}>
                    <BackingTempo songId={backingSongId} onApply={bpm => setBedBpm(String(bpm))} />
                    <BackingHarmony songId={backingSongId} onApplyKey={setBedKey} />
                  </div>
                )}
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2">
                  <Field label={tt('chordBedTempo')}>
                    <input value={bedBpm} onChange={event => setBedBpm(event.target.value)} inputMode="numeric" className={CONTROL} />
                  </Field>
                  <Field label={tt('chordBedKey')}>
                    <Combobox label={tt('chordBedKey')} value={bedKey} onChange={setBedKey} inputClassName={CONTROL}
                      options={BED_KEYS.map(key => ({ value: key, label: key }))} />
                  </Field>
                  <Field label={tt('chordBedMeter')}>
                    <Select<string> label={tt('chordBedMeter')} value={bedMeter} onChange={setBedMeter} inputClassName={CONTROL}
                      options={BED_METERS.map(meter => ({ value: meter, label: meter }))} />
                  </Field>
                </div>
                <SecondaryButton
                  disabled={scoreEditsDisabled}
                  onClick={() => {
                    const signal = beginCoverRead();
                    setBedProblem(null);
                    setBedWritten(null);
                    setBedBusy(true);
                    void chordBed({ bpm: Math.max(0, Math.round(Number(bedBpm))) || 0, key: bedKey, meter: bedMeter, lyrics: lyrics.replace(/\r\n?/g, '\n') })
                      .then(answer => {
                        if (signal.aborted) return;
                        if (failed(answer)) throw new Error(answer.error);
                        replaceScore(answer.abc.trimEnd());
                        setBedWritten(answer.sections);
                      })
                      .catch(reason => {
                        if (!signal.aborted) setBedProblem(reason instanceof Error ? reason.message : String(reason));
                      })
                      .finally(() => setBedBusy(false));
                  }}
                  className="mt-2"
                  aria-busy={bedBusy}
                >
                  {bedBusy ? <Loader2 size={13} className="animate-spin" /> : <Grid2x2 size={13} aria-hidden />}
                  {tt(bedBusy ? 'scoreWritingBed' : 'chordBedWrite')}
                </SecondaryButton>
                {bedProblem && <div className="mt-2"><ErrorNote compact text={failText.chordBed} detail={bedProblem} /></div>}
                {bedWritten && (
                  <p className="mt-2 text-[11px] leading-4 text-zinc-500">
                    {tt('chordBedWritten').replace('{sections}', () => bedLine(bedWritten))}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );

  const hasStyleField = !vevo2 && !soulx && !miDasheng && !(magenta && magentaReference);
  const captionFields = [
    ['globalMetadata', mmText.globalMetadata, mmText.globalMetadataPlaceholder],
    ['vocalDetails', mmText.vocalDetails, mmText.vocalDetailsPlaceholder],
    ['arrangement', mmText.arrangementSection, mmText.arrangementPlaceholder],
  ] as const;
  const expandTextButton = (kind: 'style' | 'lyrics') => {
    const label = kind === 'lyrics' ? t('lyrics') : miniMaxEngine ? mmText.captionStructured : tt('styleCardTitle');
    const action = `${textEditorStrings[language].open} — ${label}`;
    return <button type="button" onClick={() => setExpandedText(kind)} className={ICON} aria-label={action} title={action}><Maximize2 size={14} aria-hidden /></button>;
  };
  const expandedTextFields: ExpandedTextField[] = expandedText === 'lyrics'
    ? [{ label: t('lyrics'), value: lyrics, onChange: setLyrics, placeholder: '[Verse 1]\n…\n\n[Chorus]\n…', handlers: lyricsAltCodeHandlers }]
    : miniMaxEngine
      ? captionFields.map(([key, label, placeholder]) => ({ label, value: mmPanes[key], placeholder, onChange: value => setMmPane(key, value) }))
      : [{ label: tt('styleCardTitle'), value: style, onChange: setStyle, placeholder: tt('stylePlaceholder') }];

  return (
    <section className="flex min-h-0 w-full flex-1 flex-col overscroll-contain bg-zinc-50 text-zinc-900 dark:bg-suno-panel dark:text-white [@media(max-height:720px)]:overflow-y-auto custom-scrollbar"
      onKeyDown={event => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
        if (newPlaylistOpen || editorOpen || expandedText || takeChoiceOpen || pendingLyrics !== null) return;
        if ((event.target as HTMLElement).closest('[role="dialog"], [role="menu"], [data-own-enter]')) return;
        event.preventDefault();
        submit();
      }}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain custom-scrollbar [@media(max-height:720px)]:flex-[1_0_auto] [@media(max-height:720px)]:overflow-visible">
        <div className="space-y-3 p-4 pb-6">
          {crossCover && <Card title={extra.cover}>
            <div className="space-y-2 text-xs">
              <p className="font-medium">{crossCover.title}</p>
              <p>{extra.coverHint}</p>
              {transcribing && <p role="status" className="text-pink-500">{tt('scoreListeningTrack').replace('{name}', () => crossCover.title)}</p>}
              <div className="flex flex-wrap gap-2">
                {[...recipes.values()].flatMap(family => family.routes.map(route => {
                  const profiles = route.profiles.filter(profile => profile.recipe.abc);
                  if (!profiles.length) return null;
                  return <SecondaryButton key={family.value + route.key} disabled={queueBusy || Boolean(transcribing)}
                    onClick={() => void prepareCrossCover({ ...route, profiles })}>{family.label} · {route.label}</SecondaryButton>;
                }))}
                <SecondaryButton disabled={queueBusy || Boolean(transcribing)} onClick={() => void prepareCrossCover('ace')}>ACE-Step</SecondaryButton>
                <SecondaryButton disabled={queueBusy || Boolean(transcribing)} onClick={() => void prepareCrossCover('yue')}>YuE2</SecondaryButton>
                <SecondaryButton disabled={queueBusy || Boolean(transcribing)} onClick={() => void prepareCrossCover('mula')}>MuLaCover</SecondaryButton>
                <SecondaryButton onClick={() => { cancelCoverRead(); setCrossCover(null); }}>{t('cancel')}</SecondaryButton>
              </div>
            </div>
          </Card>}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold max-md:sr-only">{t('createMusic')}</h1>
              <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">{cloud ? musicStrings.groupCloud : musicStrings.groupLocal}</p>
            </div>
            <div className="flex min-w-0 shrink items-center gap-1.5">
              {!onMusicEngineChange && yue && <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold ${ready ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'}`}>
                <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${ready ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                {serviceDown ? t('serviceUnavailable') : ready ? t('engineReady') : unavailableTitle}
              </span>}
              <button type="button" onClick={resetCreation} className={ICON} title={t('resetCreateForm')}
                aria-label={t('resetCreateForm')} disabled={Boolean(assisting || composing || describing || hearingLyrics || bedBusy || matchingSections)}>
                <RotateCcw size={16} />
              </button>
            </div>
          </div>
          {onMusicEngineChange && <div className="flex min-w-0 items-center gap-1.5">
            <PickerPill className="min-w-0 flex-1" label={musicStrings.modelFamily} showLabel={false}
              status={<>{modelStateMark}<span className="sr-only">{modelStateText}. </span></>}
              value={modelOptions.find(option => option.value === modelChoice)?.label ?? modelChoice}>
              {close => <>
                {[musicStrings.groupLocal, musicStrings.groupCloud].map(group => {
                  const entries = modelOptions.filter(option => option.group === group);
                  return entries.length > 0 && <div key={group} role="group" aria-label={group} className="mb-1 last:mb-0">
                    <p aria-hidden className="sticky -top-2 z-10 bg-white px-2 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">{group}</p>
                    {entries.map(option => <PickerOption key={option.value} value={option.value} selected={option.value === modelChoice}
                      name={option.label} hint={[modelHints[option.value.replace(/^(audio|hotstep):/, '')], option.experimental && musicStrings.experimental].filter(Boolean).join(' · ') || undefined}
                      side={option.ready === false ? musicStrings.needsDownload : undefined}
                      mark={option.value === modelChoice ? <Check size={14} className="text-pink-500" aria-hidden /> : undefined}
                      onPick={() => { chooseModelFamily(option.value); close(); }} />)}
                  </div>;
                })}
              </>}
            </PickerPill>
            {modelHasSettings && <PickerPill key={modelSettingsKey} kind="dialog" className="min-w-0 max-w-[45%] shrink" label={settingsShowsEngine ? musicStrings.engineShort : musicStrings.modelSettings}
              showLabel={settingsShowsEngine} align="right" value={settingsValue}>
              {() => <div className="space-y-3 p-1">{modelSettings}</div>}
            </PickerPill>}
          </div>}

          {yue && !serviceDown && setup?.ready && <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-zinc-500">{enginePaused ? engineControl.paused : ready ? t('engineReady') : unavailableTitle}</span>
            <SecondaryButton disabled={engineAction || (!enginePaused && (generationPaused || queueBusy))} onClick={() => void changeEnginePause()}>
              {enginePaused ? engineControl.resume : engineControl.pause}
            </SecondaryButton>
          </div>}
          {onMusicEngineChange && nativeEngine && !serviceDown && native.profile?.ready && <div className="flex items-center justify-between gap-2">
            <span role="status" className="text-xs text-zinc-500">{nativeUnloaded ? engineControl.paused : nativePrepared ? (nativeOnDemand ? extra.readyOnDemand : t('engineReady')) : nativeStrings.loading}</span>
            <SecondaryButton disabled={pair.sending || pair.busy || queueBusy || generationPaused} onClick={() => nativePrepared ? void pair.unload() : pair.select()}>
              {nativePrepared ? engineControl.pause : engineControl.resume}
            </SecondaryButton>
          </div>}
          {onMusicEngineChange && !(yue && setup?.engine_error) && (pair.sending || pair.error || (pair.matching && pair.status
            && (pair.busy || pair.status.stage === 'error' || (pair.status.stage === 'needs_install' && !native.profile?.installable && !yue)))) && (
            <div className="space-y-2 text-xs">
              {pair.sending && !(pair.matching && pair.busy) && <WorkProgress label={pairText.checking_files} percent={null} />}
              {pair.matching && pair.busy && pair.status && <WorkProgress label={pairText[pair.status.stage]} percent={null} elapsedMs={pair.status.elapsed_ms} />}
              {(pair.error || pair.status?.stage === 'error' || pair.status?.stage === 'needs_install') && (
                <ErrorNote text={engineErrorText(pair.status?.error_code, language) ?? pairText.error}
                  detail={pair.error ?? pair.status?.error}
                  hint={<span className="inline-flex flex-wrap gap-1.5">
                    {pairSource && <SecondaryButton disabled={pair.sending} onClick={pair.select}>{pairText.retry}</SecondaryButton>}
                    {pair.status?.active && <SecondaryButton disabled={pair.sending} onClick={returnToActivePair}>{pairText.back}</SecondaryButton>}
                  </span>} />
              )}
              {waitingJobId && onCancelJob && (
                <SecondaryButton disabled={cancellingPairJob || pair.sending} onClick={() => void cancelPairJob(waitingJobId)}>{pairText.cancelSong}</SecondaryButton>
              )}
            </div>
          )}
          {!yue && adapters.some(adapter => !adapter.disabled) && (
            <p role="status" className="text-xs text-zinc-500">
              {pairText.loraKept} {adapters.filter(adapter => !adapter.disabled).map(adapter => adapter.id).join(', ')}
            </p>
          )}
          {!yue ? (
            <>
              {nativeEngine ? nativeCardNeeded && (
                <Card title={nativeStrings.model}>
                  <div className="space-y-2" data-create-field="model">
                    {native.loading && <p role="status" className="text-xs">{nativeStrings.loading}</p>}
                    {native.error && <ErrorNote text={failText.profiles} detail={nativeStrings.error} action={{ label: createText.retry, run: native.refresh }} />}
                    {!native.loading && !native.error && !native.installed && !nativeSets && !native.profile?.installable && <p role="status" className="text-xs">{nativeStrings.engineMissing}</p>}
                    {!native.loading && !native.error && native.installed && native.adapterRuntimeUpdate && nativeSets &&
                      <NativeMusicRuntimeInstall key={musicEngine} engine={musicEngine} update onInstalled={native.refresh} />}
                    {!native.loading && !native.error && nativeSets && native.profiles.length > 0 &&
                      <NativeModelSetPicker key={musicEngine} engine={musicEngine} name={profileMusicEngines[musicEngine]}
                        profiles={native.profiles} selected={native.profile} engineInstalled={native.installed}
                        onSelect={id => { native.select(id); pair.select(); }} onChanged={refreshNativeChoice} onReady={pair.select} />}
                    {!native.loading && !native.error && native.profiles.length === 0 && native.installed && <p className="text-xs">{nativeStrings.empty}</p>}
                    {native.originalModels && (
                      <div className="space-y-1 text-xs" role="status">
                        <p>{nativeStrings.chooseLegacyProfile}</p>
                        <ul className="break-all">{native.originalModels.map(model => <li key={model}>{model}</li>)}</ul>
                      </div>
                    )}
                    {native.profiles.length > 0 && !nativeSets && (!onMusicEngineChange || !nativeOnDemand) && (
                      <Select<string> label={nativeStrings.model} inputClassName={CONTROL} value={native.profile?.id ?? ''}
                        onChange={id => { native.select(id); pair.select(); }}
                        options={[{ value: '', label: musicStrings.choose }, ...native.profiles.map(profile => ({ value: profile.id, label: `${profile.label}${(!native.installed || !profile.ready) ? ` — ${nativeStrings.unavailable}` : ''}` }))]} />
                    )}
                    {native.profile?.status === 'experimental' && <p className="text-xs">{nativeStrings.experimental}</p>}
                    {native.profile && !native.ready && !nativeSets && !native.profile.installable &&
                      <p role="status" className="text-xs">{nativeStrings.unavailable}</p>}
                    {recipeInstall && native.profile?.installable && !native.ready && !filterInstalling && !extraInstalling &&
                      <AudioCppModelInstall key={native.profile.id} model={native.profile.id} bytes={native.profile.missing_bytes ?? native.profile.total_bytes}
                        target={{ catalogue: managedRecipe(nativeEngine) ? recipeCatalogue(nativeEngine) : '/v1/music/native/hotstep/profiles', installPath: recipeInstall, label: `${recipe.title} · ${recipe.variant}` }}
                        language={language} onInstalled={refreshNativeChoice} />}
                    {hotstepHeart && native.profile?.installable && !native.ready &&
                      <AudioCppModelInstall key={hotStepHeartmulaProfile} model={hotStepHeartmulaProfile} bytes={native.profile.missing_bytes ?? 0}
                        language={language} onInstalled={refreshNativeChoice} />}
                    {hotstepSa3 && native.profile?.installable && !native.ready &&
                      <AudioCppModelInstall key={hotStepSa3Profile} model={hotStepSa3Profile} bytes={native.profile.missing_bytes ?? 0}
                        licenseUrl="https://huggingface.co/scragnog/HOT-Step-CPP-StableStep" language={language} onInstalled={refreshNativeChoice} />}
                    {hotstepMiniMax && native.profile?.installable && !native.ready &&
                      <AudioCppModelInstall key={hotStepMiniMaxProfile} model={hotStepMiniMaxProfile} bytes={native.profile.missing_bytes ?? 0}
                        licenseUrl={native.profile.license_url} language={language} onInstalled={refreshNativeChoice} />}
                    {hotstepAce && native.profile?.installable && !native.ready &&
                      <AudioCppModelInstall key={hotStepAceProfile} model={hotStepAceProfile} bytes={native.profile.missing_bytes ?? 0}
                        licenseUrl={native.profile.license_url} language={language} onInstalled={refreshNativeChoice} />}
                    {hotstepYue && native.profile?.installable && !native.ready &&
                      <AudioCppModelInstall key={hotStepYueProfile} model={hotStepYueProfile} bytes={native.profile.missing_bytes ?? 0}
                        licenseUrl={native.profile.license_url} language={language} onInstalled={refreshNativeChoice} />}
                    {audioFamily && native.profile?.installable && !native.ready && !extraInstalling &&
                      <AudioCppModelInstall key={audioFamily} model={audioFamily} bytes={native.profile.missing_bytes ?? native.profile.total_bytes}
                        target={{ catalogue: '/v1/music/audio-cpp/models', installPath: '/v1/music/audio-cpp/models/install', label: native.profile.label.split(' · ')[0] }}
                        licenseUrl={mulaCover || recipe ? undefined : native.profile.license_url} language={language} onInstalled={refreshNativeChoice} />}
                    {vevo2 && native.profile?.model_directory && <Vevo2ModelDirectory
                      key={native.profile.configured_directory ?? ''}
                      directory={native.profile.configured_directory ?? ''}
                      licenseUrl={native.profile.installable ? undefined : native.profile.license_url} onChanged={refreshNativeChoice} />}
                  </div>
                </Card>
              ) : <Card title={musicStrings.model}><div data-create-field="cloud-model">
                {provider.isError ? <ErrorNote compact text={failText.catalog} action={{ label: musicStrings.refresh, run: () => void provider.refetch() }} />
                  : provider.isPending ? <p role="status" className="text-xs">{musicStrings.loading}</p>
                    : !configured ? (
                      <div className="space-y-2 text-xs">
                        <p>{musicStrings.keyMissing}</p>
                        <button type="button" className="text-pink-600 underline dark:text-pink-300"
                          onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'cloud' }))}>
                          {musicStrings.openCloudSettings}
                        </button>
                      </div>
                    ) : musicCatalog.state === 'idle' || musicCatalog.state === 'loading' ? (
                      <p role="status" className="text-xs">{musicStrings.loading}</p>
                    ) : (
                      <div className="space-y-2">
                        {musicCatalog.state === 'error' ? <ErrorNote compact text={failText.catalog} action={{ label: musicStrings.refresh, run: requestCatalogRefresh }} />
                          : musicModels.length === 0 ? <p role="status" className="text-xs">{musicStrings.empty}</p>
                            : !onMusicEngineChange && <Combobox label={musicStrings.model} inputClassName={CONTROL}
                                value={selectedMusicModel?.id ?? ''} onChange={id => { changeMusicModel(id); pair.select(); }}
                                options={[{ value: '', label: musicStrings.choose }, ...musicModels.map(model => ({ value: model.id, label: model.name || model.id }))]} />}
                        {modelParameters.length > 0 && <div className="grid grid-cols-2 gap-2">
                          {modelParameters.map(key => {
                            const field = openRouterMusicFields[key];
                            return <label key={key} className="min-w-0 text-xs">
                              {t(field.label)}
                              <input type="number" aria-label={t(field.label)} min={field.min} max={field.max} step={field.step}
                                placeholder={t('auto')} value={modelDraft[key] ?? ''} aria-invalid={invalidParameters.includes(key)}
                                className={CONTROL + ' mt-1'}
                                onChange={event => {
                                  const value = event.target.value;
                                  setMusicParameterDrafts(previous => ({
                                    ...previous, [musicModelId]: { ...previous[musicModelId], [key]: value },
                                  }));
                                }} />
                            </label>;
                          })}
                        </div>}
                        <button type="button" onClick={requestCatalogRefresh} className="text-xs text-pink-600 underline dark:text-pink-300">
                          {musicStrings.refresh}
                        </button>
                      </div>
                    )}
                {issueAt('cloud-model')}
              </div></Card>}
              {recipe && <RecipeAttribution recipe={recipe} />}
              {aceEngine && aceTask.task === 'text2music' && <AceSongIdea idea={aceIdea} onIdea={setAceIdea} planning={acePlanning} ready={native.ready}
                onPlan={(mode, idea) => void planAce(mode, idea)} onCancel={cancelAcePlan} undo={!acePlanning && aceUndo?.mode === 'inspire'} onUndo={undoAcePlan}
                onCreate={idea => void planAce('inspire', idea, true)}
                card={(title, body, actions) => <Card title={title} actions={actions}>{body}</Card>} />}
              {mulaCover && <Card title={mulaCoverTitle(language)}>
                <div data-create-field="cover"><MuLaCoverFields value={mulaCoverDraft.original}
                  onChange={(original, abc) => setMulaCoverDraft(previous => previous.original === original ? previous : { original, abc })}
                  onInstall={native.refresh}
                  missingSoxr={native.profile?.missing.includes('libsoxr') === true} controlClassName={CONTROL} /></div>
                {issueAt('cover')}
              </Card>}
              {hotstep && <Card title={mulaCoverTitle(language)}>
                <div data-create-field="cover"><HotStepCoverFields draft={mulaCoverDraft} onChange={setMulaCoverDraft} ready={native.ready}
                  refresh={native.refresh} controlClassName={CONTROL} /></div>
                {issueAt('cover')}
              </Card>}
              {magenta && <Card title={magentaTitle(language)}>
                <div data-create-field="magenta"><MagentaFields value={magentaOptions} onChange={setMagentaOptions} tracks={magentaTracks} controlClassName={CONTROL} /></div>
                {issueAt('magenta')}
              </Card>}
              {(soulx || vevo2) && <Card title={formCardStrings[language].voiceMelody}>
                <div data-create-field="voice">
                {soulx && <SoulXSingerFields key={audioFamily} conversion={soulxConversion} value={soulxInputs} onChange={setSoulxInputs} controlClassName={CONTROL} />}
                {vevo2 && <Vevo2SingingFields value={vevoReferences} onChange={setVevoReferences} controlClassName={CONTROL} />}
                </div>
                {issueAt('voice')}
              </Card>}
              <Card title={!hasStyleField ? t('title') : miniMaxEngine ? mmText.captionStructured : tt('styleCardTitle')}
                actions={hasStyleField ? expandTextButton('style') : undefined}>
                <input value={name} onChange={event => typeName(event.target.value)} placeholder={t('untitled')}
                  aria-label={t('untitled')} className={CONTROL + ' mb-2'} />
                {miniMaxEngine ? <>
                  <p className="mb-2 text-[11px] leading-4 text-zinc-500">{mmText.captionStructuredHint}</p>
                  <div className="space-y-2" data-create-field="style">
                    {captionFields.map(([key, label, placeholder]) => (
                      <label key={key} className="block">
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</span>
                        <AutoTextarea className={CONTROL} value={mmPanes[key]} onChange={event => setMmPane(key, event.target.value)} placeholder={placeholder} aria-label={label} />
                      </label>
                    ))}
                  </div>
                </> : hasStyleField && <AutoTextarea className={CONTROL} value={style} onChange={event => setStyle(event.target.value)}
                  placeholder={tt('stylePlaceholder')} aria-label={tt('styleCardTitle')} data-create-field="style" />}
                {recipe && hasStyleField && !style.trim() && <RecipePromptExamples recipe={recipe} onPick={setStyle} />}
                {issueAt('style')}
              </Card>
              {miDasheng ? <Card title={formCardStrings[language].scene}><div data-create-field="scene"><MiDashengFields value={scene} onChange={setScene} controlClassName={CONTROL} /></div>{issueAt('scene')}</Card> : hasLyricsField && <Card title={t('lyrics')}
                actions={<>{expandTextButton('lyrics')}{miniMaxEngine ? <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${overBudget ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300' : 'bg-zinc-200/70 text-zinc-500 dark:bg-white/10 dark:text-zinc-400'}`}
                  title={promptQuery.error ? `${mmText.promptBudget} — ${promptQuery.error.message}` : promptCheck?.exact === false ? `${mmText.promptBudget} — ${mmText.promptBudgetEstimated}` : mmText.promptBudget}>
                  {mmText.promptBudgetShort} {promptQuery.error ? '!' : promptCheck ? `${promptCheck.exact ? '' : '≈'}${promptCheck.tokens} / ${promptCheck.limit}` : '…'}
                </span> : null}</>}>
                {recipe?.lyrics && <Switch checked={skipRecipeVocals} onChange={setSkipRecipeVocals}
                  label={tt('instrumentalOnly')} hint={recipeText[language].instrumental} />}
                <AutoTextarea className={CONTROL} value={lyrics} disabled={Boolean(recipe && skipRecipeVocals)} onChange={event => setLyrics(event.target.value)} {...lyricsAltCodeHandlers}
                  aria-label={t('lyrics')} data-create-field="lyrics" />
                {issueAt('lyrics')}
                {overBudget && <FieldError>{mmText.promptTooLong}</FieldError>}
                {promptCheck?.issues.filter(issue => issue.code !== 'prompt_too_long').map(issue => (
                  <div key={`${issue.code}-${issue.line ?? 0}`} className="mt-1.5"><Notice variant="plain" text={issue.code === 'words_on_tag_line'
                      ? mmText.lyricsWordsOnTagLine.replace('{line}', String(issue.line)).replace('{text}', () => issue.text ?? '')
                      : mmText.captionVocalGenderMissing} /></div>
                ))}
              </Card>}
              {(packedYue || recipe?.abc) && scoreCard}
              {aceEngine && <div data-create-field="ace"><AceTaskControls value={aceTask} onChange={setAceTask} profileReady={native.ready} dit={effectiveAceDit}
                onPickDit={aceDitDownload.select} listening={aceListening} onListen={what => void listenAce(what)}
                card={(title, body, actions) => <Card title={title} actions={actions} fold="ace-source" foldedByDefault={aceTask.task === 'text2music'}>{body}</Card>} />{issueAt('ace')}</div>}
              {aceEngine && <AceStudioFields value={aceStudio} onChange={setAceStudio} kind={ditKind(effectiveAceDit)} task={aceTask.task}
                planning={acePlanning} ready={native.ready} canFormat={Boolean(style.trim() || lyrics.trim())} onPlan={(mode, idea) => void planAce(mode, idea)}
                onCancel={cancelAcePlan}
                undo={acePlanning ? null : aceUndo?.mode ?? null}
                onUndo={undoAcePlan}
                adapters={selectedNativeAdapters.some(adapter => !adapter.disabled)}
                card={(title, body, actions) => <Card title={title} actions={actions} fold={`ace-${title}`} foldedByDefault>{body}</Card>} />}
              {(aceEngine || miniMaxEngine) && native.profile && <AdapterPicker
                key={nativeEngine} value={selectedNativeAdapters} onChange={aceEngine ? setAceAdapters : setMiniMaxAdapters} iconClass={ICON}
                nativeLibrary={{ installed: installedNativeAdapters, slots: [
                  { id: 'dit', role: 'sound' }, ...(miniMaxEngine ? [{ id: 'lm', role: 'composition' }] : []),
                ], model: null }}
                frame={(title, icon, actions, body) => <Card title={title} icon={icon} actions={actions} fold="native-lora" foldedByDefault={!selectedNativeAdapters.some(adapter => !adapter.disabled)}>{body}</Card>}
              />}
              {miniMaxEngine && native.profile?.ready && <Card title={mmText.componentOverride} fold="minimax-components" foldedByDefault={Object.keys(mmComponents).length === 0}>
                <MiniMaxComponents value={mmComponents} onChange={setMmComponents} setFiles={native.profile.roles} />
              </Card>}
              {hotstepHeart && <HotStepSa3Controls value={hotstepHeartDraft} onChange={setHotstepHeartDraft}
                adapters={native.profile?.adapters ?? []} control={CONTROL} language={language} hasSampler={false} />}
              {hotstepSa3 && <HotStepSa3Controls value={hotstepSa3Draft} onChange={setHotstepSa3Draft}
                adapters={native.profile?.adapters ?? []} control={CONTROL} language={language} />}
              {(nativeEngine && native.profile && !packedYue && !recipe?.abc && abc.trim() || mulaCover && mulaCoverDraft.abc.trim()) && <p role="status" className="text-xs text-zinc-500 dark:text-zinc-400">{nativeStrings.scoreKept}</p>}
              {nativeEngine && (native.profile || native.originalModels || flash) && (
                <Card title={nativeStrings.settings} fold="native-settings" foldedByDefault={!recipe && !mulaCover && !flash}
                  foldedContent={continuation?.issue ? <>
                    {durationControl}
                    <p role="alert" className="text-xs text-red-600 dark:text-red-400">{flashExtras[language][continuation.issue]}</p>
                  </> : durationControl}
                  keepMounted={flash ?
                    <FlashExtras key={`${flash.extra.id}:${flash.model}`} {...flash} refreshing={native.loading}
                      continuation={continuation}
                      style={style} lyrics={lyrics} instrumental={!flash.recipe.lyrics || skipRecipeVocals}
                      control={CONTROL} onChange={native.setParameters} onInstalled={native.refresh} />
                    : continuation ? <ContinuationExit issue={continuation.issue} onChange={native.setParameters} />
                    : recipeInstall && native.profile && filterMissing && (filterInstalling || native.ready) &&
                    <AudioCppModelInstall key={`hissyfilter:${native.profile.id}`} secondary model={native.profile.id}
                      canInstall={!offlineAdapter} installDisabled={filterInstalling}
                      bytes={filter.missing_bytes} language={language} onInstalled={native.refresh}
                      target={{ catalogue: hotstepCatalogue, installPath: recipeInstall, label: hissReduction[language], hissyfilter: true }} />}>
                  {!(flash && !recipe) && <div data-create-field="parameters">
                  {recipe && <MusicRecipeControls recipe={recipe} draft={recipeDraft} adapters={recipeAdapters}
                    separateDuration={flashDuration}
                    adapterSlots={native.profile?.adapter_slots}
                    invalid={invalidRecipeFields} control={CONTROL}
                    onChange={patch => native.setParameters(flashDuration ? { auto_duration: recipeAutoDuration, ...patch } : patch)}
                    directory={native.profile?.model_directory} onRefresh={native.refresh} />}
                  {composeEngine && native.ready && native.profile && <FlashCompose
                    engine={composeEngine} model={native.profile.id} language={language} request={composeRequest}
                    canScore={composeEngine === 'audio.cpp' && parameters?.generate_score === true
                      && (!abc.trim() || abc === inactiveScore)} />}
                  {(heartMuLa || stableAudio) && <div className="mb-3">
                    {heartMuLa && <HeartMuLaControls values={heartSettings} onChange={setHeartSettings} language={language} />}
                    {stableAudio && <StableAudioControls value={stableSettings} onChange={setStableSettings} language={language} />}
                  </div>}
                  <div className="grid grid-cols-2 gap-2">
                    {durationControl}
                    {nativeControls.filter(([key]) => recipe
                      ? Object.hasOwn(controlRanges, key) && !(flashDuration && key === 'duration_seconds')
                      : (vevo2 || soulx) ? key === 'seed' : !(miDasheng || magenta) || key !== 'steps').map(([key, label]) => (
                      <label key={key} className="space-y-1 text-xs">
                        <span className="flex items-center gap-1">{label}{generationHint(key, language) && <Hint text={generationHint(key, language)!} />}</span>
                        <input type="number" step={key === 'steps' || key === 'seed' || key === 'lm_seed' || key === 'lm_top_k' ? 1 : 'any'}
                          aria-describedby={miDasheng && key === 'duration_seconds' ? durationHintId : undefined}
                          aria-invalid={invalidControls.includes(key) || undefined}
                          min={controlRanges[key]?.min ?? (miniMaxH3 && key === 'duration_seconds' || key === 'lm_top_k' ? 1 : ['lm_cfg', 'dit_cfg', 'fade_in', 'fade_out'].includes(key) ? 0 : undefined)}
                          max={controlRanges[key]?.max ?? (miniMaxH3 && key === 'duration_seconds' ? 20 : undefined)}
                          className={CONTROL} value={native.settings[key] ?? ''}
                          placeholder={recipe && key === 'duration_seconds' ? String(recipe.default_seconds) : recipe && key === 'seed' ? randomSeedPlaceholder[language]
                            : miniMaxH3 && key === 'duration_seconds' ? '4'
                            : (key === 'seed' || key === 'lm_seed') && (nativeEngine === 'acestep-cpp' || nativeEngine === 'minimaxmusic-cpp') ? randomSeedPlaceholder[language]
                            : nativeStrings.default}
                          onChange={event => native.set(key, event.target.value)} />
                      </label>
                    ))}
                    {miDasheng && <p id={durationHintId} className="col-span-2 text-xs text-zinc-500">{miDashengDuration.hint}</p>}
                    {nativeEngine === 'minimaxmusic-cpp' && native.settings.output_format === 'mp3' && <label className="space-y-1 text-xs">
                      <span>{t('mp3Bitrate')}</span>
                      <input type="number" min={32} max={320} step={1} className={CONTROL} placeholder="320"
                        value={native.settings.mp3_bitrate ?? ''} onChange={event => native.set('mp3_bitrate', event.target.value)} />
                    </label>}
                    {nativeEngine !== 'acestep-cpp' && (
                      <label className="space-y-1 text-xs">
                        <span>{t('outputFormat')}</span>
                        <Select<string> label={t('outputFormat')} inputClassName={CONTROL} value={miniMaxOutputFormat(native.settings.output_format)}
                          onChange={format => native.set('output_format', format)}
                          options={[{ value: 'flac', label: 'FLAC' }, { value: 'mp3', label: 'MP3' }, { value: 'wav32', label: createLocale.audioFormatWavFloat32 }]} />
                      </label>
                    )}
                  </div>
                  {audioPlanning && <fieldset className="mt-3 space-y-2" aria-label={yueSamplingStrings[language].plan}>
                    <SamplingSelector stage="abc_sampling" value={audioAbcSampling} onChange={setAudioAbcSampling} strings={yueSamplingStrings[language]} />
                    <SamplingGrid value={audioAbcSampling} onChange={setAudioAbcSampling} t={t as never} language={language} invalid={invalidPlan} />
                  </fieldset>}
                  {hotstepYue && <div className="mt-3">
                    <Field label={tt('semanticTokens')} hint={tt('semanticTokensHint')}>
                      <AutoTextarea aria-label={tt('semanticTokens')} aria-invalid={!!codesError}
                        value={semanticTokens} minRows={2} spellCheck={false} placeholder="0, 123, 32767"
                        onChange={event => setSemanticTokens(event.target.value)}
                        className={`${CONTROL} resize-none font-mono text-[11px] aria-invalid:border-red-500`} />
                    </Field>
                    {codesError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{codesError}</p>}
                  </div>}
                  {audioCppYue && <div className="mt-3">
                    <AudioYueCodes language={language} label={tt('semanticTokens')} value={semanticTokens}
                      mode={audioMode} frameLimit={audioFrameLimit} onChange={setSemanticTokens}
                      onMode={mode => setCodes({ engine: musicEngine, value: semanticTokens, mode })} />
                  </div>}
                  {audioPerformance && <fieldset className="mt-3 space-y-2" aria-label={yueSamplingStrings[language].reading}>
                    <SamplingSelector stage="semantic_sampling" value={audioSemanticSampling} onChange={setAudioSemanticSampling} strings={yueSamplingStrings[language]} />
                    <SamplingGrid value={audioSemanticSampling} onChange={setAudioSemanticSampling} t={t as never} language={language}
                      maxTokensCap={audioFrameLimit} invalid={invalidPerformance} />
                  </fieldset>}
                  {issueAt('parameters')}
                  </div>}
                </Card>
              )}
            </>
          ) : <>
          {onMusicEngineChange && !serviceDown && setup?.ready === false && <Card title={nativeStrings.model}>
            <YueModelSetPicker onChanged={() => { void setupQuery.refetch(); pair.select(); }} />
          </Card>}
          {serviceDown ? (
            <ErrorNote compact text={t('serviceUnavailable')} hint={t('serviceUnavailableHint')} />
          ) : !ready && setup?.ready !== false && (
            <Notice title={t('localGenerationUnavailable')} text={unavailableHint}
              action={enginePaused && !engineAction ? { label: engineControl.resume, run: () => void changeEnginePause() } : undefined} />
          )}

          <div className="flex items-center rounded-lg border border-zinc-300 bg-zinc-200 p-1 dark:border-white/5 dark:bg-black/40" role="tablist">
            {(['studio', 'cover', 'simple'] as const).map(value => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={mode === value}
                onClick={() => selectMode(value)}
                className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all ${mode === value ? 'bg-white text-black shadow-xs dark:bg-zinc-800 dark:text-white' : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-300'}`}
              >
                {value === 'studio' ? t('studioMode') : value === 'cover' ? tt('coverMode') : t('simpleMode')}
              </button>
            ))}
          </div>

          {mode === 'simple' && !assistantReady && (
            <Card title={t('songIdea')}>
              <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('assistantNeedsModel')}</p>
              <p className="mt-2 text-[11px] leading-4 text-zinc-500">{t('assistantHint')}</p>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models:assistant' }))}
                className="mt-3 inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:border-pink-400 hover:text-pink-600 dark:border-white/15 dark:text-zinc-300"
              >
                <Settings2 size={13} />
                {t('setUpAssistant')}
              </button>
            </Card>
          )}

          {mode === 'simple' && assistantReady && (
            <Card title={t('songIdea')}>
              <AutoTextarea
                value={assistInstruction}
                minRows={3}
                onChange={event => setAssistInstruction(event.target.value)}
                placeholder={t('songIdeaPlaceholder')}
                className={`${CONTROL} resize-none`}
              />
              <p className="mt-2 text-[11px] leading-4 text-zinc-500">{t('songIdeaHint')}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Field label={writingText.language}><Combobox label={writingText.language} inputClassName={CONTROL} value={writerLanguage} onChange={setWriterLanguage}
                  options={[{ value: '', label: writingText.auto }, ...LYRIC_LANGUAGES.map(lang => ({ value: lang.code, label: lang.native, search: lang.name }))]} /></Field>
                <Field label={writingText.lines}><Select<string> label={writingText.lines} inputClassName={CONTROL} value={writerLines} onChange={setWriterLines}
                  options={[{ value: '', label: writingText.auto }, ...[8, 16, 24, 32].map(lines => ({ value: String(lines), label: String(lines) }))]} /></Field>
              </div>
              <div className="mt-3"><Field label={writingText.instructions}><AutoTextarea className={`${CONTROL} resize-none`} minRows={2} value={writerExtra} onChange={event => setWriterExtra(event.target.value)} /></Field></div>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                {assisting === 'all' && <SecondaryButton onClick={stopAssistant}><Square size={13} aria-hidden />{t('cancelDownload')}</SecondaryButton>}
                <SecondaryButton onClick={() => void askAssistant('all')} disabled={assisting !== null || !assistInstruction.trim()}>
                  {assisting === 'all' ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Wand2 size={14} aria-hidden />}
                  {assisting === 'all' ? `${t('assistantWriting')} · ${assistSeconds} ${t('secondsShort')}` : t('writeEverything')}
                </SecondaryButton>
              </div>
            </Card>
          )}

          {mode === 'cover' && (
            <Card title={tt('coverTitle')} icon={<AudioLines size={13} />}>
              <Switch checked={coverMelodyOnly} onChange={setCoverMelodyOnly} label={tt('coverMelodyOnly')} hint={tt('coverMelodyOnlyHint')} />
              {!transcriberReady && (
                <div className="mt-3"><Notice text={tt('transcriberMissing')}
                  action={onOpenEngines ? { label: `${enginePageStrings[language][0]} ↗`, run: () => onOpenEngines(musicEngine) } : undefined} /></div>
              )}
              <input
                ref={audioFile}
                type="file"
                accept={MIDI_EXTENSIONS.join(',') + ',audio/midi,audio/x-midi'}
                className="hidden"
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  if (isMidiFile(file.name)) {
                    const signal = beginCoverRead();
                    void file.arrayBuffer().then(buffer => {
                      if (signal.aborted) return;
                      const bytes = new Uint8Array(buffer);
                      let raw = '';
                      for (let index = 0; index < bytes.length; index += 0x8000) raw += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
                      setMidiCover({ name: file.name, data: btoa(raw) });
                    }).catch(reason => { if (!signal.aborted) setError(failText.midiFile, reason); });
                  } else {
                    readCoverRecording(file);
                  }
                }}
              />
              <div className="mt-3">
                <SoundSource place="cover" label={tt('coverPickRecording')} disabled={!transcriberReady || transcribing !== null}
                  value={coverSongId ? { songId: coverSongId, title: coverSource, origin: 'library' } : null}
                  onChange={pick => { if (pick) coverFromSong(pick.songId, pick.title || pick.song?.title || '', pick.song?.lyrics); }} />
                <p className="mt-1 text-[11px] leading-4 text-zinc-500">{tt('coverFromLibraryHint')}</p>
              </div>
              {transcribing !== null && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300"><Loader2 size={13} className="animate-spin" />{`${tt('transcribing')} · ${transcribing}`}</p>}
              {coverRetry && <div className="mt-2">
                <Notice text={tt('scoreRecognitionStopped')} action={{ label: createText.retry,
                  run: () => void runTranscription(coverRetry.source, coverRetry.melodyOnly, coverRetry.name), disabled: !transcriberReady }} />
              </div>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <SecondaryButton onClick={() => audioFile.current?.click()} disabled={transcribing !== null}>
                  <Upload size={13} aria-hidden />{tt('coverPickMidi')}
                </SecondaryButton>
                <WindowAudioCapture disabled={!transcriberReady || transcribing !== null} onRecording={readCoverRecording} />
              </div>
              {(coverFile || coverSongId) && (
                <button type="button" disabled={hearingLyrics} aria-busy={hearingLyrics}
                  onClick={() => (lyrics.trim() ? setConfirmHearLyrics(true) : void hearLyrics())}
                  className="mt-2 inline-flex items-center gap-2 rounded-md border border-zinc-200 px-2 py-1 text-xs disabled:opacity-50 dark:border-white/10"
                  title={t('recogniseFromSourceHint')}
                >
                  {hearingLyrics ? <Loader2 size={14} className="animate-spin" /> : <Ear size={14} />}
                  {t('recogniseFromSource')}
                </button>
              )}
              {heardFromMix && <div className="mt-2"><Notice tone="info" variant="plain" text={toolResultStrings[language].heardFromMix} /></div>}
              <ConfirmDialog
                isOpen={confirmHearLyrics}
                title={t('recogniseFromSource')}
                message={t('recogniseFromSourceReplace')}
                confirmLabel={t('recogniseFromSource')}
                onConfirm={() => { setConfirmHearLyrics(false); void hearLyrics(); }}
                onCancel={() => setConfirmHearLyrics(false)}
              />
              {coverAudio && (
                <div className="mt-3 flex items-center gap-3 rounded-lg border border-zinc-100 bg-zinc-50 p-2 dark:border-white/5 dark:bg-white/3">
                  <audio
                    key={coverAudio}
                    ref={coverPlayer}
                    src={coverAudio}
                    preload="metadata"
                    onLoadedMetadata={event => setCoverDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
                    onTimeUpdate={event => setCoverTime(event.currentTarget.currentTime)}
                    onPlay={() => setCoverPlaying(true)}
                    onPause={() => setCoverPlaying(false)}
                    onEnded={() => setCoverPlaying(false)}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const player = coverPlayer.current;
                      if (!player) return;
                      player.volume = coverVolume;
                      if (player.paused) void player.play();
                      else player.pause();
                    }}
                    title={tt('coverListen')}
                    className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-orange-500 to-pink-600 text-white shadow-lg shadow-pink-500/20 transition-transform hover:scale-105"
                  >
                    {coverPlaying ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">{coverSource}</span>
                      <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">{formatDuration(coverTime)} / {formatDuration(coverDuration)}</span>
                    </div>
                    <AudioWaveform
                      url={coverAudio}
                      currentTime={coverTime}
                      duration={coverDuration}
                      onSeek={fraction => { const player = coverPlayer.current; if (player && coverDuration > 0) player.currentTime = fraction * coverDuration; }}
                    />
                    <PreviewVolume value={coverVolume} onChange={setCoverVolume} />
                  </div>
                </div>
              )}
              {coverSource && !transcribing && abc && (
                <p className="mt-2 text-[11px] text-emerald-600 dark:text-emerald-300">{tt('coverScoreReady')} · {coverSource}</p>
              )}
              {abc && (coverSongId || coverFile) && (
                <div className="mt-3 border-t border-zinc-100 pt-3 dark:border-white/5">
                  <button
                    type="button"
                    disabled={matchingSections || !hasSungLines(lyrics)}
                    onClick={() => {
                      setError(null);
                      setMatchingSections(true);
                      const run = sectionRun.current;
                      void matchSections({ abc, lyrics: lyrics.replace(/\r\n?/g, '\n'), songId: coverSongId, file: coverFile })
                        .then(answer => {
                          if (run !== sectionRun.current) return;
                          if (failed(answer)) setError(karaokeReason(tt, answer.error) ?? failText.sections, answer.error);
                          else setSectionProposal(answer.proposal);
                        })
                        .finally(() => setMatchingSections(false));
                    }}
                    title={tt('coverMatchSectionsHint')}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-200 py-2 text-xs font-semibold text-zinc-700 transition hover:border-pink-300 disabled:opacity-50 dark:border-white/10 dark:text-zinc-200"
                  >
                    {matchingSections ? <Loader2 size={13} className="animate-spin" /> : <ListChecks size={13} />}
                    {matchingSections ? tt('coverMatchingSections') : tt('coverMatchSections')}
                  </button>
                  <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">{tt('coverMatchSectionsHint')}</p>
                  {sectionProposal && (
                    <div className="mt-3 rounded-lg border border-pink-300/40 bg-pink-50/60 p-3 dark:border-pink-500/20 dark:bg-pink-500/5">
                      {sectionProposal.unchanged ? (
                        <p className="text-[11px] text-zinc-600 dark:text-zinc-300">{tt('coverSectionsUnchanged')}</p>
                      ) : (
                        <>
                          <p className="text-[11px] leading-4 text-zinc-700 dark:text-zinc-200">
                            {tt('coverSectionsSummary')
                              .replace('{renamed}', String(sectionProposal.blocks.filter(block => block.status === 'renamed').length))
                              .replace('{copied}', String(sectionProposal.filled.filter(fill => fill.copied_from !== null).length))
                              .replace('{unsure}', String(sectionProposal.blocks.filter(block => block.status === 'unsure').length))}
                          </p>
                          {sectionProposal.blocks.some(block => block.status === 'unsure') && (
                            <div className="mt-1.5"><Notice variant="plain" text={tt('coverSectionsUnsure').replace('{blocks}', sectionProposal.blocks.filter(block => block.status === 'unsure').map(block => block.tag ?? `#${block.index}`).join(', '))} /></div>
                          )}
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            <pre className="max-h-48 overflow-auto rounded-md bg-white/70 p-2 text-[10px] leading-4 text-zinc-500 dark:bg-black/20">{lyrics}</pre>
                            <pre className="max-h-48 overflow-auto rounded-md bg-white/70 p-2 text-[10px] leading-4 text-zinc-800 dark:bg-black/20 dark:text-zinc-100">{sectionProposal.lyrics}</pre>
                          </div>
                        </>
                      )}
                      <div className="mt-2 flex justify-end gap-2">
                        <button type="button" onClick={() => setSectionProposal(null)} className="rounded-md px-3 py-1.5 text-[11px] font-semibold text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/5">
                          {tt('cancel')}
                        </button>
                        {!sectionProposal.unchanged && (
                          <button
                            type="button"
                            onClick={() => { setLyrics(sectionProposal.lyrics); setSectionProposal(null); }}
                            className="rounded-md bg-pink-600 px-3 py-1.5 text-[11px] font-bold text-white hover:brightness-110"
                          >
                            {tt('coverSectionsApply')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {activity.filter(entry => entry.state === 'running').slice(-3).map(entry => (
            <div key={`${entry.song_id}-${entry.kind}`} className="rounded-xl border border-zinc-200 bg-white px-3 py-2 text-[11px] dark:border-white/10 dark:bg-suno-card">
              <div className="flex items-center gap-2">
                <Loader2 size={12} className="animate-spin text-pink-500" />
                <span className="font-semibold text-zinc-700 dark:text-zinc-200">
                  {entry.kind === 'cover' ? t('activityCover') : t('activityKaraoke')}
                </span>
                <span className="min-w-0 flex-1 truncate text-zinc-500">{entry.title}</span>
              </div>
            </div>
          ))}

          {assisting !== null && (
            <div className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-white/10 dark:bg-suno-card">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide">
                <span className="flex items-center gap-1.5 text-pink-600 dark:text-pink-300">
                  <Loader2 size={12} className="animate-spin" />
                  {assistStage === 'sent' ? t('assistStageSent') : assistStage === 'writing' ? t('assistStageWriting') : assistStage === 'done' ? t('assistStageDone') : t('assistStagePreparing')}
                </span>
                <span className="flex items-center gap-2">
                  <span className="tabular-nums text-zinc-400">{assistSeconds} {t('secondsShort')}</span>
                  <button type="button" onClick={stopAssistant} className={ICON} title={t('cancelDownload')}><X size={13} /></button>
                </span>
              </div>
              {assistModel && <p className="mt-1 truncate text-[11px] text-zinc-500">{assistModel}</p>}
              {assistDraft && (
                <pre className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap wrap-break-word rounded-lg bg-zinc-50 p-2 font-mono text-[11px] leading-4 text-zinc-600 dark:bg-black/30 dark:text-zinc-300">
                  {assistDraft.slice(-1200)}
                </pre>
              )}
            </div>
          )}

          <Card
            title={tt('styleCardTitle')}
            fold="style"
            icon={<Music2 size={13} />}
            actions={
              <>
                {expandTextButton('style')}
                <button type="button" onClick={() => (assistantReady ? void askAssistant('style') : openAssistantSetup())} disabled={assistantReady && (assisting !== null)} className={ICON} title={assistantReady ? tt('writeStyle') : t('setUpAssistant')}>
                  {assisting === 'style' ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} className="text-pink-500" />}
                </button>
                <button type="button" onClick={() => setExamplesOpen(open => !open)} className={ICON} title={t('examplePrompt')} aria-expanded={examplesOpen}><Dices size={14} /></button>
                <button type="button" onClick={() => promptFile.current?.click()} className={ICON} title={t('openPrompt')}><FolderOpen size={14} /></button>
                <span className="relative">
                  <button type="button" onClick={() => setSaveMenuOpen(open => !open)} className={ICON} title={t('savePrompt')} aria-expanded={saveMenuOpen}><Save size={14} /></button>
                  {saveMenuOpen && (
                    <span className="absolute right-0 top-full z-20 mt-1 flex overflow-hidden rounded-lg border border-zinc-200 bg-white text-[11px] font-semibold shadow-lg dark:border-white/10 dark:bg-zinc-900">
                      {(['json', 'yaml'] as const).map(format => (
                        <button key={format} type="button" onClick={() => savePrompt(format)} className="px-3 py-1.5 uppercase text-zinc-700 hover:bg-pink-500/10 hover:text-pink-600 dark:text-zinc-200">{format}</button>
                      ))}
                    </span>
                  )}
                </span>
                <button type="button" onClick={reset} className={ICON} title={t('resetPrompt')}><RotateCcw size={14} /></button>
                <input
                  ref={promptFile}
                  type="file"
                  accept={REQUEST_FILE_ACCEPT}
                  className="hidden"
                  onChange={event => { const file = event.target.files?.[0]; if (file) void openPrompt(file); event.target.value = ''; }}
                />
                {yue && <input
                  ref={styleFile}
                  type="file"
                  accept={REQUEST_FILE_ACCEPT}
                  aria-label={createLocale.styleFromFile}
                  className="hidden"
                  onChange={event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void openStyle(file);
                  }}
                />}
              </>
            }
          >
            {(fileProblem?.field === 'prompt' || (yue && styleFileInvalid)) && <FieldError>{t('promptFileInvalid')}</FieldError>}
            {examplesOpen && (
              <div className="mb-3 rounded-lg border border-zinc-200 bg-zinc-50 p-2 dark:border-white/10 dark:bg-black/25">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-500">{tt('officialExamples')} · {EXAMPLES.length}</span>
                  <button type="button" onClick={() => loadExample()} className="inline-flex items-center gap-1 text-[11px] font-semibold text-pink-600 hover:text-pink-500 dark:text-pink-300"><Dices size={12} />{tt('randomExample')}</button>
                </div>
                {yue && (
                  <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px]">
                    <button type="button" onClick={() => styleFile.current?.click()}
                      className="text-left font-semibold text-pink-600 hover:underline dark:text-pink-300">
                      {createLocale.styleFromFile}
                    </button>
                    <span className="text-zinc-500 dark:text-zinc-400">{createLocale.styleFromFileHint}</span>
                  </div>
                )}
                <div className="grid max-h-52 grid-cols-2 gap-1 overflow-y-auto custom-scrollbar">
                  {EXAMPLES.map(example => (
                    <button
                      key={example.id}
                      type="button"
                      onClick={() => loadExample(example.id)}
                      className="truncate rounded-md px-2 py-1 text-left text-[11px] text-zinc-600 transition-colors hover:bg-white hover:text-black dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white"
                      title={example.style}
                    >
                      {example.cover && <span className="mr-1 rounded-sm bg-pink-500/15 px-1 text-[10px] font-bold uppercase text-pink-600 dark:text-pink-300">{tt('coverBadge')}</span>}
                      {example.title}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <input
              value={name}
              onChange={event => typeName(event.target.value)}
              placeholder={t('untitled')}
              aria-label={t('untitled')}
              className="w-full border-0 bg-transparent p-0 text-lg font-bold text-zinc-900 outline-hidden placeholder:text-zinc-300 dark:text-white dark:placeholder:text-zinc-600"
            />
            <AutoTextarea
              value={style}
              minRows={3}
              maxRows={8}
              onChange={event => setStyle(event.target.value)}
              placeholder={tt('stylePlaceholder')}
              aria-label={tt('styleCardTitle')}
              data-create-field="style"
              aria-describedby={styleHints.length ? styleHintsId : undefined}
              className={`${CONTROL} mt-3 resize-none overflow-y-auto leading-5 custom-scrollbar`}
            />
            {issueAt('style')}
            <p className="mt-2 text-[11px] leading-4 text-zinc-500">{tt('styleHint')}</p>
            {styleHints.length > 0 && <details className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">
              <summary className="cursor-pointer">{styleAdvice[language].title} ({styleHints.length})</summary>
              <ul id={styleHintsId} className="mt-1 list-disc space-y-1 ps-5">
                {styleHints.map(item => <li key={item.rule}>{item.hint}</li>)}
              </ul>
            </details>}
            <SongTextParts kind="style" value={style} onChange={setStyle} />
            {mode === 'cover' && (coverSongId || coverFile) && (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => void describeByEar()} disabled={describing || installingFastMoss || describeRuntime?.installed === false} className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:border-pink-400 hover:text-pink-600 disabled:opacity-50 dark:border-white/10 dark:text-zinc-300" title={tt('describeByEarHint')}>
                    {describing ? <Loader2 size={12} className="animate-spin" /> : <Ear size={12} />}
                    {tt('describeByEar')}
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-500">
                    <input type="checkbox" aria-label={tt('describeByEarDetailed')} checked={describeQuality === 'detailed'}
                      disabled={describing || installingFastMoss} onChange={event => setDescribeQuality(event.target.checked ? 'detailed' : 'fast')}
                      className="h-3.5 w-3.5 accent-pink-500" />
                    {tt('describeByEarDetailed')}
                  </label>
                </div>
                {describeRuntime && (
                  <div className="space-y-1 text-[11px] text-zinc-500" role="status">
                    <p>{tt('describeByEarDevice').replace('{device}', describeRuntime.device).replace('{seconds}', String(Math.round(describeRuntime.seconds)))}
                      {' · '}{describeRuntime.model.includes('q4') ? 'Q4' : 'Q8'}
                    </p>
                    {describeQuality === 'fast' && !describeRuntime.fast_model_installed && describeRuntime.installed && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{tt('describeByEarQ4Fallback')}</span>
                        <button type="button" disabled={installingFastMoss || describing} onClick={() => void installFastMoss()}
                          className="rounded border border-zinc-500/30 px-2 py-1 font-medium hover:text-pink-500 disabled:opacity-50">
                          {installingFastMoss ? tt('describeByEarQ4Installing') : tt('describeByEarQ4Install')}
                        </button>
                      </div>
                    )}
                    {describeQuality === 'fast' && <p>{tt('describeByEarFastHint')}</p>}
                    {describeRuntime.reason === 'cuda13_unavailable' && (
                      <span className="mt-1 block text-amber-600 dark:text-amber-300">
                        {tt('describeByEarCudaWarning')}
                      </span>
                    )}
                    {describeRuntime.reason === 'processor_selected' && (
                      <span className="mt-1 block text-amber-600 dark:text-amber-300">{tt('describeByEarCpuSelected')}</span>
                    )}
                    {describeRuntime.reason === 'gpu_memory_or_backend' && (
                      <span className="mt-1 block text-amber-600 dark:text-amber-300">{tt('describeByEarCpuFallback')}</span>
                    )}
                    {!describeRuntime.installed && (
                      <span className="mt-1 block text-amber-600 dark:text-amber-300">{tt('describeByEarNotInstalled')}</span>
                    )}
                  </div>
                )}
                {describing && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                    <span role="status">{tt('describeByEarWorking').replace('{seconds}', String(describeElapsed))}</span>
                    <button type="button" onClick={stopWaiting}
                      className="rounded border border-zinc-500/30 px-2 py-1 font-medium hover:text-pink-500">
                      {failText.describeStopWaiting}
                    </button>
                  </div>
                )}
              </div>
            )}
          </Card>

          <Card
            title={t('lyrics')}
            fold="lyrics"
            actions={
              <>
                {expandTextButton('lyrics')}
                <button type="button" onClick={() => (assistantReady ? void layOutLyrics() : openAssistantSetup())} disabled={assistantReady && (assisting !== null || !lyrics.trim())} className={ICON} title={assistantReady ? t('formatLyrics') : t('setUpAssistant')}>
                  {assisting === 'sections' ? <Loader2 size={14} className="animate-spin" /> : <Tags size={14} />}
                </button>
                <button type="button" onClick={() => (assistantReady ? void askAssistant('lyrics') : openAssistantSetup())} disabled={assistantReady && (assisting !== null)} className={ICON} title={assistantReady ? t('writeLyrics') : t('setUpAssistant')}>
                  {assisting === 'lyrics' ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} className="text-pink-500" />}
                </button>
                <button type="button" onClick={() => setLyrics('')} className={ICON} title={t('resetPrompt')}><RotateCcw size={14} /></button>
              </>
            }
          >
            <div className="mb-3 space-y-1">
              <Switch checked={instrumental} onChange={value => void switchInstrumental(value)} label={tt('instrumentalOnly')} hint={instrumental ? tt('instrumentalOnlyHint') : undefined} hintMore={instrumental ? tt('instrumentalOnlyHintMore') : undefined} />
              {instrumentalLoraLoading && <p className="flex items-center gap-1.5 text-[11px] leading-5 text-pink-600 dark:text-pink-300"><Loader2 size={12} className="animate-spin" />{tt('instrumentalLoraLoading')}</p>}
            </div>
            <div className="mb-2 flex flex-wrap gap-1">
              {SECTION_TAGS.map(section => {
                const tag = section === '[Verse]' ? verseTag : section;
                return <button key={section} type="button" onClick={() => insertTag(tag)} className={CHIP}>{tag}</button>;
              })}
            </div>
            <AutoTextarea
              value={lyrics}
              minRows={10}
              maxRows={22}
              onChange={event => {
                placedLyricsCaret.current = event.currentTarget;
                setLyrics(event.currentTarget.value);
              }}
              onPointerDown={event => {
                if (event.isPrimary && event.button === 0 && event.pointerType !== 'touch') placedLyricsCaret.current = event.currentTarget;
              }}
              onPointerUp={event => {
                if (event.isPrimary && event.pointerType === 'touch') placedLyricsCaret.current = event.currentTarget;
              }}
              inputRef={lyricsBox}
              {...lyricsAltCodeHandlers}
              placeholder={'[Verse 1]\n…\n\n[Chorus]\n…'}
              aria-label={t('lyrics')}
              data-create-field="lyrics"
              className={`${CONTROL} resize-none overflow-y-auto font-mono text-xs leading-5 custom-scrollbar`}
            />
            {resingFrom && (
              <div className="mt-2"><Notice tone={syllableChanges.length > 0 ? 'warn' : 'info'} text={tt('resingNote').replace('{title}', resingFrom.title)}
                onClose={() => setResingFrom(null)} closeLabel={t('close')}>
                {syllableChanges.length > 0 && <ul className="space-y-0.5 text-[var(--color-muted)]">
                  {syllableChanges.map(change => (
                    <li key={change.line}>
                      {change.before === null ? tt('resingLineAdded').replace('{line}', String(change.line)).replace('{after}', String(change.after))
                        : change.after === null ? tt('resingLineDropped').replace('{line}', String(change.line)).replace('{before}', String(change.before))
                        : tt('resingLineChanged').replace('{line}', String(change.line)).replace('{before}', String(change.before)).replace('{after}', String(change.after))}
                    </li>
                  ))}
                </ul>}
              </Notice></div>
            )}
            <p className="mt-2 text-[11px] leading-4 text-zinc-500">{tt('lyricsHintYue')}</p>
            <SongTextParts kind="lyrics" value={lyrics} onChange={setLyrics} style={style} cot={effectiveCot} />
          </Card>

          {scoreCard}

          <AdapterPicker
            value={adapters}
            onChange={setAdapters}
            onTrigger={applyTrigger}
            iconClass={ICON}
            frame={(title, icon, actions, body) => <Card title={title} icon={icon} actions={actions} fold="lora" foldedByDefault={!adapters.some(adapter => !adapter.disabled)}>{body}</Card>}
          />

          <Card
            title={t('quality')}
            fold="quality"
            foldedByDefault
            actions={
              <button type="button" onClick={() => resetParameters()} className="min-h-6 rounded-md px-2 py-1 text-[10px] font-semibold text-zinc-500 transition-colors hover:bg-zinc-200 hover:text-black dark:hover:bg-white/10 dark:hover:text-white">
                {t('resetToDefaults')}
              </button>
            }
          >
            <div className="space-y-3">
              <SliderField
                label={t('maxDuration')}
                value={autoDuration ? '' : duration}
                fallback={durationFallback}
                min={MIN_DURATION_SECONDS}
                max={MAX_DURATION_SECONDS}
                step={5}
                onChange={chooseDuration}
                format={formatDuration}
                disabled={autoDuration}
              />
              <button
                type="button"
                aria-pressed={autoDuration}
                onClick={() => chooseDuration(autoDuration ? keptManualDuration() : AUTO_DURATION)}
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${autoDuration
                  ? 'border-pink-500 bg-pink-500/10 text-pink-600 dark:text-pink-300'
                  : 'border-zinc-200 text-zinc-500 hover:bg-zinc-100 hover:text-black dark:border-white/10 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-white'}`}
              >
                {tt('maxDurationAuto')}
              </button>
              <p className="text-[11px] leading-4 text-zinc-500">{tt(autoDuration ? 'maxDurationAutoHint' : 'maxDurationHintYue')}</p>
              {durationOfScore !== undefined && durationOfScore > effectiveDuration + 0.5 && (
                <Notice variant="plain" text={tt('maxDurationScoreWarning').replace('{score}', formatDuration(Math.ceil(durationOfScore)))} />
              )}
              <SliderField
                label={tt('flowSteps')}
                value={steps}
                fallback={Number(defaults.steps ?? 32)}
                min={1}
                max={100}
                step={1}
                onChange={setSteps}
              />
              <Field label={tt('solver')} hint={tt(effectiveSolver === 'ab2' ? 'solverAb2Hint' : 'solverMidpointHint')}>
                <Select label={tt('solver')} value={effectiveSolver} onChange={value => setSolver(value as 'midpoint' | 'ab2')} inputClassName={CONTROL}
                  options={[{ value: 'midpoint', label: tt('solverMidpoint') }, { value: 'ab2', label: tt('solverAb2') }]} />
              </Field>
            </div>
            <div className="mt-4 space-y-3 border-t border-zinc-100 pt-4 dark:border-white/5">
              <SliderField
                label={tt('songsPerRequest')}
                value={lmBatch.trim() ? String(songs) : ''}
                fallback={1}
                min={1}
                max={Math.max(maxBatch, 1)}
                step={1}
                onChange={setLmBatch}
                disabled={maxBatch <= 1}
              />
              <p className="text-[11px] leading-4 text-zinc-500">{tt('songsPerRequestExplain')}{maxBatch <= 1 && ` ${tt('songsPerRequestHint')}`}</p>
              {totalTracks > 1 && (
                <p className="text-[11px] text-zinc-500">{t('renderCountPrefix')} <b className="text-zinc-700 dark:text-zinc-200">{totalTracks}</b></p>
              )}
            </div>
          </Card>

          <div className="grid gap-2 sm:grid-cols-2">
            <SamplingSelector stage="abc_sampling" value={abcSampling} onChange={setAbcSampling} strings={yueSamplingStrings[language]} />
            <SamplingSelector stage="semantic_sampling" value={semanticSampling} onChange={setSemanticSampling} strings={yueSamplingStrings[language]} />
          </div>
          <div className="rounded-xl border border-zinc-200 bg-white p-3 dark:border-white/5 dark:bg-suno-card">
              <SliderField
                label={t('variationsBatch')}
                value={synthBatch.trim() ? String(variations) : ''}
                fallback={1}
                min={1}
                max={9}
                step={1}
                onChange={setSynthBatch}
              />
              <p className="text-[11px] leading-4 text-zinc-500">{tt('variationsExplain')}</p>
          </div>

          <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-white/5 dark:bg-suno-card">
            <button
              type="button"
              onClick={() => setShowAdvanced(current => !current)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-zinc-500 transition-colors hover:text-black dark:text-zinc-400 dark:hover:text-white"
              aria-expanded={showAdvanced}
            >
              {t('advanced')}
              <ChevronDown size={15} className={showAdvanced ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </button>
            {showAdvanced && (
              <div className="space-y-4 border-t border-zinc-100 p-3 dark:border-white/5">
          <div>
            <button type="button" className={CHIP} disabled={!canVary} onClick={createVariations}>
              {yueSamplingStrings[language].batch} ({variationChoices.length})
            </button>
            <p className="mt-1 text-[11px] text-zinc-500">{yueSamplingStrings[language].hint}</p>
          </div>
                <Stage title={tt('stageScoreSampling')} hint={tt('stageScoreSamplingHint')}>
                  <div className="mb-3">
                    <SliderField label={engineParityLabels[language].transpose} value={transpose} fallback={0} min={-24} max={24} step={1}
                      disabled={!abc.trim() || effectiveCot === 'off' || Boolean(semanticTokens.trim())} onChange={setTranspose} />
                    <p className="mt-1 text-[11px] leading-4 text-zinc-500">{engineParityLabels[language].transposeHint}</p>
                  </div>
                  <div className="mb-3"><Switch checked={lyricTiming} disabled={effectiveCot === 'off' || Boolean(semanticTokens.trim()) || Number(cfgScale.trim() || presetDefaults?.cfg_scale || 1) !== 1} onChange={setLyricTiming} label={engineParityLabels[language].lyricTiming} hint={engineParityLabels[language].lyricTimingHint} /></div>
                  <SamplingGrid value={abcSampling} defaults={defaults.abc_sampling} onChange={setAbcSampling} t={t as never} language={language} />
                  <div className={`mt-4 space-y-3 border-t border-zinc-100 pt-3 dark:border-white/5 ${effectiveCot === 'off' ? 'opacity-50' : ''}`}>
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{tt('harmonyTitle')}</span>
                      <p className="mt-0.5 text-[11px] leading-4 text-zinc-500">{tt('harmonyHint')}</p>
                    </div>
                    <SliderField label={tt('chordVariety')} value={harmony.strength} fallback={0} min={0} max={16} step={0.5} disabled={effectiveCot === 'off'} onChange={harmonyField('strength')} />
                    {(numberOrUndefined(harmony.strength) ?? 0) > 0 && (
                      <>
                        <Field label={tt('chordIdentity')} hint={tt(harmony.identity === 'spelling' ? 'chordIdentitySpellingHint' : 'chordIdentityRootHint')}>
                          <Select<string> label={tt('chordIdentity')} value={harmony.identity || 'root'} onChange={harmonyField('identity')} inputClassName={CONTROL}
                            options={[{ value: 'root', label: tt('chordIdentityRoot') }, { value: 'spelling', label: tt('chordIdentitySpelling') }]} />
                        </Field>
                        <div className="grid grid-cols-2 gap-2">
                          <SliderField label={tt('chordWindow')} value={harmony.window} fallback={16} min={4} max={64} step={1} onChange={harmonyField('window')} />
                          <SliderField label={tt('chordHold')} value={harmony.hold_limit} fallback={8} min={0} max={16} step={1} format={value => (value === 0 ? '∞' : String(value))} onChange={harmonyField('hold_limit')} />
                        </div>
                      </>
                    )}
                    <div>
                      <SliderField label={tt('outsideKey')} value={harmony.outside_bonus} fallback={0} min={0} max={8} step={0.5} disabled={effectiveCot === 'off' || harmony.identity === 'spelling'} onChange={harmonyField('outside_bonus')} />
                      <p className="mt-1 text-[11px] leading-4 text-zinc-500">{tt('outsideKeyHint')}</p>
                    </div>
                    <div>
                      <SliderField label={tt('sectionVariety')} value={harmony.section_strength} fallback={0} min={0} max={16} step={0.5} disabled={effectiveCot === 'off'} onChange={harmonyField('section_strength')} />
                      <p className="mt-1 text-[11px] leading-4 text-zinc-500">{tt('sectionVarietyHint')}</p>
                    </div>
                    <Switch checked={harmony.follow_lyrics} disabled={effectiveCot === 'off'} onChange={value => harmonyField('follow_lyrics')(String(value))} label={tt('followSections')} hint={tt('followSectionsHint')} />
                  </div>
                </Stage>

                <div className="border-t border-zinc-100 pt-4 dark:border-white/5">
                  <Stage title={tt('stageSemantic')} hint={tt('stageSemanticHint')}>
                    <Field label={tt('guidanceScale')} hint={tt('guidanceScaleHint')}>
                      <input value={cfgScale} onChange={event => setCfgScale(event.target.value)} placeholder={presetDefaults?.cfg_scale != null ? String(presetDefaults.cfg_scale) : tt('guidanceAuto')} inputMode="decimal" className={CONTROL} />
                    </Field>
                    <div className="mt-3">
                      <SamplingGrid value={semanticSampling} defaults={defaults.semantic_sampling} onChange={setSemanticSampling} t={t as never} language={language} maxTokensCap={semanticBudget} minTokensHint={tt('samplingMinTokensHint')} />

                      {minTokensCutsTheSongOff(semanticSampling.min_tokens, effectiveDuration) && (
                        <div className="mt-2"><Notice variant="plain" text={tt('samplingMinTokensCutsOff')} /></div>
                      )}
                      {semanticMaxTokens !== undefined && semanticMaxTokens > semanticBudget
                        ? <div className="mt-2"><Notice variant="plain" text={budgetText('semanticBudgetOver')} /></div>
                        : <p className="mt-2 text-[11px] leading-4 text-zinc-500">{budgetText('semanticBudget')}</p>}
                    </div>
                    <div className="mt-3">
                      <Field label={tt('semanticTokens')} hint={tt('semanticTokensHint')}>
                        <AutoTextarea
                          value={semanticTokens}
                          minRows={2}
                          onChange={event => setSemanticTokens(event.target.value)}
                          placeholder="12046,8433,22418,…"
                          spellCheck={false}
                          className={`${CONTROL} resize-none font-mono text-[11px]`}
                        />
                      </Field>
                    </div>
                  </Stage>
                </div>

                <div className="border-t border-zinc-100 pt-4 dark:border-white/5">
                  <Stage title={t('stageOutput')} hint={t('stageOutputHint')}>
                    <div className="mb-3">
                      <Field label={engineParityLabels[language].realaudio} hint={engineParityLabels[language].realaudioHint} hintMore={engineParityLabels[language].realaudioHintMore}>
                        <Select label={engineParityLabels[language].realaudio} disabled={!companionSupported} value={companionSupported ? realaudio : 'off'} onChange={value => setRealaudio(value as 'auto' | 'on' | 'off')} inputClassName={CONTROL}
                          options={[
                            { value: 'auto', label: engineParityLabels[language].realaudioAuto },
                            { value: 'on', label: engineParityLabels[language].realaudioOn },
                            { value: 'off', label: engineParityLabels[language].realaudioOff },
                          ]} />
                      </Field>
                    </div>
                    <div className="mb-3"><Switch checked={vocalsOnly} onChange={setVocalsOnly} label={engineParityLabels[language].vocals} hint={engineParityLabels[language].vocalsHint} /></div>
                    <div className="mb-3 grid grid-cols-2 gap-2">
                      <Field label={t('fadeInLabel')}><input value={fadeIn} onChange={event => setFadeIn(event.target.value)} placeholder="0" inputMode="decimal" className={CONTROL} /></Field>
                      <Field label={t('fadeOutLabel')}><input value={fadeOut} onChange={event => setFadeOut(event.target.value)} placeholder="0" inputMode="decimal" className={CONTROL} /></Field>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <Field label={t('mp3Bitrate')}>
                        <Select<string> label={t('mp3Bitrate')} value={mp3Bitrate || String(defaults.mp3_bitrate ?? 128)} onChange={setMp3Bitrate} disabled={format !== 'mp3'} inputClassName={CONTROL}
                          options={['128', '192', '256', '320'].map(rate => ({ value: rate, label: `${rate} kbps` }))} />
                      </Field>
                      <Field label={t('outputFormat')}>
                        <Select<YueOutputFormat> label={t('outputFormat')} value={format} onChange={chooseFormat} inputClassName={CONTROL}
                          options={[{ value: 'flac', label: 'FLAC' }, { value: 'mp3', label: 'MP3' }, { value: 'wav32', label: createLocale.audioFormatWavFloat32 }]} />
                      </Field>
                    </div>
                    <p className="mt-2 text-[11px] leading-4 text-zinc-500">{t('outputRawHint')}{' '}<Hint text={t('outputRawHintMore')} /></p>
                  </Stage>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between px-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail: 'models' }))}
              className="text-left hover:text-pink-500"
              title={t('changeProfileHint')}
            >
              {t('profile')}: <b className="text-zinc-700 underline decoration-dotted underline-offset-2 dark:text-zinc-200">{profileLabel}</b>
            </button>
          </div>
          {setup?.hardware?.recommended && <>
            <p className="px-1 text-[10px] text-zinc-400">
              {setup.hardware.gpuName}{setup.hardware.totalVramGb ? `, ${formatSize(setup.hardware.totalVramGb * 1024 ** 3, language)}` : ''} · {t('recommendedForMachine')}{' '}
              {recommendedLabel}
            </p>
            {!scoreShowsCatalogueAlert && catalogueAlert}
          </>}
          </>}
          {!instrumental && <Card title={rvcText.after} icon={<Mic size={13} />} fold="rvc-after" foldedByDefault={!rvcTake}
            actions={<button type="button" onClick={openVoices} className={ICON} title={voicesText.allVoices} aria-label={voicesText.allVoices}><ArrowUpRight size={14} aria-hidden /></button>}>
            <div className="space-y-3">
              {rvcVoicesError && <ErrorNote compact text={failText.voices} detail={rvcVoicesError} />}
              {rvcTake && chosenRvcVoice ? <div className="rounded-lg border border-zinc-200 p-2.5 dark:border-white/10">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate text-sm font-semibold text-zinc-900 dark:text-white">{voiceName(chosenRvcVoice)}</span>
                  <button type="button" onClick={() => setRvcAfter(false)} className={ICON} title={t('adaptersRemoveFromSong')} aria-label={t('adaptersRemoveFromSong')}><X size={13} /></button>
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <FieldLabel>{voicesText.pitch}</FieldLabel>
                  <Stepper value={rvcShift} min={-24} max={24} label={voicesText.pitch} onChange={setRvcShift} />
                </div>
                <div className="mt-2">
                  {chosenRvcVoice.index_name
                    ? <SliderField label={voicesText.blend} value={rvcBlendPercent} fallback={0} min={0} max={100} step={5} suffix="%" onChange={setRvcBlendPercent} />
                    : <span className={FIELD_HINT_TEXT}>{rvcApplyStrings[language].noIndex}</span>}
                </div>
              </div>
              : rvcVoices && rvcVoices.length === 0 ? <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-500">{rvcText.noVoices}</span>
                <button type="button" onClick={openVoices} className="text-xs font-semibold text-pink-600 hover:underline dark:text-pink-400">{voicesText.openCatalog}</button>
              </div>
              : rvcVoices && <PickerPill look="add" label={voicesText.addVoice} showLabel={false} status={<Plus size={13} aria-hidden />} value={voicesText.addVoice}>
                {close => <>
                  {rvcVoices.map(voice => <PickerOption action key={voice.id} value={voice.id} selected={false} name={voiceName(voice)}
                    onPick={() => { close(); chooseLastRvcVoice(voice.id); setRvcAfter(true); }} />)}
                  <div role="separator" className="my-1 border-t border-zinc-200 dark:border-white/10" />
                  <PickerOption action selected={false} name={voicesText.allVoices} side="↗" onPick={() => { close(); openVoices(); }} />
                </>}
              </PickerPill>}
            </div>
          </Card>}
          {yue && <ArtistReferencePanel setup={setupQuery.data} setupError={setupQuery.isError} setupUpdatedAt={setupQuery.dataUpdatedAt}
            problem={referenceProblem()?.text} value={artistReference} onChange={setArtistReference} controlClassName={CONTROL} />}
          {yue && <LineTakePanel setup={setupQuery.isError ? undefined : setupQuery.data} controlClassName={CONTROL}
            form={{ lyrics, duration, artistReference }}
            onPrepare={(words, reference, seconds) => {
              setLyrics(words);
              setArtistReference(reference);
              setDuration(String(seconds));
            }} />}
          {yue && <div className="mb-2 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Switch checked={randomizeSeed} onChange={setRandomizeSeed} label={t('randomizeSeed')} />
              <span className="text-xs tabular-nums text-zinc-500">{t('renderCountPrefix')} {totalTracks}</span>
              {totalTracks > 1 && <SecondaryButton onClick={() => { setLmBatch(''); setSynthBatch(''); }}>{reuseSeedStrings[language].single}</SecondaryButton>}
            </div>
            {!randomizeSeed && <div className="grid grid-cols-2 gap-2">
              <Field label={tt('lmSeedYue')}><input aria-label={tt('lmSeedYue')} value={lmSeed} onChange={event => setLmSeed(event.target.value)} placeholder="-1" inputMode="numeric" className={CONTROL} /></Field>
              <Field label={tt('noiseSeed')}><input aria-label={tt('noiseSeed')} value={seed} onChange={event => setSeed(event.target.value)} placeholder="-1" inputMode="numeric" className={CONTROL} /></Field>
            </div>}
          </div>}
          {error && <div ref={errorBox}><ErrorNote text={error.title} detail={error.detail} onClose={() => setError(null)} /></div>}
        </div>
      </div>

      <footer className="shrink-0 border-t border-zinc-200 bg-zinc-50/95 p-4 backdrop-blur-sm dark:border-white/5 dark:bg-suno-panel/95">
        {yue && takeChoiceOpen && (
          <div role="dialog" aria-label={tt('takeTitle')} className="mb-3 rounded-xl border border-pink-300/50 bg-pink-50 p-3 text-xs leading-5 text-zinc-700 dark:border-pink-500/25 dark:bg-pink-500/10 dark:text-zinc-200">
            <p className="font-semibold text-zinc-900 dark:text-white">{tt('takeTitle')}</p>
            <p className="mt-1">{tt('takeBody')}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => renderTake(false)} className="rounded-lg bg-pink-600 px-3 py-1.5 font-semibold text-white hover:brightness-110">{tt('sameTake')}</button>
              <button type="button" onClick={() => renderTake(true)} className="rounded-lg border border-zinc-300 px-3 py-1.5 font-semibold hover:border-pink-400 dark:border-white/15">{tt('newTake')}</button>
              <button type="button" onClick={() => setTakeChoiceOpen(false)} className="ml-auto px-2 py-1.5 text-zinc-500 hover:text-zinc-800 dark:hover:text-white">{t('cancel')}</button>
            </div>
          </div>
        )}
        <CreatePlaylistModal
          isOpen={newPlaylistOpen}
          onClose={() => setNewPlaylistOpen(false)}
          onCreate={(name, description) => void onCreatePlaylist(name, description).then(playlist => { if (playlist) choosePlaylist(playlist.id); })}
        />
        {forever && <div role="status" className="mb-2 flex items-center gap-2 rounded-lg border border-pink-300/50 bg-pink-500/5 px-3 py-1.5 text-xs dark:border-pink-500/25">
          {queueBusy ? <Loader2 size={13} className="shrink-0 animate-spin text-pink-500" aria-hidden /> : <Repeat size={13} className="shrink-0 text-pink-500" aria-hidden />}
          <span className="min-w-0 flex-1 truncate font-medium">{foreverStarted ? pauseText.foreverShort : reuseSeedStrings[language].armed}{pauseSeconds !== null && !queueBusy
            && <> · <span role="timer" className="tabular-nums">{pauseText.countdown.replace('{time}', formatGenerationCountdown(pauseSeconds))}</span></>}</span>
          <SecondaryButton onClick={() => stopForever()}>{pauseText.stop}</SecondaryButton>
        </div>}
        {queueBusy && onCancelAll && <div className="mb-2 flex justify-end">
          <SecondaryButton onClick={() => { stopForever(); onCancelAll(); }}>{t('cancelAll')}</SecondaryButton>
        </div>}
        <PickerPill className="mb-2" align="left" label={createText.intoPlaylist}
          status={<ListMusic size={15} className={`shrink-0 ${chosenPlaylistName ? 'text-pink-500' : 'text-zinc-500'}`} aria-hidden />}
          value={chosenPlaylistName ?? createText.noPlaylist}>
          {close => <>
            <NewCollectionOption label={tt('createIntoNewPlaylist')} onPick={() => { close(); setNewPlaylistOpen(true); }} />
            <div role="separator" className="my-1 border-t border-zinc-200 dark:border-white/10" />
            <CollectionOption value="" selected={!chosenPlaylist} name={createText.noPlaylist} meta={createText.staysInLibrary}
              onPick={() => { choosePlaylist(''); close(); }} />
            {playlists.map(entry => <CollectionOption key={entry.id} value={entry.id} selected={entry.id === chosenPlaylist} name={entry.name}
              cover={entry.coverUrl} meta={`${entry.kind === 'album' ? t('album') : t('playlist')} · ${songCount(entry.songIds?.length ?? 0)}`}
              onPick={() => { choosePlaylist(entry.id); close(); }} />)}
          </>}
        </PickerPill>
        <div className={`create-split @container flex min-w-0 rounded-xl bg-linear-to-r from-orange-500 to-pink-600 text-white transition-transform duration-75 [&:has(>button:active)]:scale-[0.98] motion-reduce:[&:has(>button:active)]:scale-100 ${unavailable ? 'opacity-50' : ''}`}>
        <Tip pointerOnly={!unavailable} className="flex min-w-0 flex-1" text={unavailable && block ? block.text : createText.shortcut(/Mac|iPhone|iPad/.test(navigator.platform))}>
        <button
          type="button"
          onClick={submit}
          disabled={Boolean(scoreProblem) || (yue && generationPaused)}
          aria-disabled={unavailable ? true : undefined}
          aria-describedby={scoreProblem ? createScoreReasonId : undefined}
          data-create-block={block?.kind}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          className={`relative flex h-12 min-w-0 flex-1 items-center justify-center gap-2 px-3 text-base font-bold transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white @max-[18rem]:text-sm ${cloud ? 'rounded-xl' : 'rounded-l-xl'} ${unavailable ? 'cursor-not-allowed' : ''}`}
        >
          {yue && instrumental ? <Guitar size={18} className="shrink-0 @max-[18rem]:hidden" aria-hidden /> : <Sparkles size={18} className="shrink-0 @max-[18rem]:hidden" aria-hidden />}
          <span className="min-w-0 whitespace-nowrap">{yue && composing && instrumental ? tt('composingScore') : yue && instrumental ? tt('createInstrumental') : t('create')}</span>
          {activeJobCount > 0 && <span key={activeJobCount} aria-label={createText.inQueue(activeJobCount)}
            className="absolute right-1.5 top-1.5 min-w-5 rounded-full bg-white/30 px-1.5 text-center text-[11px] leading-5 font-bold tabular-nums motion-safe:animate-nudge">{activeJobCount}</span>}
        </button>
        </Tip>
        {!cloud && <Tip text={createText.moreOptions} className="flex"><PickerPill kind="dialog" look="primary" align="right" label={createText.moreOptions} icon={<ChevronDown size={18} aria-hidden />}>
          {() => <div className="space-y-4 p-1">
            <Switch checked={forever} onChange={enabled => enabled ? setForever(true) : stopForever()} label={pauseText.forever} hint={pauseText.foreverHint} />
            {forever && <div role="group" aria-label={pauseText.label}>
              <FieldLabel>{pauseText.label}</FieldLabel>
              <CatalogSegments<GenerationPauseMode> fill label={pauseText.label} value={pauseMode} onChange={setPauseMode}
                options={[{ value: 'none', label: pauseText.none }, { value: 'fixed', label: pauseText.fixed }, { value: 'random', label: pauseText.random }]} />
              {pauseMode === 'fixed' && <div className="mt-2">
                <UnitField label={pauseText.minutes} unit={pauseText.unit} value={pauseMinutes} min={0.5} max={1440} step={0.5} onChange={setPauseMinutes} />
              </div>}
              {pauseMode === 'random' && <div className={`mt-2 flex items-center gap-2 whitespace-nowrap ${FIELD_HINT_TEXT}`}>
                {pauseText.from && <span aria-hidden>{pauseText.from}</span>}
                <UnitField label={pauseText.minimum} unit={pauseText.unit} value={pauseMinimum} min={0} max={1440} step={0.5}
                  onChange={value => setPauseRange(value, pauseMaximum)} />
                <span aria-hidden>{pauseText.to}</span>
                <UnitField label={pauseText.maximum} unit={pauseText.unit} value={pauseMaximum} min={0} max={1440} step={0.5}
                  onChange={value => setPauseRange(pauseMinimum, value)} />
              </div>}
            </div>}
          </div>}
        </PickerPill></Tip>}
        </div>
        {scoreProblemText && <p id={createScoreReasonId} role="status" className="mt-2 text-xs text-[var(--color-text)]">
          {scoreProblemText}{' '}
          <a href={`#${scoreProblemId}`} className="underline" onClick={event => { event.preventDefault(); goToField('score'); }}>{tt('scoreGoTo')}</a>
        </p>}
        <span className="sr-only" aria-live="polite">{activeJobCount > 0 ? createText.inQueue(activeJobCount) : ''}</span>
      </footer>
      {editorOpen && editorBase && (
        <MidiEditor
          source={{
            kind: 'score',
            abc,
            midi: editorBase.midi,
            title: name,
            chords: effectiveCot === 'full',
            style: finishedStyle(style),
            lyrics: lyrics.trim(),
            cot: effectiveCot,
            onApply: async (value, words, midi) => {
              await scoreSession.commit(editorBase, { abc: value, midi });
              cancelCoverRead();
              editScore(value);
              const appliedLyrics = words !== null && !lyrics.trim() ? words : lyrics;
              if (yue) boundScore.current = { abc: value, style, lyrics: appliedLyrics, cot: effectiveCot };
              if (words !== null) setLyrics(current => (current.trim() ? current : words));
            },
          }}
          onClose={() => setEditor(null)}
        />
      )}
      {yue && midiCover && (
        <MidiImportDialog
          chordsWanted={!coverMelodyOnly}
          initial={midiCover}
          keepLyricsByDefault
          onCancel={() => setMidiCover(null)}
          onOpen={imported => {
            resetStyleImport();
            setMidiCover(null);
            composeRun.current?.abort();
            setAbc(imported.abc.trimEnd());
            resetScoreVariants();
            setScoreOpening(false);
            setScoreCover({ title: midiCover.name });
            setCot(imported.mode);
            if (imported.lyrics) setLyrics(current => (current.trim() ? current : imported.lyrics ?? ''));
            setSemanticTokens('');
          }}
        />
      )}
      {(yue || packedYue || recipe?.abc) && midiScore && !scoreDisabled && (
        <MidiImportDialog
          chordsWanted={effectiveCot === 'full'}
          initialFile={midiScore}
          preserveTempo
          onCancel={() => setMidiScore(null)}
          onOpen={imported => {
            if (scoreEditsDisabled) return;
            cancelCoverRead();
            // Importing the same integer-BPM ABC twice can mean two different
            // tempo events. Replace the attachment atomically, even with null.
            replaceScore(imported.abc.trimEnd(), false, undefined, imported.editorMidi ?? null);
            setScoreOrigin({});
            if (imported.lyrics) {
              if (lyrics.trim() && lyrics !== imported.lyrics) setPendingLyrics({ text: imported.lyrics });
              else applyIncomingLyrics(imported.lyrics);
            }
          }}
        />
      )}
      {expandedText && (
        <ExpandedTextEditor title={expandedText === 'lyrics' ? t('lyrics') : miniMaxEngine ? mmText.captionStructured : tt('styleCardTitle')}
          fields={expandedTextFields} closeLabel={t('close')} onClose={() => setExpandedText(null)} />
      )}
      {pendingLyrics !== null && (
        <ConfirmDialog
          isOpen
          title={toolResultText.replaceLyricsTitle}
          message={toolResultText.replaceLyricsMessage}
          confirmLabel={toolResultText.replace}
          onConfirm={() => applyIncomingLyrics(pendingLyrics.text, pendingLyrics.origin)}
          onCancel={() => setPendingLyrics(null)}
        />
      )}
    </section>
  );
};
