import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FieldError } from './FieldLabel';
import { Notice } from './Notice';
import { PreviewVolume, usePreviewVolume } from './PreviewVolume';
import { Circle, FileAudio, Loader2, Pause, Play, Square, Upload } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { soundSourceStrings } from '../../i18n/soundSource';
import { serviceErrorStrings } from '../../i18n/ruFixServiceErrors';
import type { Language } from '../../i18n/translations';
import { apiUrl } from '../../services/apiBase';
import { AUDIO_ACCEPT, AUDIO_EXTENSIONS } from '../../services/audioFiles';
import { MIC_FAILURE_EVENT, type MicFailureDetail, type MicProblem } from '../../services/mic';
import { PERSON_ONLY, byPerson } from '../../services/person';
import { LibrarySongPicker, useFinishedSongs } from '../LibrarySongPicker';
import type { Song } from '../../types';
import { SecondaryButton } from './Buttons';
import { CatalogSegments } from './Catalog';
import { ErrorNote, FailureNote, failureOf } from './ErrorNote';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './FieldLabel';
import { Select } from './Select';

export type SoundSourceKind = 'library' | 'mic' | 'file';

/** What the person gave: always a library song, whichever way it came in. */
export interface SoundPick {
  songId: string;
  title: string;
  origin: SoundSourceKind;
  seconds?: number;
  /** The library song itself, when it was chosen from the list. */
  song?: Song;
}

/** Seconds the place needs: the least it takes at all, enough for a good result, and the most it uses (a recording stops there). */
export interface SoundNeed {
  min: number;
  good: number;
  max: number;
}

export const recordingTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const remote = typeof window !== 'undefined' && !['localhost', '127.0.0.1', '[::1]', 'tauri.localhost'].includes(window.location.hostname)
  && window.location.protocol !== 'tauri:';
const os = typeof navigator === 'undefined' ? 'linux' : /Windows/i.test(navigator.userAgent) ? 'windows' : /Mac/i.test(navigator.userAgent) ? 'mac' : 'linux';
const microphoneChanged: Record<Language | 'sl', (name: string) => string> = {
  de: name => `Das gewählte Mikrofon wurde getrennt. Jetzt wird „${name}“ verwendet.`,
  sl: name => `Izbrani mikrofon se je odklopil. Zdaj se uporablja „${name}“.`,
  en: name => `The selected microphone disconnected. Now using “${name}”.`,
  ru: name => `Выбранный микрофон отключился. Теперь используется «${name}».`,
  zh: name => `所选麦克风已断开。现在使用“${name}”。`,
  ja: name => `選択したマイクが切断されました。現在は「${name}」を使用しています。`,
  ko: name => `선택한 마이크의 연결이 끊겼습니다. 이제 “${name}”을(를) 사용합니다.`,
  pt: name => `O microfone selecionado foi desligado. Agora está a ser usado “${name}”.`,
  hu: name => `A kiválasztott mikrofon levált. Most a(z) „${name}” van használatban.`,
};

const recordingStopErrors: Record<Language | 'sl', Record<'recording_id_required' | 'recording_mismatch' | 'not_recording', string>> = {
  de: {
    recording_id_required: 'Die Mikrofonaufnahme konnte nicht zugeordnet werden.',
    recording_mismatch: 'Es läuft eine andere Aufnahme. Sie wurde nicht gestoppt.',
    not_recording: 'Das Mikrofon nimmt nicht mehr auf.',
  },
  sl: {
    recording_id_required: 'Posnetka z mikrofona ni bilo mogoče povezati.',
    recording_mismatch: 'Teče drugo snemanje. Ni bilo ustavljeno.',
    not_recording: 'Mikrofon ne snema več.',
  },
  en: {
    recording_id_required: 'The microphone recording could not be identified.',
    recording_mismatch: 'A different take is now recording. It was not stopped.',
    not_recording: 'The microphone is no longer recording.',
  },
  ru: {
    recording_id_required: 'Не удалось определить запись с микрофона.',
    recording_mismatch: 'Сейчас записывается другой дубль. Его запись не остановлена.',
    not_recording: 'Микрофон уже не записывает.',
  },
  zh: {
    recording_id_required: '无法识别这次麦克风录音。',
    recording_mismatch: '麦克风正在录制另一段音频，未停止录制。',
    not_recording: '麦克风已不在录音。',
  },
  ja: {
    recording_id_required: 'マイクの録音を特定できませんでした。',
    recording_mismatch: '別のテイクを録音中です。その録音は停止していません。',
    not_recording: 'マイクはすでに録音を終了しています。',
  },
  ko: {
    recording_id_required: '마이크 녹음을 식별할 수 없습니다.',
    recording_mismatch: '다른 테이크가 녹음 중입니다. 해당 녹음은 중지되지 않았습니다.',
    not_recording: '마이크가 더 이상 녹음 중이 아닙니다.',
  },
  pt: {
    recording_id_required: 'Não foi possível identificar a gravação do microfone.',
    recording_mismatch: 'Está em curso outra gravação. Não foi interrompida.',
    not_recording: 'O microfone já não está a gravar.',
  },
  hu: {
    recording_id_required: 'A mikrofonfelvételt nem sikerült azonosítani.',
    recording_mismatch: 'Már egy másik felvétel készül. Az nem állt le.',
    not_recording: 'A mikrofon már nem rögzít.',
  },
};

