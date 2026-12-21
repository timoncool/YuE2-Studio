import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { libraryChanged, readNativeSongs, useKaraokeStatus, useLibrarySongs, useOpenRouterSettings } from '../services/studioQueries';
import { readOk, readStatus, sameFailure, statusFailure } from '../services/toolStatus';
import { stemNameKey } from '../services/stemName';
import { karaokeReason, recogniseLyricsFrom, type LyricsHeardFrom } from '../services/karaoke';
import { AudioWaveform, Check, ChevronLeft, ChevronRight, Clapperboard, Copy, Download, FileAudio, KeyboardMusic, Loader2, Piano, Play, Scissors, SlidersHorizontal, Sparkles, Wand2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { SoundComparison } from './SoundComparison';
import { soundComparisonWords } from '../i18n/soundComparison';
import { poll } from '../services/poll';
import { saveFile } from '../services/saveFile';
import { tempoAndKey } from '../services/songDownload';
import { ToolDevice } from './ToolDevice';
import { ToolModelPicker } from './ToolModelPicker';
import { NumberField } from './NumberField';
import { transcribeWithNativeOpenRouter } from '../services/nativeOpenRouter';
import { apiUrl } from '../services/apiBase';
import { openAudioEditor } from '../services/audioEditor';
import { StemMixer } from './StemMixer';
import { saveStemMaster } from '../services/stemMaster';
import { compatibleNativeStems } from '../services/separationStems';
import { mapNativeLibrarySong } from '../services/nativeLibrary';
import type { NativeLibrarySong, YueRequest } from '../types';
import { ControlFoleyTool } from './ControlFoleyTool';
import { SoundEffectsTool } from './SoundEffectsTool';
import { derivedBy, restoredOf, stemForRestore, toolsSongOnOpen, type ToolRun } from '../services/toolsSong';
import { RestoreTool } from './RestoreTool';
import { RebackTool } from './RebackTool';
import { ConfirmDialog } from './ConfirmDialog';
import { MidiTool } from './midi/MidiTool';
import { MidiEditor } from './midi/MidiEditor';
import { WorkProgress } from './WorkProgress';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { CatalogSegments } from './kit/Catalog';
import { Segments } from './kit/Segments';
import { Select } from './kit/Select';
import Combobox from './kit/Combobox';
import { FIELD_CONTROL, FieldLabel } from './kit/FieldLabel';
import { ErrorNote, FailureNote, type Failure } from './kit/ErrorNote';
import { failureStrings } from '../i18n/failures';
import { ActionReason, ActionRow, ToolCard, ToolState } from './kit/ToolCard';
import { SoundSource, type SoundPick } from './kit/SoundSource';
import { soundSourceStrings } from '../i18n/soundSource';
import { libraryTrackFile } from '../services/libraryFile';
import { toolsPageStrings } from '../i18n/toolsPage';
import { swOverlapStrings } from '../i18n/swOverlap';
import { musicSourceStrings } from '../i18n/musicSource';
import { toolResultStrings } from '../i18n/toolResult';
import { Notice } from './kit/Notice';
import { formatSize } from '../services/fileSize';
import { ManualRuntimeArchive, type RuntimeArchive } from './ManualDownloads';

/**
 * Studio tools.
 *
 * Work done to a finished track rather than to a new one: splitting a song into
 * its parts, and turning a reference recording into text you can paste into a
 * lyric sheet. Both run through the studio's own service - the separator on the
 * ONNX Runtime it already ships, the transcription through whichever recogniser
 * the user connected.
 *
 * The page used to be diagnostics. Those moved to Settings, next to the flags
 * that produce them, which left this page for the tools it is named after.
 */


const separatorNames = {
  htdemucs: 'HT-Demucs 6 stems',
  bs_roformer_sw: 'BS-RoFormer-SW',
  roformer: 'Mel-Band RoFormer',
  deformer_s: 'DeFormer S',
  deformer_m: 'DeFormer M',
};
type SeparationEngine = keyof typeof separatorNames;
const isDeformer = (engine: SeparationEngine) => engine === 'deformer_s' || engine === 'deformer_m';
const swOverlapProfiles = [1, 2, 4, 8];

interface SeparationStatus {
  model?: { id?: string; label: string; bytes: number; installed: boolean; note: string } | null;
  error?: string;
  runtime_installed: boolean;
  missing_bytes?: number;
  ready: boolean;
  stems: string[];
  download: { asset_id?: string; engine?: SeparationEngine; downloaded_bytes: number; total_bytes: number; done: boolean; waiting_for_runtime?: boolean; error?: string | null; manual_archive?: RuntimeArchive | null } | null;
  /** The card audio.cpp separates on: CUDA on an NVIDIA card that runs it, Vulkan on another make, Metal on a Mac. */
  card: 'cuda' | 'vulkan' | 'metal' | null;
  card_runtime_installed: boolean;
  card_missing_bytes: number;
  engine?: SeparationEngine;
  engines?: Partial<Record<SeparationEngine, { ready: boolean }>>;
  settings: { stems: string[]; runtime: 'auto' | 'cuda' | 'cpu'; engine?: SeparationEngine; overlap_seconds?: number; num_overlap?: number };
  run: { song_id: string; progress: number; started_ms: number; elapsed_ms?: number; done: boolean; error: string | null; stems: string[] } | null;
}

interface CatalogModel {
  id: string;
  name: string;
  capabilities: string[];
}

const CONTROL =
  FIELD_CONTROL;

export const TOOL_IDS = ['stems', 'midi', 'restore', 'reback', 'recognise', 'process', 'analysis', 'editor', 'effects', 'foley', 'midi-editor'] as const;
export type ToolId = typeof TOOL_IDS[number];
const TOOL_KEY = 'yue2.tools.tool';
const transcripts = new Map<string, string>();
const transcriptSources = new Map<string, LyricsHeardFrom>();
const recognitionRuns = new Map<string, number>();

// Both PUTs change the same settings and can outlive the panel that started them.
type StemWrite = 'device' | 'settings';
let stemWrite: { pending: StemWrite | null; revision: number; failure: Failure | null } = {
  pending: null, revision: 0, failure: null,
};
const stemWriteListeners = new Set<() => void>();
function subscribeStemWrite(notify: () => void) {
  stemWriteListeners.add(notify);
  return () => { stemWriteListeners.delete(notify); };
}

function setStemSaving(pending: StemWrite | null, failure: Failure | null = null) {
  // Advancing the revision restarts polling even after a failed PUT that may have changed the service.
  stemWrite = { pending, revision: pending ? stemWrite.revision : stemWrite.revision + 1, failure };
  stemWriteListeners.forEach(notify => notify());
}

const rememberedTool = (): ToolId => {
  try {
    const saved = localStorage.getItem(TOOL_KEY);
    return (TOOL_IDS as readonly string[]).includes(saved ?? '') ? saved as ToolId : 'stems';
  } catch {
    return 'stems';
  }
};

export function StudioToolsPanel({ initialSongId, initialTool, onRecogniseSongChange, onGenerateEffect, generationBusy }: {
  initialSongId?: string | null;
  /** The tool a menu or the address asked for; without one the list comes first on a phone. */
  initialTool?: ToolId | null;
  onRecogniseSongChange?: (songId: string) => void;
  onGenerateEffect?: (request: YueRequest) => void;
  generationBusy?: boolean;
} = {}): React.ReactElement {
  const { t, language } = useI18n();
  const page = toolsPageStrings[language];
  const swOverlap = swOverlapStrings[language];
  const bytesText = (bytes: number) => formatSize(bytes, language);

  const [songs, setSongs] = useState<NativeLibrarySong[]>([]);
  const [midiEditorOpen, setMidiEditorOpen] = useState(false);
  const [songId, setSongId] = useState(initialSongId ?? '');
  const [trackPick, setTrackPick] = useState<SoundPick | null>(null);
  const { pending, revision: settingsRevision, failure: saveFailure } = useSyncExternalStore(subscribeStemWrite, () => stemWrite);
  const [snapshot, setSnapshot] = useState<{ status: SeparationStatus; settingsRevision: number } | null>(null);
  const status = snapshot?.status ?? null;
  const settingsSyncPending = pending !== null || snapshot?.settingsRevision !== settingsRevision;
  const [nativeStems, setNativeStems] = useState<{
    songId: string; stems: string[]; revision?: string; separation: SeparationStatus | null;
  } | null>(null);
  if (nativeStems && nativeStems.songId !== songId) setNativeStems(null);
  const stems = nativeStems?.songId === songId ? nativeStems.stems : [];
  const [busy, setBusy] = useState(false);
  const downloadRevision = useRef(0);
  const stemReadRevision = useRef(0);
  // separating again replaces the stems the song has: asked first
  const [replaceStemsFor, setReplaceStemsFor] = useState<string | null>(null);
  if (replaceStemsFor !== null && replaceStemsFor !== songId) setReplaceStemsFor(null);
  const [error, setError] = useState<Failure | null>(null);
  const [statusError, setStatusError] = useState<Failure | null>(null);
  const [asrError, setAsrError] = useState<string | null>(null);
  const [asrCatalogError, setAsrCatalogError] = useState<Failure | null>(null);
  const [processError, setProcessError] = useState<string | null>(null);
  const [tool, setTool] = useState<ToolId>(() => initialTool ?? rememberedTool());
  const [listOnly, setListOnly] = useState(!initialTool);
  const isRestore = tool === 'restore';
  const restoreLibrary = useLibrarySongs(isRestore, true);
  const restoreSongs = useMemo(() => restoreLibrary.data?.filter(song => song.audioUrl && !song.isGenerating), [restoreLibrary.data]);
  useEffect(() => { if (initialTool) { setTool(initialTool); setListOnly(false); } }, [initialTool]);
  const choose = (next: ToolId) => {
    setTool(next);
    setListOnly(false);
    try { localStorage.setItem(TOOL_KEY, next); } catch { /* the choice is a convenience */ }
    window.history.replaceState(window.history.state, '', `/tools/${next}`);
  };

  const [asrModels, setAsrModels] = useState<CatalogModel[]>([]);
  const [asrModel, setAsrModel] = useState('');
  const [asrLanguage, setAsrLanguage] = useState('');
  const [asrBusy, setAsrBusy] = useState(false);
  const asrText = transcripts.get(songId);
  const { data: karaoke } = useKaraokeStatus();
  const cloudReady = useOpenRouterSettings<{ configured: boolean }>().data?.configured === true;
  const karaokeRecogniser = Boolean(karaoke?.provider && karaoke.provider !== 'none');
  const [chosenWay, setChosenWay] = useState<'karaoke' | 'openrouter' | null>(null);
  // the karaoke recogniser hears the file on this computer when one is chosen; OpenRouter otherwise
  const asrWay = chosenWay ?? (karaokeRecogniser ? 'karaoke' : 'openrouter');
  const [copied, setCopied] = useState(false);

  // an empty list before the library has answered is not "no songs"
  const [songsLoaded, setSongsLoaded] = useState(false);
  const [songsError, setSongsError] = useState<string | null>(null);
  const chooseSongOnOpen = useCallback(async (playable: string[]) => {
    const runOf = (path: string) => readStatus<{ run: ToolRun | null }>(path).then(body => body.run);
    const runs = await Promise.all([runOf('/v1/separation/status'), runOf('/v1/midi')]);
    setSongId(current => current || toolsSongOnOpen(playable, runs));
  }, []);
  const loadSongs = useCallback(async (chooseOnOpen = true) => {
    try {
      const list = await readNativeSongs();
      const playable = list.filter(song => song.audio_path);
      setSongs(playable);
      setSongsError(null);
      if (chooseOnOpen) await chooseSongOnOpen(playable.map(song => song.id));
    } catch (failure) {
      setSongsError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSongsLoaded(true);
    }
  }, [chooseSongOnOpen]);

  const restoreOpened = useRef(false);
  useEffect(() => {
    if (!isRestore || restoreOpened.current || !restoreSongs || restoreLibrary.isFetching || restoreLibrary.isError) return;
    restoreOpened.current = true;
    if (!songId) {
      void chooseSongOnOpen(restoreSongs.map(song => song.id)).catch((failure: unknown) => {
        setStatusError(statusFailure('toolStatus', failure));
      });
    }
  }, [isRestore, restoreSongs, restoreLibrary.isFetching, restoreLibrary.isError, songId, chooseSongOnOpen]);

  // a song made while the page is open is chosen in the picker before this list knows it
  const reloadedFor = useRef('');
  useEffect(() => {
    if (isRestore || !songId || !songsLoaded || reloadedFor.current === songId || songs.some(song => song.id === songId)) return;
    reloadedFor.current = songId;
    void loadSongs();
  }, [isRestore, songId, songsLoaded, songs, loadSongs]);

  // A track handed over by a menu wins over whatever was chosen here before.
  useEffect(() => {
    if (initialSongId) setSongId(initialSongId);
  }, [initialSongId]);

  useEffect(() => {
    if (!isRestore) void loadSongs();
  }, [isRestore, loadSongs]);

  useEffect(() => {
    void readStatus<{ models: CatalogModel[] }>('/v1/openrouter/catalog')
      .then(body => {
        const recognisers = body.models.filter(model => model.capabilities.includes('speech_to_text'));
        setAsrModels(recognisers);
        setAsrModel(current => current || recognisers[0]?.id || '');
        setAsrCatalogError(null);
      })
      .catch((problem: unknown) => setAsrCatalogError(statusFailure('openRouterCatalog', problem)));
  }, []);

  // The separation state, and which stems the chosen track already has.
  const readState = useCallback(async () => {
    const revision = downloadRevision.current;
    const stemRead = ++stemReadRevision.current;
    const stale = () => revision !== downloadRevision.current || settingsRevision !== stemWrite.revision
      || stemRead !== stemReadRevision.current;
    try {
      const separation = await readStatus<SeparationStatus>('/v1/separation/status');
      if (stale()) return;
      if (!separation?.settings) throw new Error('Missing separation settings');
      setSnapshot({ status: separation, settingsRevision });
      if (songId) {
        const body = await readStatus<{ song_id?: string; stems: string[]; revision?: string }>(
          `/v1/library/songs/${encodeURIComponent(songId)}/stems`);
        if (stale()) return;
        const validSource = body.song_id === songId && typeof body.revision === 'string' && body.revision.trim()
          && compatibleNativeStems(body.stems).length === body.stems.length;
        setNativeStems({ songId, stems: body.stems, revision: validSource ? body.revision : undefined, separation });
      }
      setStatusError(null);
    } catch (problem) {
      if (stale()) return;
      setStatusError(previous => sameFailure(previous, statusFailure('toolStatus', problem)));
    }
  }, [songId, settingsRevision]);

  const currentRead = useRef(readState);
  useEffect(() => {
    currentRead.current = readState;
    return poll(readState, 1000);
  }, [readState]);

  const saveSettings = async (next: SeparationStatus['settings']) => {
    if (settingsDisabled || stemWrite.pending || snapshot?.settingsRevision !== stemWrite.revision) return;
    setStemSaving('settings');
    setError(null);
    let failure: Failure | null = null;
    try {
      await readOk(await fetch('/v1/separation/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      }));
    } catch (problem) {
      failure = statusFailure('componentSave', problem);
    } finally {
      setStemSaving(null, failure);
    }
  };

  const changeStemDownload = async (action: 'install' | 'cancel') => {
    setBusy(true);
    setError(null);
    try {
      const path = action === 'install' ? '/v1/separation/install' : '/v1/separation/runtime/cancel';
      await readOk(await fetch(path, { method: 'POST' }));
      downloadRevision.current += 1;
    } catch (problem) {
      setError(statusFailure(action === 'install' ? 'component' : 'componentCancel', problem));
      setBusy(false);
      return;
    }
    await currentRead.current();
    setBusy(false);
  };

  const separate = async () => {
    if (stemsReason) return;
    setBusy(true);
    setError(null);
    try {
      await readOk(await fetch(`/v1/library/songs/${encodeURIComponent(songId)}/stems`, { method: 'POST' }));
    } catch (problem) {
      setError(statusFailure('separate', problem));
      setBusy(false);
      return;
    }
    // A scheduled poll can supersede this refresh before either status request returns.
    setNativeStems(previous => previous?.songId === songId ? { ...previous, separation: null } : previous);
    await currentRead.current();
    setBusy(false);
  };

  const transcribe = async () => {
    if (!songId) return;
    if (asrWay === 'openrouter' && !asrModel) return;
    const run = (recognitionRuns.get(songId) ?? 0) + 1;
    recognitionRuns.set(songId, run);
    setAsrBusy(true);
    setAsrError(null);
    try {
      const language = asrLanguage || undefined;
      const heard = asrWay === 'karaoke'
        ? await recogniseLyricsFrom({ songId }, language)
        : { text: await transcribeWithNativeOpenRouter(asrModel, await libraryTrackFile(songId, chosen?.title ?? 'track'), language), source: undefined };
      if (recognitionRuns.get(songId) === run) {
        transcripts.set(songId, heard.text);
        if (heard.source) transcriptSources.set(songId, heard.source);
        else transcriptSources.delete(songId);
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setAsrError(karaokeReason(t, message) ?? message);
    } finally {
      setAsrBusy(false);
    }
  };

  const copyText = async () => {
    if (!asrText) return;
    try {
      await navigator.clipboard.writeText(asrText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard permission is not worth an error banner.
    }
  };

  const settings: SeparationStatus['settings'] = status?.settings ?? { stems: status?.stems ?? [], runtime: 'auto' };
  const selectedEngine = settings.engine ?? status?.engine ?? 'htdemucs';
  const unavailable = Boolean(status && (!status.model || (status.error && !status.engines?.[selectedEngine])));
  // what separating again replaces: the stems it makes that the song has already
  const replacing = stems.filter(stem => settings.stems.includes(stem));
  const run = status?.run?.song_id === songId ? status?.run : null;
  const running = Boolean(run && !run.done);
  const settingsDisabled = busy || running || settingsSyncPending;
  const percent = run && run.progress > 0 ? Math.round(run.progress * 100) : null;
  const download = status?.download && !status.download.done ? status.download : null;
  const downloadEngine = download?.engine;
  const downloadingSelectedAsset = download?.asset_id && !downloadEngine && download.asset_id === status?.model?.id;
  const downloadingModel = downloadEngine
    ? (status?.engine === downloadEngine && status.model ? status.model.label : separatorNames[downloadEngine])
    : downloadingSelectedAsset ? status?.model?.label : null;
  const downloadLabel = download && (download.waiting_for_runtime
    ? [downloadingModel, t('midiStage_waiting_for_runtime')].filter(Boolean).join(' · ')
    : downloadingModel
    ? page.downloading(downloadingModel, bytesText(download.downloaded_bytes), bytesText(download.total_bytes))
    : `${musicSourceStrings[language].transferStages.downloading} · ${bytesText(download.downloaded_bytes)} / ${bytesText(download.total_bytes)}`);
  const installFailure = status?.download?.error && status.download.error !== 'cancelled' &&
    (!status.download.engine || status.download.engine === status.engine) ? status.download : null;
  const chosen = songs.find(song => song.id === songId);
  const restoreTrack = restoreSongs?.find(song => song.id === songId);
  const chosenIsStem = derivedBy(restoreTrack, 'stems') || (!isRestore && derivedBy(chosen, 'stems'));
  const mixRevision = chosen && !chosenIsStem && nativeStems?.songId === songId ? nativeStems.revision : undefined;
  const libraryError = isRestore ? restoreLibrary.error?.message : songsError;
  const libraryEmpty = isRestore
    ? restoreLibrary.isSuccess && restoreSongs?.length === 0
    : songsLoaded && !songsError && songs.length === 0;
  const facts = [
    stems.length > 0 && page.hasStems(stems.length),
    chosenIsStem && page.isStem,
    derivedBy(isRestore ? restoreTrack : chosen, 'restore') && page.restored,
  ].filter(Boolean).join(' · ');
  const stemMissingBytes = status?.missing_bytes;
  const stemMissingSize = stemMissingBytes && stemMissingBytes > 0 ? bytesText(stemMissingBytes) : undefined;
  const serverMissing = Boolean(!unavailable && status?.model && status.engine !== 'roformer' && !status.ready &&
    ((status.model.installed && !stemMissingSize) || (settings.runtime === 'cuda' && status.card === null)));
  const missingStemTrackReason = songsError ? failureStrings[language].songs : songsLoaded ? t('songNotFound') : t('loadingSong');
  const stemsReason = unavailable ? page.unavailable : !songId ? page.chooseTrack : chosenIsStem ? t('stemOfStem')
    : !restoreTrack?.metadata && !chosen ? missingStemTrackReason
    : nativeStems?.songId !== songId ? t('loadingSong')
    : settings.stems.length === 0 ? page.whichStems : null;
  const stemLabel = (stem: string) => t(stemNameKey(stem));
  const openSettings = (detail: string) => window.dispatchEvent(new CustomEvent('yue:open-settings', { detail }));
  const languages = ['ru', 'en', 'uk', 'be', 'kk', 'zh', 'ja', 'ko', 'pt', 'es', 'de', 'fr', 'it', 'pl', 'cs', 'nl', 'sv', 'fi', 'no', 'da', 'tr', 'el', 'he', 'ar', 'fa', 'hi', 'id', 'vi', 'th', 'hu', 'ro', 'bg', 'sr', 'hr', 'lt', 'lv', 'et'];
  const languageName = (code: string) => { try { return new Intl.DisplayNames([language], { type: 'language' }).of(code) ?? code; } catch { return code; } };
  const asrReason = asrWay === 'karaoke' && !karaokeRecogniser ? t('karaokeNoRecogniser')
    : asrWay === 'openrouter' && !cloudReady ? page.cloudKey
      : asrWay === 'openrouter' && asrModels.length === 0 ? t('noSpeechModel')
      : !songId ? page.chooseTrack : null;

  const tools: { id: ToolId; group: 'track' | 'new'; icon: React.ReactNode; title: string; hint: string }[] = [
    { id: 'stems', group: 'track', icon: <Scissors size={16} />, title: t('stemsTitle'), hint: page.navStems },
    { id: 'midi', group: 'track', icon: <Piano size={16} />, title: t('midiTitle'), hint: page.navMidi },
    { id: 'restore', group: 'track', icon: <Sparkles size={16} />, title: t('restoreTitle'), hint: page.navRestore },
    { id: 'reback', group: 'track', icon: <AudioWaveform size={16} />, title: t('rebackTitle'), hint: t('rebackHint') },
    { id: 'recognise', group: 'track', icon: <FileAudio size={16} />, title: page.recognise, hint: page.navRecognise },
    { id: 'process', group: 'track', icon: <Wand2 size={16} />, title: t('processTitle'), hint: page.navProcess },
    { id: 'analysis', group: 'track', icon: <AudioWaveform size={16} />, title: soundComparisonWords[language].title, hint: soundComparisonWords[language].intro },
    { id: 'editor', group: 'track', icon: <SlidersHorizontal size={16} />, title: t('audioEditor'), hint: page.navEditor },
    ...(onGenerateEffect ? [
      { id: 'effects' as const, group: 'new' as const, icon: <AudioWaveform size={16} />, title: page.effectsTitle, hint: page.navEffects },
      { id: 'foley' as const, group: 'new' as const, icon: <Clapperboard size={16} />, title: page.foleyTitle, hint: page.navFoley },
    ] : []),
    { id: 'midi-editor', group: 'new', icon: <KeyboardMusic size={16} />, title: t('midiEdTitle'), hint: page.navMidiEditor },
  ];
  const current = tools.find(entry => entry.id === tool) ?? tools[0];
  const needsTrack = current.group === 'track';

  const trackBar = (
    <div className="sticky top-0 z-10 -mx-1 mb-4 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 dark:border-white/10 dark:bg-zinc-950">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-64">
          <SoundSource place="tools-track" label={page.track} hint={page.trackHint}
            value={trackPick?.songId === songId ? trackPick : songId ? { songId, title: (isRestore ? restoreTrack : chosen ?? restoreTrack)?.title ?? '', origin: 'library' } : null}
            onChange={pick => {
              setTrackPick(pick);
              setSongId(pick?.songId ?? '');
              if (pick) {
                if (tool === 'recognise') onRecogniseSongChange?.(pick.songId);
                if (pick.origin !== 'library' && !isRestore) void loadSongs();
              }
            }}
            titleFor={() => `${soundSourceStrings[language].recordingTitle} · ${new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`} />
        </div>
        {facts && <span className="text-xs text-zinc-600 dark:text-zinc-300">{facts}</span>}
      </div>
      {libraryError && <div className="mt-2"><ErrorNote compact text={failureStrings[language].songs} detail={libraryError} action={{ label: t('refresh'), run: () => {
        if (isRestore) void restoreLibrary.refetch();
        else void loadSongs();
      } }} /></div>}
      {libraryEmpty && <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{t('noSongsYet')}</p>}
    </div>
  );

  const pane = (() => {
    switch (current.id) {
      case 'analysis': return <SoundComparison songs={songs} songId={songId} />;
      case 'stems': return (
          <ToolCard icon={<Scissors size={17} />} title={t('stemsTitle')}
          state={status && (unavailable ? <ToolState tone="blocked">{page.unavailable}</ToolState>
            : downloadingModel ? <ToolState tone="busy">{downloadLabel}</ToolState>
            : status.ready ? <ToolState tone="ready">{page.ready}</ToolState>
              : serverMissing ? <ToolState tone="blocked">{page.unavailable}</ToolState>
                : <ToolState tone="missing">{stemMissingSize ? page.needsDownload(stemMissingSize) : page.needsDownloadShort}</ToolState>)}
          description={unavailable ? separatorNames[selectedEngine] ?? status?.model?.label ?? selectedEngine
            : selectedEngine === 'deformer_s' ? page.sepSmallHint
            : selectedEngine === 'deformer_m' ? page.sepMediumHint
            : selectedEngine === 'bs_roformer_sw' ? `${page.sepSix}: ${status?.stems.map(stemLabel).join(', ')}`
            : selectedEngine === 'roformer' ? t('stemsHintRoformer' as never) : t('stemsHint')}
          action={<>
          {download && downloadLabel && (downloadingModel || !status?.ready) ? (
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <WorkProgress label={downloadLabel}
                  percent={download.total_bytes > 0 ? Math.round(download.downloaded_bytes / download.total_bytes * 100) : null} />
              </div>
              <SecondaryButton disabled={busy} onClick={() => void changeStemDownload('cancel')}>{t('cancelDownload')}</SecondaryButton>
            </div>
          ) : unavailable ? null : status?.model && !status.ready && !serverMissing ? (
            <ActionRow>
              <PrimaryButton disabled={busy || settingsSyncPending} onClick={() => void changeStemDownload('install')}>
                <Download size={14} />{stemMissingSize ? page.download(status.model.label, stemMissingSize) : t('download')}
              </PrimaryButton>
            </ActionRow>
          ) : (
            <ActionRow>
              {serverMissing ? <ActionReason>{t('updateWhyAudiocppServer')} ·{' '}
                <button type="button" onClick={() => openSettings('models')} className="underline underline-offset-2">{t('changeProfileHint')}</button></ActionReason>
                : stemsReason && !running && <ActionReason>{stemsReason}</ActionReason>}
              <PrimaryButton onClick={() => (replacing.length > 0 ? setReplaceStemsFor(songId) : void separate())}
                disabled={!status?.ready || Boolean(stemsReason) || settingsDisabled}>
                {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                {stems.length > 0 ? t('stemsAgain') : t('stemsStart')}
              </PrimaryButton>
            </ActionRow>
          )}
          {running && <WorkProgress label={t('stemsRunning')} percent={percent} elapsedMs={run?.elapsed_ms} />}
          </>}
          result={stems.length > 0 && songId && (
            <StemMixer
              // the audio graph is wired once for a set of stems: another set is another mixer
              key={JSON.stringify([songId, stems, nativeStems?.revision])}
              stems={stems}
              mixDisabled={busy || running || settingsSyncPending || Boolean(statusError || songsError)
                || nativeStems?.separation !== status}
              onSaveMix={mixRevision ? async mix => {
                await saveStemMaster(songId, mixRevision, mix);
                await loadSongs(false);
              } : undefined}
              urlFor={stem => apiUrl(`/v1/library/songs/${encodeURIComponent(songId)}/stems/${stem}`)}
              mixUrl={apiUrl(`/v1/library/media/${encodeURIComponent(songId)}`)}
              label={stemLabel}
              onDownload={stem => {
                const tempoKey = chosen ? tempoAndKey((chosen.generation_settings as Record<string, unknown> | null | undefined)?.abc) : '';
                void saveFile(`${chosen?.title ?? 'track'} - ${stem}${tempoKey ? ` - ${tempoKey}` : ''}.wav`, { url: apiUrl(`/v1/library/songs/${encodeURIComponent(songId)}/stems/${stem}`) });
              }}
              onEdit={stem => void openAudioEditor(apiUrl(`/v1/library/songs/${encodeURIComponent(songId)}/stems/${stem}`))}
            />
          )}
          error={(run?.error || error || saveFailure || statusError || installFailure) && <>
            {(run?.error || installFailure) && <ErrorNote text={failureStrings[language].separate} detail={run?.error || installFailure?.error} />}
            {error && <FailureNote failure={error} />}
            {saveFailure && <FailureNote failure={saveFailure} />}
            {statusError && <FailureNote compact failure={statusError} />}
            {installFailure && <ManualRuntimeArchive archive={installFailure.manual_archive} />}
          </>}>
<div className="grid">
            <ToolModelPicker<SeparationEngine> tool="stems" value={selectedEngine}
              onChange={engine => void saveSettings({
                ...settings, engine,
                // An empty selection asks the service for all channels of the new family.
                stems: isDeformer(engine) !== isDeformer(selectedEngine)
                  || (engine === 'bs_roformer_sw' && selectedEngine === 'roformer')
                  || (engine === 'roformer' && selectedEngine === 'bs_roformer_sw') ? [] : settings.stems,
              })} disabled={settingsDisabled || !status}
              models={([
                { id: 'htdemucs', name: page.sepSix, hint: page.sepSixHint },
                { id: 'bs_roformer_sw', name: separatorNames.bs_roformer_sw, hint: page.sepSix },
                { id: 'roformer', name: page.sepVocal, hint: page.sepVocalHint },
                { id: 'deformer_s', name: separatorNames.deformer_s, hint: page.sepSmallHint },
                { id: 'deformer_m', name: separatorNames.deformer_m, hint: page.sepMediumHint },
              ] as const).filter(model => unavailable && model.id === selectedEngine ? false
                : model.id === 'htdemucs' || model.id === 'roformer'
                || typeof status?.engines?.[model.id]?.ready === 'boolean').map(model => {
                if (model.id === downloadEngine) return model;
                if (!status || model.id !== status.engine) {
                  const ready = status?.engines?.[model.id]?.ready;
                  const unavailableHere = model.id !== 'roformer' && settings.runtime === 'cuda' && status?.card === null;
                  return { ...model, installed: ready === false && unavailableHere ? undefined : ready };
                }
                if (status.ready) return { ...model, installed: true };
                if (downloadingSelectedAsset || serverMissing) return model;
                return { ...model, installed: false, bytes: stemMissingBytes };
              })}
              cardAvailable={Boolean(status?.card && status?.card_runtime_installed)}
              onDeviceSavePhase={phase => {
                if (phase === 'start') setStemSaving('device');
                // Retrying a device read-back can report failure without starting another PUT.
                else if (stemWrite.pending === 'device') setStemSaving(null);
              }} />
{!unavailable && status?.card && !status?.card_runtime_installed && status?.engine !== 'roformer' && (
              <SecondaryButton className="mt-1.5 justify-self-start" onClick={() => openSettings('models')}>
                {t('separationInstallGpu')}{status?.card_missing_bytes ? ` · ${bytesText(status.card_missing_bytes)}` : ''}
              </SecondaryButton>
            )}
          </div>
          {!unavailable && selectedEngine === 'bs_roformer_sw' && typeof settings.num_overlap === 'number' && swOverlapProfiles.includes(settings.num_overlap) && (
            <fieldset className="@container min-w-0" disabled={settingsDisabled}>
              <FieldLabel hint={swOverlap.hint}>{swOverlap.label}</FieldLabel>
              <Segments label={swOverlap.label} value={String(settings.num_overlap)}
                options={swOverlapProfiles.map(count => ({ value: String(count), label: `${count}×`, disabled: settingsDisabled }))}
                onChange={value => {
                  const num_overlap = Number(value);
                  if (num_overlap !== settings.num_overlap) void saveSettings({ ...settings, engine: selectedEngine, num_overlap });
                }} />
            </fieldset>
          )}
          {!unavailable && isDeformer(selectedEngine) && (
            <div>
              <FieldLabel hint={page.sepOverlapHint}>{page.sepOverlap}</FieldLabel>
              <NumberField label={page.sepOverlap} look="field" clock={false} decimals={1}
                min={0} max={3.9} step={0.1} value={settings.overlap_seconds ?? 2} disabled={settingsDisabled}
                onChange={overlap_seconds => void saveSettings({ ...settings, engine: selectedEngine, overlap_seconds })} />
            </div>
          )}
          {!unavailable && <div className="grid">
            <FieldLabel>{page.whichStems}</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {(status?.stems ?? []).map(stem => {
                const on = settings.stems.includes(stem);
                return (
                  <button key={stem} type="button" role="checkbox" aria-checked={on} disabled={settingsDisabled}
                    onClick={() => void saveSettings({ ...settings, stems: on ? settings.stems.filter(name => name !== stem) : [...settings.stems, stem] })}
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${on ? 'border-pink-400 bg-pink-500/10 text-zinc-900 dark:text-white' : 'border-zinc-200 text-zinc-600 dark:border-white/10 dark:text-zinc-300'}`}>
                    <span className={`grid h-3.5 w-3.5 place-items-center rounded-sm ${on ? 'bg-pink-500 text-white' : 'bg-zinc-200 dark:bg-white/10'}`}>
                      {on && <Check size={9} strokeWidth={3} />}
                    </span>
                    {stemLabel(stem)}
                  </button>
                );
              })}
            </div>
          </div>}
          <ConfirmDialog
            isOpen={replaceStemsFor !== null && replaceStemsFor === songId && !stemsReason}
            title={t('replaceStemsTitle')}
            message={t('replaceStemsMessage').replace('{stems}', () => replacing.map(stemLabel).join(', '))}
            confirmLabel={t('replaceStemsConfirm')}
            onConfirm={() => { setReplaceStemsFor(null); void separate(); }}
            onCancel={() => setReplaceStemsFor(null)}
          />
        </ToolCard>
      );
      case 'midi': return <MidiTool songId={songId} songTitle={chosen?.title ?? ''} recorded={chosen?.metadata?.recorded === true} />;
      case 'restore': {
        const { stem, sourceId } = restoreSongs ? stemForRestore(restoreSongs, songId, key => t(key as never))
          : { stem: null, sourceId: null };
        const restoredId = restoreSongs ? restoredOf(restoreSongs, songId) : null;
        let trackUnavailableReason: string | null = null;
        if (songId) {
          if (restoreLibrary.isError) trackUnavailableReason = failureStrings[language].songs;
          else if (restoreLibrary.isPending || restoreLibrary.isFetching) {
            trackUnavailableReason = t('loadingSong');
          } else if (!restoreTrack?.metadata) trackUnavailableReason = t('songNotFound');
        }
        return <RestoreTool songId={songId} songTitle={restoreTrack?.title ?? ''} restoredId={restoredId}
          trackUnavailableReason={trackUnavailableReason}
          chosenIsRestored={derivedBy(restoreTrack, 'restore')} chosenStem={stem} stemSourceId={sourceId} onChooseSong={setSongId}
          onDone={libraryChanged} />;
      }
      case 'reback': return <RebackTool songId={songId} songTitle={chosen?.title ?? ''} songs={songs}
        hasVocals={stems.includes('vocals')}
        card="rounded-xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-zinc-950 space-y-4"
        onDone={() => { libraryChanged(); void loadSongs(); }} />;
      case 'recognise': return (
          <ToolCard icon={<FileAudio size={17} />} title={page.recognise}
          description={page.recogniseIntro}
          action={<>
            <ActionRow>
              {asrReason && <ActionReason>{asrReason}{asrWay === 'openrouter' && !cloudReady && <>{' '}
                <button type="button" onClick={() => openSettings('cloud')} className="underline underline-offset-2">{page.configure}</button></>}
                {asrWay === 'karaoke' && !karaokeRecogniser && <>{' '}
                <button type="button" onClick={() => openSettings('models')} className="underline underline-offset-2">{page.configure}</button></>}</ActionReason>}
              <PrimaryButton onClick={() => void transcribe()} disabled={Boolean(asrReason) || asrBusy}>
                {asrBusy ? <Loader2 size={14} className="animate-spin" /> : <FileAudio size={14} />} {page.recognise}
              </PrimaryButton>
            </ActionRow>
          </>}
          result={asrText && (
            <div className="grid gap-2">
              {transcriptSources.get(songId) === 'mix' && <Notice tone="info" variant="plain" text={toolResultStrings[language].heardFromMix} />}
              <textarea readOnly value={asrText} rows={8} className={`${CONTROL} resize-y font-mono text-[13px] leading-5`} />
              <div className="flex flex-wrap gap-2">
                <SecondaryButton onClick={() => window.dispatchEvent(new CustomEvent('yue:use-lyrics', { detail: { songId, text: asrText } }))}>
                  {toolResultStrings[language].insertLyrics}
                </SecondaryButton>
                <SecondaryButton onClick={() => void copyText()}>{copied ? <Check size={13} /> : <Copy size={13} />} {copied ? t('copied') : t('copy')}</SecondaryButton>
                <SecondaryButton onClick={() => void saveFile(`${chosen?.title || 'lyrics'}.txt`, { blob: new Blob([asrText], { type: 'text/plain;charset=utf-8' }) })}>
                  <Download size={13} /> {page.saveText}</SecondaryButton>
              </div>
            </div>
          )}
          error={(asrError || asrCatalogError) && <>
            {asrError && <ErrorNote text={failureStrings[language].recognise} detail={asrError} />}
            {asrCatalogError && <FailureNote compact failure={asrCatalogError} />}
          </>}>
          <div className="grid">
            <FieldLabel hidden>{page.recogniseWay}</FieldLabel>
            <CatalogSegments<'karaoke' | 'openrouter'> fill label={page.recogniseWay} value={asrWay} onChange={setChosenWay}
              options={[{ value: 'karaoke', label: page.wayLocal }, { value: 'openrouter', label: page.wayCloud }]} />
            <p className="mt-1.5 text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">{t(asrWay === 'karaoke' ? 'transcribeWayKaraokeHint' : 'transcribeWayOpenRouterHint')}</p>
          </div>
          {asrWay === 'openrouter' && cloudReady && asrModels.length > 0 && (
            <div className="grid text-xs">
              <FieldLabel hidden>{page.model}</FieldLabel>
              <Select label={page.model} value={asrModel} onChange={setAsrModel} inputClassName={CONTROL}
                options={asrModels.map(model => ({ value: model.id, label: model.name }))} />
            </div>
          )}
          <div className="grid text-xs">
            <FieldLabel hidden>{page.language}</FieldLabel>
            <Combobox label={page.language} value={asrLanguage} onChange={setAsrLanguage} className="max-w-xs" inputClassName={CONTROL}
              options={[{ value: '', label: page.autoLanguage }, ...languages.map(code => ({ value: code, label: languageName(code) }))]} />
          </div>
          {asrWay === 'karaoke' && <ToolDevice tool="recognise" disabled={asrBusy} />}
        </ToolCard>
      );
      case 'process': return (
        <ToolCard icon={<Wand2 size={17} />} title={t('processTitle')} description={t('processHint')}
          action={<ActionRow>
            {!songId && <ActionReason>{page.chooseTrack}</ActionReason>}
            <PrimaryButton disabled={!songId}
              onClick={() => {
                if (!songId) return;
                setProcessError(null);
                void fetch(`/v1/library/songs/${encodeURIComponent(songId)}`)
                  .then(response => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
                  .then(body => window.dispatchEvent(new CustomEvent('yue:process-song', { detail: mapNativeLibrarySong(body) })))
                  .catch(problem => setProcessError(problem instanceof Error ? problem.message : String(problem)));
              }}>
              <Wand2 size={14} /> {t('processMenu')}
            </PrimaryButton>
          </ActionRow>}
          error={processError && <ErrorNote text={failureStrings[language].process} detail={processError} />} />
      );
      case 'editor': return (
        <ToolCard icon={<SlidersHorizontal size={17} />} title={t('audioEditor')} description={t('audioEditorIntro')}
          action={<ActionRow>
            {!songId ? <ActionReason>{page.chooseTrack}</ActionReason> : stems.length > 0 && <ActionReason>{page.editorStems}</ActionReason>}
            <PrimaryButton disabled={!songId} onClick={() => { if (songId) void openAudioEditor(apiUrl(`/v1/library/media/${encodeURIComponent(songId)}`)); }}>
              <SlidersHorizontal size={14} /> {t('openTrackInEditor')}
            </PrimaryButton>
          </ActionRow>} />
      );
      case 'effects': return onGenerateEffect ? <SoundEffectsTool control={CONTROL} busy={Boolean(generationBusy)} onGenerate={onGenerateEffect} /> : null;
      case 'foley': return onGenerateEffect ? <ControlFoleyTool control={CONTROL} busy={Boolean(generationBusy)} onGenerate={onGenerateEffect} /> : null;
      case 'midi-editor': return (
        <ToolCard icon={<KeyboardMusic size={17} />} title={t('midiEdTitle')} description={t('midiEdIntro')} descriptionMore={t('midiEdIntroMore')}
          action={<ActionRow><PrimaryButton onClick={() => setMidiEditorOpen(true)}><KeyboardMusic size={14} /> {t('midiEdOpen')}</PrimaryButton></ActionRow>} />
      );
    }
  })();

  const navItem = (entry: typeof tools[number]) => (
    <li key={entry.id}>
      <button type="button" aria-current={entry.id === current.id ? 'page' : undefined} onClick={() => choose(entry.id)}
        className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${entry.id === current.id && !listOnly
          ? 'bg-pink-500/10 text-zinc-950 dark:text-white' : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-white/5'}`}>
        <span className={`mt-0.5 shrink-0 ${entry.id === current.id && !listOnly ? 'text-pink-500' : 'text-zinc-400'}`} aria-hidden>{entry.icon}</span>
        <span className="min-w-0">
          <span className={`block text-sm ${entry.id === current.id && !listOnly ? 'font-semibold' : 'font-medium'}`}>{entry.title}</span>
          <span className="block text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">{entry.hint}</span>
        </span>
      </button>
    </li>
  );

  return (
    <div className="flex-1 overflow-y-auto bg-white dark:bg-suno">
      <div className="mx-auto max-w-6xl px-5 py-6 md:px-8">
        <header className={`mb-6 ${listOnly ? '' : 'max-md:hidden'}`}>
          <h1 className="text-2xl leading-8 font-bold text-zinc-950 dark:text-white">{page.title}</h1>
          <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">{page.intro}</p>
        </header>
        <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
        <nav aria-label={page.title} className={`${listOnly ? '' : 'max-md:hidden'} md:sticky md:top-0 md:self-start`}>
          {(['track', 'new'] as const).map(group => (
            <div key={group} className="mb-5 last:mb-0">
              <h2 className="mb-1.5 px-2.5 text-xs font-semibold uppercase tracking-[0.04em] text-zinc-600 dark:text-zinc-400">{group === 'track' ? page.withTrack : page.createNew}</h2>
              <ul className="mt-1 space-y-0.5">{tools.filter(entry => entry.group === group).map(navItem)}</ul>
            </div>
          ))}
        </nav>
        <main aria-label={current.title} className={`min-w-0 ${listOnly ? 'max-md:hidden' : ''}`}>
          <button type="button" onClick={() => setListOnly(true)} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-zinc-600 hover:text-pink-600 md:hidden dark:text-zinc-300">
            <ChevronLeft size={16} aria-hidden />{page.title}
          </button>
          {needsTrack && trackBar}
          {pane}
        </main>
        </div>
      </div>
      {midiEditorOpen && <MidiEditor source={{ kind: 'new' }} onClose={() => setMidiEditorOpen(false)} />}
    </div>
  );
}
