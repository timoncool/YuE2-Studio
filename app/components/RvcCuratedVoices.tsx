import { useCallback, useEffect, useRef, useState } from 'react';
import { ErrorNote, type NoteAction } from './kit/ErrorNote';
import { failureStrings } from '../i18n/failures';
import { Check, CheckSquare, Download, Pause, Play, Square } from 'lucide-react';
import { CatalogBadge, CatalogCard, CatalogSearch, CatalogSegments } from './kit/Catalog';
import { openExternal } from '../services/externalLinks';
import { PrimaryButton, SECONDARY_BUTTON, SecondaryButton } from './kit/Buttons';
import { Select } from './kit/Select';
import { WorkProgress } from './WorkProgress';
import { useI18n } from '../context/I18nContext';
import { rvcVoiceStrings } from '../i18n/rvcVoices';
import { apiUrl } from '../services/apiBase';
import { poll } from '../services/poll';
import { responseJson, type Voice, voiceName } from '../services/rvcVoices';

const URL = '/v1/rvc/catalog';
const PAGE_SIZE = 40;

interface CatalogVoice {
  id: string;
  name: string;
  source_repo: string;
  source_url: string;
  license: string | null;
  weights?: { size: number };
  index?: { size: number } | null;
  download_bytes?: number;
  sample_audio_url?: string | null;
  installed_id: string | null;
  metadata?: {
    source_labels?: string[] | null;
    vocal_style?: string | null;
  } | null;
}

type Filters = { vocal_style?: string; sample?: boolean };
type CatalogFailure = { text: string; detail: string; offline?: boolean; action?: NoteAction };

async function catalogJson<T>(response: Response): Promise<T> {
  if (response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    return responseJson<T>(response);
  }
  const body = await response.json() as { error?: string; code?: string } | null;
  throw Object.assign(new Error(body?.error ?? `HTTP ${response.status}`), { code: body?.code });
}

interface InstallProgress {
  stage: 'preparing' | 'downloading_weights' | 'downloading_archive' | 'downloading_index' | 'verifying';
  downloaded_bytes: number;
  total_bytes: number;
}