function remembered(place: string, sources: SoundSourceKind[], fallback: SoundSourceKind): SoundSourceKind {
  try {
    const kept = localStorage.getItem(`studio.soundSource.${place}`) as SoundSourceKind | null;
    return kept && sources.includes(kept) ? kept : fallback;
  } catch {
    return fallback;
  }
}

export type MicState = { devices: { id: string; name: string }[]; recording: boolean; recording_id: string | null; seconds: number | null; level: number; full: boolean };
type MicStatus = MicState & { code?: string; error?: string };
type MicStopBody = { song_id?: string; title?: string; seconds?: number; code?: string; error?: string; min_seconds?: number };
type SavedMicTake = Pick<MicStopBody, 'title' | 'seconds'> & { song_id: string };
type MicSavedDetail = SavedMicTake & { takeId: symbol };
type MicTake = { recordingId: string; token: symbol };
type Problem = MicProblem & { filename?: string; minSeconds?: number; interrupted?: boolean };

const MIC_SAVED_EVENT = 'yue:mic-saved';
const MIC_INTERRUPTED_EVENT = 'yue:mic-interrupted';
// The take outlives the form; only the instance holding its token can select it.
let activeMicTake: MicTake | null = null;
let startingMic = false;
let stoppingMic = false;
let statusRead = 0;
let appliedStatusRead = 0;
let reportedMicFailure = false;

