import { useCallback, useEffect, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { apiUrl } from '../services/apiBase';
import { responseJson, voiceName, type Voice } from '../services/rvcVoices';
import { chooseLastRvcVoice, readRvcBackend, RVC_BACKEND_STORAGE, type RvcBackend } from '../services/rvcQuick';
import { AudioCompare } from './kit/AudioCompare';
import { RvcNativeRuntime } from './RvcNativeRuntime';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Select } from './kit/Select';
import { ToolResult } from './kit/ToolResult';
import { ToolDevice } from './ToolDevice';

const URL = '/v1/rvc/apply';
const accompaniment = ['drums', 'bass', 'other', 'guitar', 'piano'];
export interface RvcSourceSong { id: string; title: string; stems: string[] }
type Engine = Exclude<RvcBackend, 'auto'>;
interface Setup {
  effective_backend: Engine | null;
  backends: Record<Engine, { ready: boolean; supported?: boolean; can_start?: boolean; reason?: string; missing_bytes?: number }>;
}
interface Preview {
  id: string; before_url: string; after_url: string; effective_backend: Engine; fallback_reason?: string | null;
  start_seconds: number; end_seconds: number;
}
interface Take { song_id: string; audio_url: string; requested_backend: RvcBackend; effective_backend: Engine; fallback_reason?: string | null }

