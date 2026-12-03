import { useCallback, useEffect, useId, useLayoutEffect, useState } from 'react';
import { Library, Loader2, Play } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { rvcCodeText } from '../i18n/rvcCodes';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { apiUrl } from '../services/apiBase';
import { poll } from '../services/poll';
import {
  cancelQuick, chooseLastRvcVoice, quickActive, readQuick, readRvcBackend, RVC_BACKEND_STORAGE, startQuick, useLastRvcVoice,
  type QuickJob, type QuickRequest, type QuickWaiting, type RvcBackend, type SampleModel,
} from '../services/rvcQuick';
import { responseJson, voiceName, type Voice } from '../services/rvcVoices';
import { libraryChanged, useLibrarySongs } from '../services/studioQueries';
import { AudioCppModelInstall } from './HeartMuLaControls';
import { RvcCodedNote, codedOf, type Coded } from './RvcCodedNote';
import { RvcNativeRuntime } from './RvcNativeRuntime';
import { ToolDevice } from './ToolDevice';
import { AudioCompare } from './kit/AudioCompare';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { CatalogSegments } from './kit/Catalog';
import Combobox from './kit/Combobox';
import { Disclosure } from './kit/Disclosure';
import type { NoteAction } from './kit/ErrorNote';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './kit/FieldLabel';
import { RefTrim } from './kit/RefTrim';
import { Select } from './kit/Select';
import { SliderField } from './kit/SliderField';
import { SoundSource, recordingTime, type SoundPick } from './kit/SoundSource';
import { Stepper } from './kit/Stepper';

const SETUP_URL = '/v1/rvc/apply/setup';
const SEED_URL = '/v1/seed-vc';
const SAMPLE_LONGEST = 25;
const PREVIEW_LONGEST = 15;
const CARD = 'rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]';

type Engine = Exclude<RvcBackend, 'auto'>;
interface Setup {
  effective_backend: Engine | null;
  installing: boolean;
  download: { downloaded_bytes: number; total_bytes: number | null; done?: boolean; code?: string } | null;
  backends: Record<Engine, { ready: boolean; supported?: boolean; can_start?: boolean; reason?: string; missing_bytes?: number; runtime?: string | null }>;
}
interface SeedSetup {
  ready: boolean; model_ready: boolean; runtime_ready: boolean; bytes: number; missing_bytes: number; installable: boolean; model_source_url: string;
  soulx?: { ready: boolean; model_ready: boolean; soxr_ready: boolean; bytes: number; missing_bytes: number; installable: boolean };
}

const waitingKey = (waiting: QuickWaiting) => ({
  song: 'waitSong', score: 'waitScore', training: 'waitTraining', engine: 'waitEngine', replace: 'waitReplace', separation: 'waitSeparation',
} as const)[waiting];