export function RvcCuratedVoices({ onInstalled, onChoose, disabled, installedIds }: {
  installedIds: ReadonlySet<string>;
  onInstalled: (voice: Voice) => void;
  onChoose: (id: string) => void;
  disabled: boolean;
}) {
  const { language, t } = useI18n();
  const labels = rvcVoiceStrings[language];
  // voices ticked for one download, as the LoRA catalogue does
  const [picked, setPicked] = useState<string[]>([]);
  const [queued, setQueued] = useState(false);
  const [sample, setSample] = useState<{ id: string; status: 'playing' | 'paused' | 'failed' }>();
  const player = useRef<HTMLAudioElement | null>(null);
  const attachPlayer = useCallback((audio: HTMLAudioElement | null) => {
    if (player.current && !player.current.paused) player.current.pause();
    player.current = audio;
  }, []);
  const [catalog, setCatalog] = useState<CatalogVoice[] | null>(null);
  const [request, setRequest] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [installing, setInstalling] = useState<string>();
  const [error, setError] = useState<CatalogFailure>();
  const [progress, setProgress] = useState<InstallProgress | null>(null);
  const [installedName, setInstalledName] = useState<string>();
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Filters>({});
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const sizeFormat = new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 });

  function setStyle(value: string) {
    setFilters(current => ({ ...current, vocal_style: value }));
    setVisibleCount(PAGE_SIZE);
  }

  function reload() {
    setError(undefined);
    setRequest(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    void fetch(URL, { signal: controller.signal }).then(catalogJson<CatalogVoice[]>)
      .then(items => { if (!controller.signal.aborted) setCatalog(items); })
      .catch((failure: Error & { code?: string }) => {
        if (controller.signal.aborted) return;
        setError({
          text: failure.code === 'catalog_offline' ? labels.refreshFailed : failureStrings[language].voicesCatalog,
          detail: failure.message,
          action: { label: labels.retry, run: reload },
        });
      });
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    if (!installing) return;
    const controller = new AbortController();
    const stop = poll(async () => {
      try {
        const reply = await fetch(`${URL}/progress/${encodeURIComponent(installing)}`, { signal: controller.signal });
        const next = await responseJson<InstallProgress | null>(reply);
        if (next && !controller.signal.aborted) setProgress(next);
      } catch {
        // The install request reports the final result. A missed progress sample can be retried.
      }
    }, 350);
    return () => { controller.abort(); stop(); };
  }, [installing]);

  async function toggleSample(id: string) {
    const audio = sample?.id === id ? player.current : null;
    if (!audio) {
      setSample({ id, status: 'playing' });
      return;
    }
    if (sample?.status === 'playing') {
      audio.pause();
      setSample({ id, status: 'paused' });
      return;
    }
    setSample({ id, status: 'playing' });
    try {
      await audio.play();
    } catch (failure) {
      if (player.current === audio && !(failure instanceof DOMException && failure.name === 'AbortError')) {
        setSample({ id, status: 'failed' });
      }
    }
  }

  async function refresh() {
    setRefreshing(true);
    setRefreshed(false);
    setError(undefined);
    try {
      await catalogJson(await fetch(`${URL}/refresh`, { method: 'POST' }));
      setRequest(value => value + 1);
      setRefreshed(true);
    } catch (failure) {
      setError({
        text: labels.refreshFailed,
        detail: failure instanceof Error ? failure.message : String(failure),
        action: { label: labels.retry, run: () => void refresh() },
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function install(id: string) {
    setInstalling(id);
    setProgress(null);
    setInstalledName(undefined);
    setError(undefined);
    try {
      const voice = await catalogJson<Voice>(await fetch(`${URL}/install`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      }));
      setCatalog(current => current?.map(item => item.id === id ? { ...item, installed_id: voice.id } : item) ?? null);
      onInstalled(voice);
      setInstalledName(voiceName(voice));
      setPicked(current => current.filter(value => value !== id));
      return true;
    } catch (failure) {
      const code = failure instanceof Error && 'code' in failure ? failure.code : undefined;
      const detail = failure instanceof Error ? failure.message : String(failure);
      setError({
        text: code === 'download_cancelled' ? t('toolCancelled') : labels.installFailed,
        detail,
        offline: code === 'offline',
        action: { label: code === 'offline' || code === 'download_cancelled' ? t('download') : labels.retry, run: () => void install(id) },
      });
      return false;
    } finally {
      setInstalling(undefined);
    }
  }

  const terms = search.trim().toLocaleLowerCase(language).split(/\s+/).filter(Boolean);
  const matches = (catalog ?? []).filter(voice => {
    const searchable = [voice.name, ...(voice.metadata?.source_labels ?? [])].join(' ').toLocaleLowerCase(language);
    return terms.every(term => searchable.includes(term))
      && (!filters.vocal_style || voice.metadata?.vocal_style === filters.vocal_style)
      && (!filters.sample || !!voice.sample_audio_url);
  });
  const visible = matches.slice(0, visibleCount);
  const sampleVisible = visible.some(voice => voice.id === sample?.id && voice.sample_audio_url);
  useEffect(() => {
    if (!sampleVisible && sample) setSample(undefined);
  }, [sample, sampleVisible]);

  const isInstalled = (voice: CatalogVoice) => Boolean(voice.installed_id && installedIds.has(voice.installed_id));
  const voiceBytes = (voice: CatalogVoice) => voice.download_bytes ?? ((voice.weights?.size ?? 0) + (voice.index?.size ?? 0));
  const chosen = (catalog ?? []).filter(voice => picked.includes(voice.id) && !isInstalled(voice));
  const missingHere = visible.filter(voice => !isInstalled(voice));
  const allChosen = missingHere.length > 0 && missingHere.every(voice => picked.includes(voice.id));
  const togglePick = (id: string) => setPicked(current => (current.includes(id) ? current.filter(value => value !== id) : [...current, id]));
  const downloadPicked = async () => {
    setQueued(true);
    try {
      for (const voice of chosen) {
        if (!await install(voice.id)) break;
      }
    } finally {
      setQueued(false);
    }
  };
  const filterActive = terms.length > 0 || Object.values(filters).some(Boolean);
  const stageLabels = {
    preparing: labels.preparing,
    downloading_weights: labels.installing,
    downloading_archive: labels.installing,
    downloading_index: labels.installing,
    verifying: labels.verifying,
  };
  const activeStage = installing ? stageLabels[progress?.stage ?? 'preparing'] : undefined;
  const styles = [...new Set((catalog ?? []).flatMap(voice => voice.metadata?.vocal_style ? [voice.metadata.vocal_style] : []))]
    .sort((a, b) => a.localeCompare(b, language));
  const samples = (catalog ?? []).some(voice => voice.sample_audio_url);
  return (
    <div className="mt-4 border-t border-zinc-200 pt-3 text-xs dark:border-white/10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{labels.curated}</h3>
        <SecondaryButton disabled={refreshing || queued || Boolean(installing)} onClick={() => void refresh()}>
          {refreshing ? labels.refreshing : labels.refresh}
        </SecondaryButton>
      </div>
      {refreshed && <div role="status" className="mt-1">{labels.refreshed}</div>}
      {!catalog && !error && <div role="status" className="mt-2">{labels.loading}</div>}
      {catalog?.length === 0 && <div className="mt-2">{labels.empty}</div>}
      {error && <div className="mt-2"><ErrorNote compact text={error.text} detail={error.detail} action={error.action}
        reason={error.offline ? { code: 'rvcVoiceReason_offline' } : undefined}
        onClose={catalog ? () => setError(undefined) : undefined} /></div>}
      {!installing && installedName && <div role="status" className="mt-2">{labels.installDone.replace('{voice}', installedName)}</div>}
      {catalog && catalog.length > 0 && (
        <>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
            <CatalogSearch value={search} label={labels.search} onChange={value => { setSearch(value); setVisibleCount(PAGE_SIZE); }} />
            {styles.length > 1 && styles.length <= 3 && (
              <CatalogSegments value={filters.vocal_style ?? ''} onChange={setStyle}
                options={[{ value: '', label: labels.all }, ...styles.map(value => ({ value, label: labels.styles[value] ?? value }))]} />
            )}
            {styles.length > 3 && (
              <Select<string> label={labels.vocalStyle} value={filters.vocal_style ?? ''} onChange={setStyle} className="shrink-0"
                options={[{ value: '', label: `${labels.vocalStyle}: ${labels.all}` }, ...styles.map(value => ({ value, label: labels.styles[value] ?? value }))]} />
            )}
            {samples && (
              <label className={`${SECONDARY_BUTTON} shrink-0 cursor-pointer`}>
                <input type="checkbox" checked={!!filters.sample} className="accent-pink-600" onChange={event => {
                  const checked = event.currentTarget.checked;
                  setFilters(current => ({ ...current, sample: checked }));
                  setVisibleCount(PAGE_SIZE);
                }} />
                {labels.withSample}
              </label>
            )}
          </div>
          <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-zinc-500 dark:text-zinc-400">
            {matches.length === 0 ? labels.noMatch : labels.resultCount
              .replace('{visible}', visible.length.toLocaleString(language))
              .replace('{total}', matches.length.toLocaleString(language))}
            {filterActive && <SecondaryButton onClick={() => { setSearch(''); setFilters({}); setVisibleCount(PAGE_SIZE); }}>{labels.clear}</SecondaryButton>}
          </div>
          <ul className="mt-2 grid gap-3 md:grid-cols-2">
            {visible.map(voice => {
              const installedId = voice.installed_id && installedIds.has(voice.installed_id) ? voice.installed_id : null;
              const size = voiceBytes(voice) / 1_000_000;
              const sampleUrl = voice.sample_audio_url;
              const playing = sample?.id === voice.id && sample.status === 'playing';
              const sampleAction = playing ? t('pause') : labels.playSample;
              const percent = installing === voice.id && progress && progress.total_bytes > 0
                ? Math.min(100, Math.floor(100 * progress.downloaded_bytes / progress.total_bytes)) : null;
              return (
                <li key={voice.id} className="flex">
                  <CatalogCard
                    selected={picked.includes(voice.id)}
                    title={voice.name}
                    meta={<span>{voice.source_repo}</span>}
                    badges={voice.metadata?.vocal_style ? <CatalogBadge>{labels.styles[voice.metadata.vocal_style] ?? voice.metadata.vocal_style}</CatalogBadge> : undefined}
                    note={voice.license ? <span className="mt-1 line-clamp-1 text-[11px] text-zinc-500 dark:text-zinc-400" title={voice.license}>{labels.license}: {voice.license}</span> : undefined}
                    page={voice.source_url} pageLabel={voice.source_repo} onOpenPage={openExternal}
                    footer={sampleUrl && <>
                      <SecondaryButton aria-label={`${sampleAction}: ${voice.name}`} onClick={() => void toggleSample(voice.id)}>
                        {playing ? <Pause size={12} aria-hidden /> : <Play size={12} aria-hidden />}{sampleAction}
                      </SecondaryButton>
                      {sample?.id === voice.id && sample.status !== 'failed' && (
                        <audio ref={attachPlayer} src={apiUrl(sampleUrl)} hidden autoPlay
                          onEnded={() => setSample(undefined)} onError={() => setSample({ id: voice.id, status: 'failed' })} />
                      )}
                    </>}
                    action={installedId
                      ? <SecondaryButton disabled={disabled} aria-label={`${labels.selectInstalled} ${voice.name}`} onClick={() => onChoose(installedId)}>
                          <Check size={13} />{labels.selectInstalled}</SecondaryButton>
                      : installing === voice.id ? null
                      : <span className="flex items-center gap-2">
                          <SecondaryButton role="checkbox" aria-checked={picked.includes(voice.id)} aria-label={voice.name}
                            disabled={queued} onClick={() => togglePick(voice.id)}>{picked.includes(voice.id) ? <CheckSquare size={13} /> : <Square size={13} />}</SecondaryButton>
                          <SecondaryButton disabled={disabled || refreshing || queued || Boolean(installing)} aria-label={`${labels.install} ${voice.name}`}
                            onClick={() => void install(voice.id)}><Download size={13} aria-hidden />{t('download')} · {sizeFormat.format(size)}</SecondaryButton>
                        </span>}>
                    {sample?.id === voice.id && sample.status === 'failed' && <div className="mt-1"><ErrorNote compact text={labels.sampleError} /></div>}
                    {installing === voice.id && <WorkProgress label={activeStage ?? labels.installing} percent={percent} />}
                  </CatalogCard>
                </li>
              );
            })}
          </ul>
          {visible.length < matches.length && (
            <SecondaryButton className="mt-2" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>{labels.showMore}</SecondaryButton>
          )}
          {missingHere.length > 0 && (
            <div className="sticky bottom-0 -mx-1 mt-2 flex flex-wrap items-center gap-2 bg-white/90 px-1 py-3 backdrop-blur-sm dark:bg-suno/90">
              <SecondaryButton role="checkbox" aria-checked={allChosen} disabled={queued}
                onClick={() => setPicked(allChosen ? [] : missingHere.map(voice => voice.id))}>
                {allChosen ? <CheckSquare size={13} /> : <Square size={13} />}{t('adaptersSelectAll')} · {missingHere.length}
              </SecondaryButton>
              <PrimaryButton disabled={disabled || refreshing || queued || Boolean(installing) || chosen.length === 0} onClick={() => void downloadPicked()}>
                <Download size={16} />{t('adaptersDownloadSelected')}{chosen.length > 0 ? ` · ${chosen.length} · ${sizeFormat.format(chosen.reduce((sum, voice) => sum + voiceBytes(voice), 0) / 1_000_000)}` : ''}
              </PrimaryButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