export function RvcApplyVoice({ song, voice, control, onSaved }: {
  song: RvcSourceSong;
  voice?: Voice;
  control: string;
  onSaved?: () => void;
}) {
  const { language, t } = useI18n();
  const labels = rvcApplyStrings[language];
  const engineName = (id: string) => id === 'vocal-fast-rs' ? labels.engineFast : id === 'audio.cpp' ? labels.engineSpare
    : id === 'vocal-fast-metal' ? labels.engineMetal : id === 'burn-cuda' ? 'RVC Burn CUDA' : labels.auto;
  const [setup, setSetup] = useState<Setup>();
  const [setupRequest, setSetupRequest] = useState(0);
  const reloadSetup = useCallback(() => { setSetupRequest(request => request + 1); }, []);
  const [backend, setBackend] = useState<RvcBackend>(readRvcBackend);
  const [shift, setShift] = useState(0);
  const [blend, setBlend] = useState(0);
  const [busy, setBusy] = useState<'install' | 'convert' | 'preview'>();
  const [error, setError] = useState<Failure>();
  const [take, setTake] = useState<Take & { title: string }>();
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('8');
  const [previewState, setPreview] = useState<{ key: string; result: Preview }>();
  const previewKey = JSON.stringify([song.id, voice?.id, backend, shift, blend, start, end]);
  const preview = previewState?.key === previewKey ? previewState.result : undefined;
  const duration = Number(end) - Number(start);
  const validRange = start !== '' && end !== '' && Number(start) >= 0 && duration >= 0.5 && duration <= 15;
  const canPreview = !!voice && song.stems.includes('vocals') && validRange;
  const hasStems = song.stems.includes('vocals')
    && (song.stems.includes('instrumental') || accompaniment.every(stem => song.stems.includes(stem)));

  const fastSetup = setup?.backends['vocal-fast-rs'];
  const fallbackSetup = setup?.backends['audio.cpp'];
  const burnVoice = voice?.format === 'burn_safetensors';
  const candidate = burnVoice ? 'burn-cuda' : backend === 'auto'
    ? fastSetup?.can_start ? 'vocal-fast-rs' : setup?.effective_backend
    : backend;
  const backendStatus = candidate && setup?.backends[candidate];
  const ready = Boolean(backendStatus && (backendStatus.ready || backendStatus.can_start));

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`${URL}/setup`, { signal: controller.signal }).then(responseJson<Setup>)
      .then(status => { if (!controller.signal.aborted) setSetup(status); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failureOf('rvcSetup', failure)); });
    return () => controller.abort();
  }, [setupRequest]);

  async function install() {
    setBusy('install');
    setError(undefined);
    try {
      const status = await responseJson<Setup>(await fetch(`${URL}/setup`, { method: 'POST' }));
      setSetup(status);
    } catch (failure) {
      setError(failureOf('rvcInstall', failure));
    } finally {
      setBusy(undefined);
    }
  }

  function settings() {
    return { song_id: song.id, voice_id: voice?.id, semitone_shift: shift,
      retrieval_blend: voice?.index_name ? blend : 0, backend: burnVoice ? 'burn-cuda' : backend };
  }

  async function makePreview() {
    if (!canPreview || !ready || busy) return;
    setBusy('preview');
    setError(undefined);
    setPreview(undefined);
    try {
      const result = await responseJson<Preview>(await fetch('/v1/rvc/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...settings(), start_seconds: Number(start), end_seconds: Number(end) }),
      }));
      setPreview({ key: previewKey, result });
    } catch (failure) {
      setError(failureOf('rvcPreview', failure));
    } finally {
      setBusy(undefined);
    }
  }

  async function apply() {
    if (!voice || !hasStems || !ready || busy) return;
    setBusy('convert');
    setError(undefined);
    setTake(undefined);
    try {
      const result = await responseJson<Take>(await fetch(URL, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings()),
      }));
      setTake({ ...result, title: `${song.title} · RVC · ${voiceName(voice)}` });
      onSaved?.();
    } catch (failure) {
      setError(failureOf('rvcConvert', failure));
    } finally {
      setBusy(undefined);
    }
  }

  const mb = fallbackSetup?.missing_bytes
    ? new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(fallbackSetup.missing_bytes / 1_000_000)
    : '';
  return (
    <div className="mt-3 space-y-2 text-xs">
      <p className="text-zinc-600 dark:text-zinc-300">{labels.keepOriginal}</p>
      {!setup && !error && <p role="status">{labels.checking}</p>}
      {candidate && backendStatus && backendStatus.ready && <p>{labels.effective.replace('{backend}', engineName(candidate))}</p>}
      {candidate && backendStatus && !backendStatus.ready && backendStatus.can_start && (
        <p role="status">{labels.onStart.replace('{backend}', engineName(candidate))}</p>
      )}
      {(burnVoice || backend !== 'auto') && !ready && backendStatus && backendStatus.reason && <p role="status">{backendStatus.reason}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block space-y-1">
          <span>{labels.pitch}</span>
          <input className={control} type="number" min={-24} max={24} step={1} value={shift}
            disabled={!!busy} onChange={event => setShift(Math.min(24, Math.max(-24, Math.trunc(Number(event.target.value)))))}/>
        </label>
        <label className="block space-y-1">
          <span>{labels.blend}</span>
          <input className="block w-full" type="range" min={0} max={1} step={0.05} value={voice?.index_name ? blend : 0}
            disabled={!!busy || !voice?.index_name} onChange={event => setBlend(Number(event.target.value))}/>
          {voice && !voice.index_name && <span className="text-zinc-500">{labels.noIndex}</span>}
        </label>
      </div>
      {!burnVoice && backend !== 'audio.cpp' && !(backend === 'auto' && fastSetup?.supported === false) &&
        <RvcNativeRuntime key={backend === 'vocal-fast-metal' ? 'metal' : 'default'} metal={backend === 'vocal-fast-metal'} onInstalled={reloadSetup} disabled={!!busy} />}
      {!burnVoice && (backend === 'audio.cpp' || (backend === 'auto' && fastSetup?.supported === false)) && fallbackSetup && !fallbackSetup.ready && !ready && (
        <PrimaryButton disabled={!!busy} onClick={() => void install()}>
          {busy === 'install' ? labels.installing : `${labels.install}${mb ? ` · ${mb}` : ''}`}
        </PrimaryButton>
      )}
      {!setup && error && <button type="button" className="text-pink-600 underline dark:text-pink-300"
        onClick={() => { setError(undefined); reloadSetup(); }}>{labels.retry}</button>}
      {voice && song.stems.includes('vocals') && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span>{labels.previewStart}</span>
              <input className={control} type="number" min="0" step="0.1" value={start}
                disabled={!!busy} onChange={event => setStart(event.target.value)} />
            </label>
            <label className="space-y-1">
              <span>{labels.previewEnd}</span>
              <input className={control} type="number" min="0.5" step="0.1" value={end}
                disabled={!!busy} onChange={event => setEnd(event.target.value)} />
            </label>
          </div>
          <SecondaryButton disabled={!canPreview || !ready || !!busy} onClick={() => void makePreview()}>{labels.preview}</SecondaryButton>
          <p className="text-zinc-600 dark:text-zinc-300">{labels.previewClarity}</p>
          {busy === 'preview' && <p role="status">{labels.previewing}</p>}
          {preview && (
            <>
              <p>{preview.start_seconds.toLocaleString(language)}–{preview.end_seconds.toLocaleString(language)} s · {engineName(preview.effective_backend)}</p>
              {preview.fallback_reason && <p>{labels.fallbackReason} {preview.fallback_reason}</p>}
              <AudioCompare key={preview.id} original={apiUrl(preview.before_url)} processed={apiUrl(preview.after_url)}
                labels={[labels.previewBefore, labels.previewAfter]} />
            </>
          )}
        </div>
      )}
      <PrimaryButton disabled={!voice || !hasStems || !ready || !!busy} onClick={() => void apply()}>{labels.apply}</PrimaryButton>
      {busy === 'convert' && <p role="status">{labels.converting}</p>}
      {take && (
        <div className="space-y-1">
          <p role="status">{labels.saved.replace('{backend}', engineName(take.effective_backend))}</p>
          {take.requested_backend !== take.effective_backend && (
            <p>{labels.requested.replace('{backend}', engineName(take.requested_backend))}</p>
          )}
          {take.fallback_reason && <p>{labels.fallbackReason} {take.fallback_reason}</p>}
          <ToolResult songId={take.song_id} title={take.title} resultUrl={apiUrl(take.audio_url)}
            originalUrl={apiUrl(`/v1/library/media/${encodeURIComponent(song.id)}`)} fileExt="wav" />
        </div>
      )}
      {error && <FailureNote failure={error} onClose={() => setError(undefined)} />}
      <details>
        <summary className="cursor-pointer font-medium text-zinc-500 dark:text-zinc-400">{t('advanced')}</summary>
        <label className="mt-2 block space-y-1">
          <span>{labels.backend}</span>
          <Select<string> label={labels.backend} inputClassName={control} value={burnVoice ? 'burn-cuda' : backend} disabled={!!busy || burnVoice} onChange={value => {
            const next = value as RvcBackend;
            setBackend(next);
            localStorage.setItem(RVC_BACKEND_STORAGE, next);
            if (voice) chooseLastRvcVoice(voice.id, next);
          }} options={[
            ...(burnVoice ? [{ value: 'burn-cuda', label: 'RVC Burn CUDA' }] : []),
            { value: 'auto', label: labels.auto },
            { value: 'vocal-fast-rs', label: labels.engineFast },
            ...(setup?.backends['vocal-fast-metal']?.supported || backend === 'vocal-fast-metal' ? [{ value: 'vocal-fast-metal', label: labels.engineMetal }] : []),
            { value: 'audio.cpp', label: labels.engineSpare },
          ]} />
        </label>
        {!burnVoice && (backend === 'audio.cpp' || (backend === 'auto' && fastSetup?.supported === false)) &&
          <div className="mt-2"><ToolDevice tool="voice" disabled={!!busy} onChange={reloadSetup} /></div>}
      </details>
    </div>
  );
}