export async function readMicStatus(signal?: AbortSignal) {
  const take = activeMicTake;
  const read = ++statusRead;
  const canTrack = !startingMic && !stoppingMic;
  const response = await fetch(apiUrl('/v1/mic'), signal && { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const state = await response.json() as MicStatus;
  if (typeof state.recording !== 'boolean' || !Array.isArray(state.devices)) throw new Error('Invalid microphone state');
  if (canTrack && take === activeMicTake && !startingMic && !stoppingMic && !signal?.aborted && read > appliedStatusRead) {
    appliedStatusRead = read;
    if (!state.recording || take?.recordingId !== state.recording_id) activeMicTake = null;
    const failed = !state.recording && Boolean(state.code || state.error);
    const firstFailure = failed && !reportedMicFailure;
    reportedMicFailure = failed;
    if (firstFailure) {
      const takeId = take?.token ?? null;
      const detail: MicFailureDetail = { takeId, problem: { code: state.code || 'unavailable', detail: state.error } };
      const unclaimed = !takeId || window.dispatchEvent(new CustomEvent(MIC_INTERRUPTED_EVENT, { cancelable: true, detail }));
      if (unclaimed) window.dispatchEvent(new CustomEvent(MIC_FAILURE_EVENT, { detail }));
    }
  }
  return state;
}

export function stopMic(request: { recording_id: string; title: string; discard?: boolean }) {
  if (startingMic || stoppingMic) return null;
  const take = activeMicTake?.recordingId === request.recording_id ? activeMicTake : null;
  const takeId = take?.token;
  stoppingMic = true;
  appliedStatusRead = statusRead;
  return fetch(apiUrl('/v1/mic/stop'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }).then(async response => {
    const body = await response.json() as MicStopBody;
    if (take && (response.ok || body.code === 'not_recording' || body.code === 'recording_mismatch')) activeMicTake = null;
    if (response.ok && !request.discard && body.song_id && takeId) {
      const detail: MicSavedDetail = { takeId, song_id: body.song_id, title: body.title, seconds: body.seconds };
      window.dispatchEvent(new CustomEvent(MIC_SAVED_EVENT, { detail }));
    }
    return { response, body, takeId };
  }).finally(() => { stoppingMic = false; });
}

export function micRecordingTitle(language: Language) {
  const stamp = new Date().toLocaleString(language, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return `${soundSourceStrings[language].recordingTitle} · ${stamp}`;
}

export function micProblemText(language: Language, problem: Problem, device: string, seconds: number, need?: SoundNeed) {
  const text = soundSourceStrings[language];
  const errors = serviceErrorStrings[language];
  switch (problem.code) {
    case 'no_device': return text.noDevice;
    case 'device_gone': return text.deviceGone(device);
    case 'mic_device_lost': return text.micDeviceLost;
    case 'recording_save_failed': return text.micSaveFailed;
    case 'in_use': return text.inUse;
    case 'silent': return `${text.silent} ${text.silentWhere[os]}.`;
    case 'too_short': return text.tooShort(recordingTime(need?.min ?? 1), recordingTime(need?.good ?? 10));
    case 'not_audio': return problem.filename ? text.notAudio(problem.filename) : errors.soundUploadFailed;
    case 'busy': return text.busyElsewhere(recordingTime(seconds));
    case 'upload': return errors.soundUploadFailed;
    case 'mic_status': return errors.microphoneStatusFailed;
    case 'recording_song_missing': return errors.recordingSongMissing;
    case 'recording_id_required':
    case 'recording_mismatch':
    case 'not_recording': return recordingStopErrors[language][problem.code];
    default: return errors.recordingFailed;
  }
}

/**
 * Where a tool takes its sound: a track of the library, a recording from the microphone, or a file. One control in
 * every place, Speech Studio's recorder underneath; whatever the person gives lands in the library, so every other
 * tool takes it from there too. The microphone turns on only by the person's own click.
 */
export function SoundSource({ place, label, hint, checklist, sources = ['library', 'mic', 'file'], defaultSource, need, titleFor, value, onChange, disabled, none, showLabel = true, missing, exclude }: {
  /** The place's name, for the source it remembers. */
  place: string;
  label: string;
  /** What the place needs, in a line: length, what kind of sound. */
  hint?: string;
  /** How to record well here; the general advice when absent. */
  checklist?: string;
  sources?: SoundSourceKind[];
  defaultSource?: SoundSourceKind;
  need?: SoundNeed;
  /** The library name of a recording, in the person's language. */
  titleFor?: () => string;
  value: SoundPick | null;
  onChange: (pick: SoundPick | null) => void;
  disabled?: boolean;
  /** The library list's first entry for choosing nothing, where the place works without a sound too. */
  none?: string;
  /** False where the form names the field itself. */
  showLabel?: boolean;
  /** The list's words for a chosen song that is no longer in the library. */
  missing?: string;
  exclude?: string[];
}) {
  const { language } = useI18n();
  const text = soundSourceStrings[language];
  // a sound already chosen opens where it is; otherwise the place's last source, or its default
  const [source, setSourceState] = useState<SoundSourceKind>(() => value && sources.includes(value.origin) ? value.origin : remembered(place, sources, defaultSource ?? sources[0]));
  const setSource = (next: SoundSourceKind) => {
    setSourceState(next);
    try { localStorage.setItem(`studio.soundSource.${place}`, next); } catch { /* the choice is only a convenience */ }
  };
  const { songs, loaded, error, retry } = useFinishedSongs();
  const [mic, setMic] = useState<MicState | null>(null);
  const [{ id: device, changed: deviceChanged }, setDevice] = useState({ id: '', changed: false });
  const recordingDevice = useRef(device);
  const [phase, setPhase] = useState<'idle' | 'countdown' | 'recording' | 'saving'>('idle');
  const [count, setCount] = useState(3);
  const [quietSince, setQuietSince] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLAudioElement | null>(null);
  const [previewVolume, setPreviewVolume] = usePreviewVolume(player);
  const picker = useRef<HTMLInputElement>(null);
  const countdown = useRef<number | null>(null);
  const mounted = useRef(false);
  const cancelPendingStart = useRef<(() => void) | null>(null);
  const ownedTake = useRef<MicTake | null>(null);
  const micRead = useRef(0);
  const busy = phase !== 'idle' || uploading !== null;
  const sourceDisabled = disabled || busy;
  const draggingFile = over && !sourceDisabled;
  const elsewhere = phase === 'idle' && mic?.recording === true;
  const displayedRecordingId = phase === 'recording' ? ownedTake.current?.recordingId : mic?.recording_id;

  const readMic = useCallback(async (signal?: AbortSignal) => {
    const read = ++micRead.current;
    try {
      const state = await readMicStatus(signal);
      if (signal?.aborted || read !== micRead.current) return null;
      setMic(state);
      setProblem(current => (current?.code === 'mic_status' ? null : current));
      setDevice(current => {
        if (state.devices.some(input => input.id === current.id)) return current;
        const first = state.devices[0];
        return first ? { id: first.id, changed: current.id !== '' } : { id: '', changed: false };
      });
      return state;
    } catch (failure) {
      if (!signal?.aborted && read === micRead.current) {
        setProblem({ code: 'mic_status', detail: failure instanceof Error ? failure.message : String(failure) });
      }
      return null;
    }
  }, []);

  useLayoutEffect(() => { recordingDevice.current = device; }, [device]);
  useEffect(() => { if (source === 'mic' && !mic) void readMic(); }, [source, mic, readMic]);
  useEffect(() => {
    if (source !== 'mic' || !elsewhere) return;
    const controller = new AbortController();
    let reading = false;
    const timer = window.setInterval(() => {
      if (reading) return;
      reading = true;
      void readMic(controller.signal).finally(() => { reading = false; });
    }, 1000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [elsewhere, readMic, source]);
  useEffect(() => {
    setPlaying(false);
    return () => {
      const audio = player.current;
      player.current = null;
      if (!audio) return;
      audio.onended = null;
      audio.pause();
      audio.currentTime = 0;
    };
  }, [value?.songId]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (countdown.current !== null) {
        window.clearInterval(countdown.current);
        countdown.current = null;
      }
    };
  }, []);

  const selectTake = useCallback((body: SavedMicTake) => {
    setProblem(current => current?.code === 'unavailable' ? null : current);
    try {
      onChange({ songId: body.song_id, title: body.title ?? text.recordingTitle, origin: 'mic', seconds: body.seconds });
    } catch (failure) {
      setProblem({ code: 'unavailable', detail: failure instanceof Error ? failure.message : String(failure) });
    }
  }, [onChange, text.recordingTitle]);

  useLayoutEffect(() => {
    const saved = (event: Event) => {
      const take = (event as CustomEvent<MicSavedDetail>).detail;
      if (ownedTake.current?.token !== take.takeId) return;
      ownedTake.current = null;
      setMic(current => current && { ...current, recording: false, recording_id: null, seconds: null, level: 0, full: false });
      setPhase('idle');
      setQuietSince(null);
      selectTake(take);
    };
    const interrupted = (event: Event) => {
      const { takeId, problem } = (event as CustomEvent<MicFailureDetail>).detail;
      if (!takeId || ownedTake.current?.token !== takeId) return;
      event.preventDefault();
      ownedTake.current = null;
      setMic(current => current && { ...current, recording: false, recording_id: null, seconds: null, level: 0, full: false });
      setPhase('idle');
      setQuietSince(null);
      setProblem({ ...problem, interrupted: true });
    };
    window.addEventListener(MIC_SAVED_EVENT, saved);
    window.addEventListener(MIC_INTERRUPTED_EVENT, interrupted);
    return () => {
      window.removeEventListener(MIC_SAVED_EVENT, saved);
      window.removeEventListener(MIC_INTERRUPTED_EVENT, interrupted);
    };
  }, [selectTake]);

  const stop = useCallback(async (recordingId: string | null | undefined, discard = false) => {
    if (!recordingId) {
      setProblem({ code: 'recording_id_required' });
      return;
    }
    let requested = false;
    let refreshed = false;
    try {
      const request = stopMic({ recording_id: recordingId, discard, title: titleFor?.() ?? micRecordingTitle(language) });
      if (!request) return;
      requested = true;
      if (mounted.current) setPhase('saving');
      const { response, body, takeId } = await request;
      if (!response.ok) {
        setProblem({
          code: body.code ?? 'unavailable',
          detail: body.error ?? String(response.status),
          minSeconds: body.min_seconds,
        });
        if (body.code === 'recording_mismatch' || body.code === 'not_recording') {
          ownedTake.current = null;
          if (body.code === 'not_recording') window.dispatchEvent(new CustomEvent('yue:library-changed'));
          if (mounted.current) {
            setMic(current => current && { ...current, recording: false, recording_id: null, seconds: null, level: 0, full: false });
            await readMic();
            refreshed = true;
          }
        }
        return;
      }
      if (discard || !body.song_id) {
        ownedTake.current = null;
        if (!discard) {
          setProblem({ code: 'recording_song_missing' });
        }
        return;
      }
      if (!takeId && mounted.current) {
        ownedTake.current = null;
        selectTake({ ...body, song_id: body.song_id });
      }
      window.dispatchEvent(new CustomEvent('yue:library-changed'));
    } catch (failure) {
      setProblem({ code: 'unavailable', detail: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      if (requested && mounted.current) {
        setPhase('idle');
        setQuietSince(null);
        if (!refreshed) void readMic();
      }
    }
  }, [language, readMic, selectTake, titleFor]);

  useEffect(() => {
    if (phase !== 'recording') return;
    const take = ownedTake.current;
    if (!take) return;
    const controller = new AbortController();
    let reading = false;
    const timer = window.setInterval(() => {
      if (stoppingMic || reading) return;
      reading = true;
      void readMic(controller.signal).then(state => {
        reading = false;
        if (controller.signal.aborted || stoppingMic || !state || ownedTake.current !== take) return;
        if (!state.recording || state.recording_id !== take.recordingId) {
          ownedTake.current = null;
          setPhase(current => current === 'recording' ? 'idle' : current);
          setQuietSince(null);
          return;
        }
        if (state.full) {
          void stop(take.recordingId);
          return;
        }
        setQuietSince(since => state.level < 0.05 ? since ?? Date.now() : null);
      });
    }, 150);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [phase, readMic, stop]);

  const begin = async () => {
    if (startingMic || stoppingMic) {
      setProblem({ code: 'busy' });
      setPhase('idle');
      return;
    }
    const deviceId = recordingDevice.current;
    if (!deviceId) {
      setProblem({ code: 'no_device' });
      setPhase('idle');
      return;
    }
    startingMic = true;
    appliedStatusRead = statusRead;
    let cancelled = false;
    let take: MicTake;
    const cancelStart = () => { cancelled = true; };
    cancelPendingStart.current = cancelStart;
    try {
      const response = await fetch(apiUrl('/v1/mic/start'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device: deviceId, limit_seconds: need?.max, min_seconds: need?.min }),
      });
      if (!response.ok) {
        const body = await response.json() as { code?: string; error?: string };
        if (mounted.current) {
          const refusal = { code: body.code ?? 'unavailable', detail: body.error ?? String(response.status) };
          setProblem(refusal);
          if (refusal.code === 'device_gone' || refusal.code === 'no_device') {
            const state = await readMic();
            if (state && !state.devices.some(input => input.id === deviceId)) {
              setProblem(current => current === refusal ? null : current);
            }
          }
        }
        return;
      }
      let recordingId: string | undefined;
      let startProblem: Problem = { code: 'recording_id_required' };
      try {
        const body = await response.json() as { recording_id?: string } | null;
        recordingId = body?.recording_id;
      } catch (failure) {
        startProblem = { code: 'unavailable', detail: failure instanceof Error ? failure.message : String(failure) };
      }
      if (typeof recordingId !== 'string' || !recordingId) {
        if (!mounted.current && !cancelled) return;
        const state = await readMic();
        if (!state) return;
        if (!state.recording || typeof state.recording_id !== 'string' || !state.recording_id) {
          if (mounted.current) setProblem(startProblem);
          return;
        }
        recordingId = state.recording_id;
      }
      take = { recordingId, token: Symbol() };
      reportedMicFailure = false;
      activeMicTake = take;
      ownedTake.current = take;
    } catch (failure) {
      if (mounted.current) setProblem({ code: 'unavailable', detail: failure instanceof Error ? failure.message : String(failure) });
      return;
    } finally {
      startingMic = false;
      cancelPendingStart.current = null;
      if (mounted.current && !ownedTake.current) setPhase('idle');
    }
    if (cancelled) {
      await stop(take.recordingId, true);
    } else if (mounted.current) {
      setPhase('recording');
      void readMic();
    }
  };

  const record = (event: React.MouseEvent) => {
    if (!byPerson(event)) return;
    setProblem(null);
    setDevice(current => current.changed ? { ...current, changed: false } : current);
    ownedTake.current = null;
    setCount(3);
    setPhase('countdown');
    let left = 3;
    countdown.current = window.setInterval(() => {
      left -= 1;
      if (left > 0) { setCount(left); return; }
      if (countdown.current) window.clearInterval(countdown.current);
      countdown.current = null;
      void begin();
    }, 1000);
  };

  const cancelCountdown = () => {
    if (countdown.current) window.clearInterval(countdown.current);
    countdown.current = null;
    if (cancelPendingStart.current) {
      cancelPendingStart.current();
      setPhase('saving');
    } else setPhase('idle');
  };

  const upload = async (file: File) => {
    setProblem(null);
    const dot = file.name.lastIndexOf('.');
    const extension = file.name.slice(dot + 1).toLowerCase();
    if (dot === -1 || !AUDIO_EXTENSIONS.some(supported => supported === extension)) {
      setProblem({ code: 'not_audio', filename: file.name });
      return;
    }
    setUploading(file.name);
    try {
      const form = new FormData();
      form.append('audio', file);
      form.append('title', file.name.replace(/\.[^.]+$/, ''));
      const response = await fetch(apiUrl('/v1/library/import'), { method: 'POST', body: form });
      const body = await response.json().catch(() => null) as {
        id?: string; title?: string; metadata?: { duration_seconds?: number | null }; error?: string;
      } | null;
      if (!response.ok || !body?.id) throw new Error(body?.error || String(response.status));
      onChange({ songId: body.id, title: body.title ?? file.name, origin: 'file', seconds: body.metadata?.duration_seconds ?? undefined });
      window.dispatchEvent(new CustomEvent('yue:library-changed'));
    } catch (failure) {
      setProblem({ code: 'upload', detail: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      setUploading(null);
    }
  };

  const listen = () => {
    if (!value) return;
    player.current?.pause();
    if (playing) { setPlaying(false); return; }
    const audio = new Audio(apiUrl(`/v1/library/media/${encodeURIComponent(value.songId)}`));
    audio.volume = previewVolume;
    const updatePlayback = (next: boolean) => {
      if (player.current === audio) setPlaying(next);
    };
    audio.onended = () => updatePlayback(false);
    player.current = audio;
    void audio.play().then(() => updatePlayback(true), () => updatePlayback(false));
  };

  const seconds = mic?.seconds ?? 0;
  const level = mic?.level ?? 0;
  const loud = phase === 'recording' && level >= 0.98;
  const quiet = phase === 'recording' && quietSince !== null && Date.now() - quietSince > 3000;
  let title = value?.title ?? '';
  if (value?.origin === 'library' && !title) {
    title = songs.find(song => song.id === value.songId)?.title || value.songId;
  }
  const origin = value ? { library: text.fromLibrary, mic: text.fromMic, file: text.fromFile }[value.origin] : '';
  const minSeconds = problem?.minSeconds;
  const problemNeed = minSeconds === undefined ? need : {
    min: minSeconds,
    good: Math.max(need?.good ?? minSeconds, minSeconds),
    max: need?.max ?? minSeconds,
  };
  const deviceName = mic?.devices.find(input => input.id === device)?.name ?? '';
  const problemText = problem && micProblemText(language, problem, deviceName, seconds, problemNeed);
  const problemDetail = problem?.code === 'mic_status' && problem.detail ? text.failed(problem.detail) : problem?.detail;

  const elapsed = recordingTime(seconds);
  let lengthText = text.recording;
  if (need) {
    if (seconds < need.min) lengthText = text.needAtLeast(elapsed, recordingTime(need.min));
    else if (seconds < need.good) lengthText = text.canSave(elapsed, recordingTime(need.good));
    else lengthText = text.enough(elapsed, recordingTime(need.max));
  }

  return (
    <div className="grid text-xs">
      {showLabel && <FieldLabel>{label}</FieldLabel>}
      {hint && <FieldHint>{hint}</FieldHint>}
      {sources.length > 1 && (
        <fieldset disabled={sourceDisabled} className="mb-2">
          <CatalogSegments<SoundSourceKind> fill label={label} value={source} onChange={next => { setProblem(null); setSource(next); }}
            options={sources.map(kind => ({ value: kind, label: text[kind] }))} />
        </fieldset>
      )}

      {source === 'library' && (error != null && songs.length === 0 ? (
        <FailureNote compact failure={failureOf('songs', error)} action={{ label: text.retry, run: retry }} />
      ) : loaded && songs.length === 0 ? (
        <p className="text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">
          {text.emptyLibrary[0]}
          {sources.includes('mic') && <button type="button" className="font-semibold text-pink-600 underline-offset-2 hover:underline dark:text-pink-300" onClick={() => setSource('mic')}>{text.emptyLibrary[1]}</button>}
          {text.emptyLibrary[2]}
          {sources.includes('file') && <button type="button" className="font-semibold text-pink-600 underline-offset-2 hover:underline dark:text-pink-300" onClick={() => setSource('file')}>{text.emptyLibrary[3]}</button>}
          {text.emptyLibrary[4]}
        </p>
      ) : (
        <fieldset disabled={sourceDisabled} className="min-w-0">
          {/* The portaled list is outside the fieldset, so close it when the field locks. */}
          <LibrarySongPicker key={sourceDisabled ? 'locked' : 'editable'} label={label} showLabel={false}
            value={value?.origin === 'library' ? value.songId : ''} placeholder={text.findTrack} none={none} missing={missing}
            controlClassName={FIELD_CONTROL} exclude={exclude}
            onChange={(id, song) => {
              if (!sourceDisabled) onChange(id ? { songId: id, title: song?.title ?? '', origin: 'library', song } : null);
            }} />
        </fieldset>
      ))}

      {source === 'mic' && (
        <div className="grid gap-2">
          {mic === null ? (
            <p role="status" className="flex items-center gap-2 text-[13px] text-zinc-600 dark:text-zinc-400"><Loader2 size={13} className="animate-spin" />{text.searching}</p>
          ) : mic.devices.length > 1 && (
            <Select<string> label={text.microphone} value={device} disabled={disabled || busy} onChange={id => setDevice({ id, changed: false })}
              options={mic.devices.map(({ id, name }) => ({ value: id, label: name }))} />
          )}
          {deviceChanged && <Notice variant="plain" text={microphoneChanged[language](deviceName)} />}
          <p className="text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">{checklist ?? text.checklist}</p>
          {remote && <Notice variant="plain" role={null} text={text.remote} />}
          <div className="flex items-center gap-3">
            <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10" role="meter" aria-label={text.level}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, level * 1.4) * 100)}>
              <div className={`h-full transition-[width] duration-100 ${loud ? 'bg-rose-500' : 'bg-pink-500'}`} style={{ width: `${phase === 'recording' ? Math.min(100, level * 140) : 0}%` }} />
            </div>
            <span className="w-24 text-right font-mono text-[13px] tabular-nums text-zinc-700 dark:text-zinc-200">
              {phase === 'countdown' ? <span className="text-lg font-semibold">{count}</span> : recordingTime(phase === 'recording' || elsewhere ? seconds : value?.origin === 'mic' ? value.seconds ?? 0 : 0)}
            </span>
            {phase === 'countdown' ? (
              <SecondaryButton onClick={cancelCountdown}>{text.cancel}</SecondaryButton>
            ) : phase === 'recording' || elsewhere ? (
              <>
                <button type="button" {...PERSON_ONLY} onClick={event => { if (byPerson(event)) void stop(displayedRecordingId); }}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-700 max-md:min-h-11">
                  <Square size={12} aria-hidden />{text.stop}
                </button>
                {phase === 'recording' && <SecondaryButton {...PERSON_ONLY} onClick={event => { if (byPerson(event)) void stop(displayedRecordingId, true); }}>{text.cancel}</SecondaryButton>}
              </>
            ) : phase === 'saving' ? (
              <SecondaryButton disabled><Loader2 size={12} className="animate-spin" />{text.saving}</SecondaryButton>
            ) : (
              <SecondaryButton {...PERSON_ONLY} disabled={disabled || !mic || mic.devices.length === 0} onClick={record}>
                <Circle size={11} className="fill-rose-500 text-rose-500" aria-hidden />{value?.origin === 'mic' ? text.rerecord : text.record}
              </SecondaryButton>
            )}
          </div>
          <p role="status" className="text-[13px] leading-[18px] text-zinc-600 dark:text-zinc-400">
            {phase === 'countdown' ? text.getReady
              : phase === 'recording' ? (loud ? text.tooLoud : quiet ? text.tooQuiet : lengthText)
                : elsewhere ? text.busyElsewhere(elapsed) : ''}
          </p>
          {mic && mic.devices.length === 0 && problem?.code !== 'no_device' && (
            <div className="flex flex-wrap items-center gap-2">
              <FieldError>{text.noDevice}</FieldError>
              <SecondaryButton onClick={() => void readMic()}>{text.checkAgain}</SecondaryButton>
            </div>
          )}
        </div>
      )}

      {source === 'file' && (
        <div
          onDragOver={event => {
            if (sourceDisabled) return;
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={event => {
            if (sourceDisabled) return;
            event.preventDefault();
            setOver(false);
            const file = event.dataTransfer.files[0];
            if (file) void upload(file);
          }}
          className={`flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-3 py-3 ${draggingFile ? 'border-pink-500 bg-pink-500/5' : 'border-zinc-300 dark:border-white/15'}`}>
          {uploading ? (
            <p role="status" className="flex items-center gap-2 text-[13px] text-zinc-600 dark:text-zinc-400"><Loader2 size={13} className="animate-spin" />{text.uploading(uploading)}</p>
          ) : (
            <>
              <SecondaryButton disabled={disabled} onClick={() => picker.current?.click()}><Upload size={13} aria-hidden />{text.chooseFile}</SecondaryButton>
              <span className="text-[13px] text-zinc-600 dark:text-zinc-400">{draggingFile ? text.dropNow : text.dropHere} · {text.formats}</span>
              <p className="basis-full text-[13px] text-zinc-600 dark:text-zinc-400">{text.fileToLibrary}</p>
            </>
          )}
          <input ref={picker} type="file" className="hidden" accept={AUDIO_ACCEPT} aria-label={label}
            onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ''; }} />
        </div>
      )}

      {problemText && problem?.interrupted && <ErrorNote key={problem.detail} compact text={problemText} detail={problem.detail} />}
      {problemText && !problem?.interrupted && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div role="alert" className="min-w-0 text-[13px] leading-[18px] text-[var(--color-bad)]">
            <p className="font-medium">{problemText}</p>
            {problemDetail && <details key={problemDetail} className="mt-1 text-[var(--color-muted)]">
              <summary className="cursor-pointer">{serviceErrorStrings[language].failureReason_technical}</summary>
              <p className="select-text whitespace-pre-wrap break-words">{problemDetail}</p>
            </details>}
          </div>
          {(problem?.code === 'silent' || problem?.code === 'too_short' || problem?.code === 'in_use') && source === 'mic' && (
            <SecondaryButton {...PERSON_ONLY} onClick={record}>{text.recordAgain}</SecondaryButton>
          )}
          {problem?.code === 'no_device' && <SecondaryButton onClick={() => { setProblem(null); void readMic(); }}>{text.checkAgain}</SecondaryButton>}
          {problem?.code === 'upload' && <SecondaryButton onClick={() => picker.current?.click()}>{text.retry}</SecondaryButton>}
        </div>
      )}

      {value && (value.origin !== 'library' || source !== 'library') && phase === 'idle' && (
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-2 py-1.5 dark:border-white/10">
          <button type="button" onClick={listen} aria-label={playing ? text.stopListening : text.listen(title)}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/10">
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <FileAudio size={14} className="shrink-0 text-zinc-500" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-zinc-900 dark:text-white" title={title}>{title}</p>
            <p className="text-[13px] text-zinc-600 dark:text-zinc-400">{value.seconds ? `${recordingTime(value.seconds)} · ` : ''}{origin}</p>
          </div>
          {value.origin !== 'mic' && <SecondaryButton disabled={disabled} onClick={() => onChange(null)}>{text.replace}</SecondaryButton>}
          <div className="w-full">
            <PreviewVolume value={previewVolume} onChange={setPreviewVolume} />
          </div>
        </div>
      )}
    </div>
  );
}