/** The first tab of the page: a song, a voice (a ready one, or one taken from a sample) and one button; the work runs in the queue. */
export function RvcReplace({ voices, initialSongId, initialKind = 'voice', trainingActive = false, onPlaySong, onOpenPick, onSaved, onDisplayedJobChange }: {
  voices: Voice[] | null;
  initialSongId?: string;
  initialKind?: 'voice' | 'sample';
  /** A voice is training: the replacement would wait for it, which is said before the button is pressed. */
  trainingActive?: boolean;
  onPlaySong?: (songId: string) => void;
  onOpenPick: () => void;
  onSaved?: () => void;
  onDisplayedJobChange?: (jobId: string | null) => void;
}) {
  const { language, t } = useI18n();
  const text = voiceReplaceStrings[language];
  const apply = rvcApplyStrings[language];
  const replaceHintId = useId();
  const library = useLibrarySongs();
  const selected = useLastRvcVoice();
  const voice = voices?.find(item => item.id === selected);
  const burn = voice?.format === 'burn_safetensors';

  const [pick, setPick] = useState<SoundPick | null>(null);
  const [kind, setKind] = useState<'voice' | 'sample'>(initialKind);
  const [shift, setShift] = useState(0);
  const [blend, setBlend] = useState(0);
  const [backend, setBackend] = useState<RvcBackend>(readRvcBackend);
  const [model, setModel] = useState<SampleModel>('seed_vc');
  const [refPick, setRefPick] = useState<SoundPick | null>(null);
  const [refRange, setRefRange] = useState<[number, number] | null>(null);
  const [trimming, setTrimming] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [setup, setSetup] = useState<Setup>();
  const [seed, setSeed] = useState<SeedSetup>();
  const [setupRequest, setSetupRequest] = useState(0);
  const [setupFailed, setSetupFailed] = useState(false);
  const [job, setJob] = useState<QuickJob | null>(null);
  const [preview, setPreview] = useState<QuickJob | null>(null);
  const [failure, setFailure] = useState<Coded | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const reloadSetup = useCallback(() => {
    setSetupFailed(false);
    setFailure(current => current?.code === 'engines_unavailable' ? null : current);
    setSetupRequest(request => request + 1);
  }, []);

  useEffect(() => {
    if (!initialSongId || pick) return;
    const song = library.data?.find(entry => entry.id === initialSongId);
    if (song) setPick({ songId: song.id, title: song.title, origin: 'library', song });
  }, [initialSongId, library.data, pick]);

  const failed = (error: unknown) => setFailure(codedOf(error));

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const [rvc, seedStatus] = await Promise.all([
          responseJson<Setup>(await fetch(SETUP_URL, { signal: controller.signal })),
          responseJson<SeedSetup>(await fetch(apiUrl(SEED_URL), { signal: controller.signal })),
        ]);
        if (controller.signal.aborted) return;
        setSetup(rvc);
        setSeed(seedStatus);
      } catch (error) {
        if (!controller.signal.aborted) {
          setSetupFailed(true);
          setFailure({ code: 'engines_unavailable', detail: codedOf(error).detail });
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [setupRequest]);

  const installing = Boolean(setup?.installing);
  useEffect(() => {
    if (!installing) return;
    return poll(async () => {
      try { setSetup(await responseJson<Setup>(await fetch(SETUP_URL))); } catch (error) { failed(error); }
    }, 1000);
  }, [installing]);

  const displayedJobId = job?.id;
  useLayoutEffect(() => {
    if (!displayedJobId || !onDisplayedJobChange) return;
    onDisplayedJobChange(displayedJobId);
    return () => onDisplayedJobChange(null);
  }, [displayedJobId, onDisplayedJobChange]);

  const jobId = job && quickActive(job) ? job.id : null;
  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    const stop = poll(async () => {
      try {
        const next = await readQuick(jobId, controller.signal);
        if (controller.signal.aborted) return;
        setJob(next);
        if (!quickActive(next)) {
          setCancelling(false);
          if (next.take) { onSaved?.(); void libraryChanged(); }
        }
      } catch (error) {
        if (!controller.signal.aborted) failed(error);
      }
    }, 1200);
    return () => { controller.abort(); stop(); };
  }, [jobId, onSaved]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch('/v1/rvc/quick', { signal: controller.signal }).then(responseJson<QuickJob[]>).then(list => {
      const running = Array.isArray(list) ? list.find(quickActive) : undefined;
      if (!controller.signal.aborted && running) setJob(current => current ?? running);
    }).catch((error: unknown) => { if (!controller.signal.aborted) failed(error); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!job || pick) return;
    const song = library.data?.find(entry => entry.id === job.song_id);
    if (song) setPick({ songId: song.id, title: song.title, origin: 'library', song });
  }, [job, pick, library.data]);

  const previewId = preview && quickActive(preview) ? preview.id : null;
  useEffect(() => {
    if (!previewId) return;
    const controller = new AbortController();
    const stop = poll(async () => {
      try {
        const next = await readQuick(previewId, controller.signal);
        if (!controller.signal.aborted) setPreview(next);
      } catch (error) {
        if (!controller.signal.aborted) failed(error);
      }
    }, 800);
    return () => { controller.abort(); stop(); };
  }, [previewId]);

  const duration = (item: SoundPick | null) => item?.seconds ?? item?.song?.durationSeconds;
  const sampleRange: [number, number] | null = refPick
    ? refRange ?? [0, Math.min(SAMPLE_LONGEST, duration(refPick) ?? SAMPLE_LONGEST)]
    : null;
  const showTrimButton = (duration(refPick) ?? SAMPLE_LONGEST) > SAMPLE_LONGEST && !trimming;

  const fastSetup = setup?.backends['vocal-fast-rs'];
  const spareSetup = setup?.backends['audio.cpp'];
  const fastSupported = fastSetup ? fastSetup.runtime !== null : true;
  const sparePath = backend === 'audio.cpp' || (backend === 'auto' && !fastSupported);
  const candidate: Engine | null | undefined = burn ? 'burn-cuda' : backend === 'auto'
    ? fastSetup?.can_start ? 'vocal-fast-rs' : setup?.effective_backend
    : backend as Engine;
  const candidateStatus = candidate ? setup?.backends[candidate] : undefined;
  const voiceReady = burn || Boolean(candidateStatus && (candidateStatus.ready || candidateStatus.can_start));
  const sampleReady = model === 'soulx_singer_svc'
    ? Boolean(seed?.soulx?.ready) : Boolean(seed?.ready);
  const engineReady = kind === 'voice' ? voiceReady : sampleReady;
  const hasIndex = Boolean(voice?.index_name);

  const request = (): QuickRequest | null => {
    if (!pick) return null;
    if (kind === 'sample') {
      if (!refPick) return null;
      return { song_id: pick.songId, reference: {
        song_id: refPick.songId,
        ...(refRange ? { start_seconds: refRange[0], end_seconds: refRange[1] } : {}),
        separate: refPick.origin === 'library', title: refPick.title, model,
      } };
    }
    if (!voice) return null;
    return { song_id: pick.songId, voice_id: voice.id, backend: burn ? 'burn-cuda' : backend,
      semitone_shift: shift, retrieval_blend: hasIndex ? blend / 100 : 0 };
  };

  const run = async (body: QuickRequest, onJob: (job: QuickJob) => void) => {
    setStarting(true);
    setFailure(null);
    try {
      const started = await startQuick(body);
      onJob(started);
      if (started.take && !quickActive(started)) { onSaved?.(); void libraryChanged(); }
    } catch (error) {
      failed(error);
    } finally {
      setStarting(false);
    }
  };
  const replace = () => {
    const body = request();
    if (!body) return;
    setCancelling(false);
    setJob(null);
    void run(body, setJob);
  };
  const listen = (start: number, end: number) => {
    const body = request();
    if (!body) return;
    setPreview(null);
    void run({ ...body, kind: 'preview', start_seconds: start, end_seconds: end }, setPreview);
  };
  const stop = async (target: QuickJob, set: (job: QuickJob) => void) => {
    setCancelling(true);
    try { set(await cancelQuick(target.id)); } catch (error) { failed(error); } finally { setCancelling(false); }
  };

  const mediaUrl = pick ? apiUrl(`/v1/library/media/${encodeURIComponent(pick.songId)}`) : '';
  const busy = starting || Boolean(job && quickActive(job));
  const blockedReason = (() => {
    if (busy) return 'blockedBusy';
    if (!pick) return 'blockedSong';
    if (kind === 'sample' && !refPick) return 'blockedSample';
    if (kind === 'voice' && !voice) {
      if (!voices) return 'blockedVoiceList';
      if (selected) return 'blockedVoiceUnavailable';
      return voices.length === 0 ? 'blockedNoVoices' : 'blockedVoice';
    }
    if (!engineReady) {
      if (!(kind === 'voice' ? setup : seed)) return setupFailed ? 'blockedEngineStatus' : 'checking';
      return kind === 'voice' ? 'blockedVoiceEngine' : 'blockedSampleEngine';
    }
    return null;
  })();
  const canReplace = blockedReason === null;
  const offerVoiceDownload = blockedReason === 'blockedNoVoices' || blockedReason === 'blockedVoiceUnavailable';
  const mb = (bytes: number) => new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(bytes / 1_000_000);

  const stageText = (item: QuickJob) => item.status === 'queued' && item.waiting ? text[waitingKey(item.waiting)]
    : item.status === 'separating' ? text.stageSeparating : item.status === 'converting' ? text.stageConverting : text.stageQueued;

  const noteAction = (item: Coded, original: QuickRequest | undefined): NoteAction | undefined => {
    if (!original) return undefined;
    const again = (changes?: Partial<QuickRequest>) => () => { void run({ ...original, ...changes }, setJob); };
    switch (item.code) {
      case 'stem_mismatch': return { label: text.restart, run: again({ reseparate: true }) };
      case 'song_trashed': return { label: t('restore'), run: () => {
        void fetch(`/v1/library/trash/${encodeURIComponent(original.song_id)}/restore`, { method: 'POST' })
          .then(responseJson).then(() => setFailure(null)).catch(failed);
      } };
      case 'separator_missing': return { label: text.download, run: () => {
        void fetch('/v1/separation/install', { method: 'POST' }).then(responseJson).then(() => setFailure(null)).catch(failed);
      } };
      case 'sample_missing': return { label: text.pickSample, run: () => { setRefPick(null); setFailure(null); } };
      case 'interrupted': return { label: text.restart, run: again() };
      case 'conversion_failed': case 'separation_failed': case 'download_failed': return { label: text.retry, run: again() };
      default: return undefined;
    }
  };

  const downloadControl = (() => {
    if (kind === 'sample') {
      if (!seed || sampleReady) return null;
      if (model === 'seed_vc') return seed.installable
        ? <AudioCppModelInstall model="seed_vc" bytes={seed.missing_bytes} fit
            target={{ catalogue: SEED_URL, installPath: `${SEED_URL}/install`, label: 'Seed-VC' }}
            licenseUrl={seed.model_source_url} language={language} onInstalled={reloadSetup} /> : null;
      return seed.soulx
        ? <AudioCppModelInstall model="soulx_singer_svc" bytes={seed.soulx.missing_bytes || seed.soulx.bytes} fit language={language} onInstalled={reloadSetup} />
        : null;
    }
    if (!voice || burn || voiceReady || !setup) return null;
    if (sparePath) {
      return installing ? (
        <div className="flex items-center gap-3 text-xs" role="status">
          <Loader2 size={14} className="animate-spin" aria-hidden />
          <span>{text.downloading}</span>
          {setup.download?.total_bytes ? <progress className="w-40 accent-pink-500" aria-label={text.downloading}
            value={Math.min(setup.download.downloaded_bytes, setup.download.total_bytes)} max={setup.download.total_bytes} /> : null}
          <SecondaryButton onClick={() => void fetch(SETUP_URL, { method: 'DELETE' }).then(responseJson).then(reloadSetup).catch(failed)}>{t('cancel')}</SecondaryButton>
        </div>
      ) : (
        <PrimaryButton onClick={() => void fetch(SETUP_URL, { method: 'POST' }).then(responseJson).then(reloadSetup).catch(failed)}>
          {spareSetup?.missing_bytes ? text.downloadSize.replace('{size}', mb(spareSetup.missing_bytes)) : text.download}
        </PrimaryButton>
      );
    }
    return <RvcNativeRuntime key={backend === 'vocal-fast-metal' ? 'metal' : 'default'} metal={backend === 'vocal-fast-metal'} onInstalled={reloadSetup} disabled={busy} />;
  })();

  const engineOptions = [
    { value: 'auto' as RvcBackend, label: text.engineAuto },
    ...(fastSupported ? [{ value: 'vocal-fast-rs' as RvcBackend, label: text.engineFast }] : []),
    ...(setup?.backends['vocal-fast-metal']?.supported ? [{ value: 'vocal-fast-metal' as RvcBackend, label: text.engineFastMetal }] : []),
    { value: 'audio.cpp' as RvcBackend, label: text.engineSpare },
  ];
  const jobSongTitle = library.data?.find(entry => entry.id === job?.song_id)?.title
    ?? (pick && pick.songId === job?.song_id ? pick.title : text.jobs);
  const completed = job?.status === 'completed' && job.take;
  const existingId = job?.existing_take_id ?? null;
  const showSong = (songId: string) => window.dispatchEvent(new CustomEvent('yue:show-song', { detail: { songId } }));

  return (
    <div className={`${CARD} space-y-4`}>
      <div className="grid gap-5 md:grid-cols-2">
      <SoundSource place="voice-replace-song" label={text.song} hint={text.songHint} sources={['library', 'file']} value={pick} onChange={next => {
        setPick(next); setJob(null); setPreview(null); setFailure(null);
      }} disabled={busy} />

      <div className="grid content-start text-xs">
        <FieldLabel>{text.voiceKind}</FieldLabel>
        <FieldHint>{text.voiceHint}</FieldHint>
        <div className="mb-2">
          <CatalogSegments<'voice' | 'sample'> fill value={kind} onChange={setKind} label={text.voiceKind}
            options={[{ value: 'voice', label: text.kindReady }, { value: 'sample', label: text.kindSample }]} />
        </div>
        {kind === 'voice' ? (
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0 flex-1">
              <Combobox label={text.voice} value={voice?.id ?? ''} placeholder={voices && voices.length === 0 ? text.noVoices : text.chooseVoice}
                inputClassName={`${FIELD_CONTROL} font-semibold placeholder:font-normal`}
                onChange={id => chooseLastRvcVoice(id)}
                options={(voices ?? []).map(item => ({ value: item.id, label: voiceName(item), cover: null }))} />
            </div>
            {!offerVoiceDownload && <SecondaryButton onClick={onOpenPick} className="shrink-0">
              {voices && voices.length === 0 ? text.pickVoice : text.pickMore}
            </SecondaryButton>}
          </div>
        ) : (
          <div className="grid gap-2">
            <SoundSource place="voice-sample" label={text.sample} hint={text.sampleHint} defaultSource="mic"
              need={{ min: 1, good: 10, max: SAMPLE_LONGEST }} value={refPick} disabled={busy}
              onChange={next => { setRefPick(next); setRefRange(null); setTrimming(false); }} />
            {refPick && sampleRange && (
              <div className="grid gap-2 text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">
                {(refRange || showTrimButton) && <p>
                  {refRange && text.samplePiece.replace('{from}', recordingTime(refRange[0])).replace('{to}', recordingTime(refRange[1]))}
                  {showTrimButton && <>{' '}
                    <button type="button" className="font-semibold text-pink-600 underline-offset-2 hover:underline dark:text-pink-300"
                      onClick={() => setTrimming(true)}>{text.samplePieceChange}</button></>}
                </p>}
                {trimming && <RefTrim url={apiUrl(`/v1/library/media/${encodeURIComponent(refPick.songId)}`)} limit={SAMPLE_LONGEST} min={1}
                  initial={sampleRange} busy={false} onApply={(start, end) => { setRefRange([start, end]); setTrimming(false); }} />}
              </div>
            )}
          </div>
        )}
      </div>
      </div>

      <Disclosure title={text.settings}>
        <div className="grid gap-4 pt-2">
          {kind === 'voice' ? (
            <>
              <div className="grid gap-1.5">
                <FieldLabel>{text.pitch}</FieldLabel>
                <Stepper label={text.pitch} value={shift} min={-24} max={24} onChange={setShift} />
              </div>
              {hasIndex || !voice
                ? <SliderField label={text.closeness} value={String(blend)} fallback={0} min={0} max={100} step={5} suffix="%"
                    disabled={!hasIndex} onChange={value => setBlend(Number(value))} />
                : <FieldHint>{text.closenessNone}</FieldHint>}
              <div className="grid gap-1.5">
                <FieldLabel>{text.engine}</FieldLabel>
                {burn
                  ? <p className="text-xs text-zinc-600 dark:text-zinc-300">{text.engineNvidiaOnly}</p>
                  : <Select<RvcBackend> label={text.engine} value={backend} options={engineOptions} disabled={busy} onChange={next => {
                    setBackend(next);
                    try { localStorage.setItem(RVC_BACKEND_STORAGE, next); } catch { /* the choice is only a convenience */ }
                    if (voice) chooseLastRvcVoice(voice.id, next);
                  }} />}
              </div>
              {!burn && sparePath && <ToolDevice tool="voice" disabled={busy} onChange={reloadSetup} />}
            </>
          ) : (
            <>
              <div className="grid gap-1.5">
                <FieldLabel>{text.model}</FieldLabel>
                <Select<SampleModel> label={text.model} value={model} disabled={busy} onChange={setModel} options={[
                  { value: 'seed_vc', label: text.modelSeed }, { value: 'soulx_singer_svc', label: text.modelSoulx },
                ]} />
              </div>
              <ToolDevice tool="voice" disabled={busy} onChange={reloadSetup} />
            </>
          )}
        </div>
      </Disclosure>

      {failure && <RvcCodedNote failure={failure} general={text.failedGeneric} onClose={() => setFailure(null)}
        action={noteAction(failure, job?.request ?? request() ?? undefined)} />}

      {trainingActive && <p role="status" className="text-xs text-zinc-600 dark:text-zinc-300">{text.trainingNow}</p>}

      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-zinc-200 pt-4 dark:border-white/10">
        <div id={replaceHintId} role="status" className="min-w-0 flex-1 basis-48">
          {blockedReason && <p className="text-xs text-zinc-600 dark:text-zinc-300">{apply[blockedReason]}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {kind === 'voice' && voice && pick && (
            <SecondaryButton disabled={busy || !voiceReady || starting} aria-expanded={previewOpen} onClick={() => setPreviewOpen(open => !open)}>{text.preview}</SecondaryButton>
          )}
          {offerVoiceDownload && <SecondaryButton onClick={onOpenPick}>{apply.openVoiceCatalog}</SecondaryButton>}
          {blockedReason === 'blockedEngineStatus' && <SecondaryButton onClick={reloadSetup}>{apply.retry}</SecondaryButton>}
          {downloadControl}
          <PrimaryButton disabled={!canReplace} aria-describedby={blockedReason ? replaceHintId : undefined} onClick={replace}>
            {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : null}{text.replace}
          </PrimaryButton>
        </div>
      </div>

      {previewOpen && pick && (
        <div className="grid gap-2 border-t border-zinc-200 pt-3 dark:border-white/10">
          <FieldLabel>{text.previewFragment}</FieldLabel>
          <RefTrim url={mediaUrl} limit={PREVIEW_LONGEST} min={0.5} busy={Boolean(previewId) || starting} onApply={listen} />
          {preview && quickActive(preview) && (
            <div className="flex items-center gap-3 text-xs" role="status">
              <Loader2 size={14} className="animate-spin" aria-hidden /><span>{stageText(preview)}</span>
              <SecondaryButton disabled={cancelling} onClick={() => void stop(preview, setPreview)}>{cancelling ? text.cancelling : t('cancel')}</SecondaryButton>
            </div>
          )}
          {preview?.status === 'completed' && preview.preview && (
            <div className="grid gap-1">
              <AudioCompare key={preview.id} original={apiUrl(preview.preview.before_url)} processed={apiUrl(preview.preview.after_url)} />
              <FieldHint>{text.previewNote}</FieldHint>
            </div>
          )}
          {preview && !quickActive(preview) && preview.code && preview.status !== 'completed' && (
            <RvcCodedNote failure={{ code: preview.code, detail: preview.detail }} general={text.failedGeneric} />
          )}
        </div>
      )}

      {job && (
        <section className="grid gap-2 border-t border-zinc-200 pt-3 text-sm dark:border-white/10" aria-label={text.jobs}>
          <p className="font-semibold text-zinc-900 dark:text-white">{text.jobInSong.replace('{song}', jobSongTitle).replace('{label}', job.label)}</p>
          {quickActive(job) && (
            <div className="flex flex-wrap items-center gap-3 text-xs" role="status">
              <Loader2 size={14} className="animate-spin" aria-hidden /><span>{cancelling ? text.cancelling : stageText(job)}</span>
              <SecondaryButton disabled={cancelling} onClick={() => void stop(job, setJob)}>{t('cancel')}</SecondaryButton>
            </div>
          )}
          {job.status === 'cancelled' && <p role="status">{rvcCodeText(language, 'cancelled')}</p>}
          {(job.status === 'failed' || job.status === 'interrupted') && (
            <RvcCodedNote failure={{ code: job.code, detail: job.detail }} general={text.failedGeneric}
              action={noteAction({ code: job.status === 'interrupted' ? 'interrupted' : job.code, detail: job.detail }, job.request)} />
          )}
          {completed && (
            <div className="grid gap-2">
              <p role="status" className="font-semibold">{existingId ? text.existing : text.resultSaved}</p>
              <div className="flex flex-wrap gap-2">
                {onPlaySong && <SecondaryButton onClick={() => onPlaySong(existingId ?? job.take!.song_id)}><Play size={14} aria-hidden />{text.play}</SecondaryButton>}
                <SecondaryButton onClick={() => showSong(existingId ?? job.take!.song_id)}><Library size={14} aria-hidden />{existingId ? text.open : text.openLibrary}</SecondaryButton>
                <SecondaryButton onClick={() => { setJob(null); setPreview(null); }}>{text.anotherVoice}</SecondaryButton>
              </div>
              <Disclosure title={text.compare}>
                <AudioCompare key={job.id} original={apiUrl(`/v1/library/media/${encodeURIComponent(job.song_id)}`)} processed={apiUrl(job.take!.audio_url)} />
                <FieldHint>{text.compareNote}</FieldHint>
              </Disclosure>
              {job.take!.effective_backend && (
                <Disclosure title={text.details}>
                  <p className="text-xs">{text.savedVia.replace('{engine}', String(job.take!.effective_backend))}</p>
                </Disclosure>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
