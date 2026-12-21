import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiUrl } from '../services/apiBase';
import { recordingRange, referenceRange } from '../i18n/referenceRange';
import { setupStatusChanged } from '../services/studioQueries';
import type { SetupStatus } from './CreatePanel';
import { RefTrim } from './kit/RefTrim';
import { useI18n } from '../context/I18nContext';
import { studioAdditions } from '../i18n/studioAdditions';
import { SecondaryButton } from './kit/Buttons';
import { Select } from './kit/Select';
import Combobox from './kit/Combobox';
import type { Song, YueArtistReference } from '../types';
import { useFinishedSongs } from './LibrarySongPicker';

type Profile = YueArtistReference & { id: string; name: string };
const STORAGE = 'studio.experimentalYueArtists.v1';
const valid = (p: unknown): p is Profile => {
  if (!p || typeof p !== 'object') return false;
  const v = p as Partial<Profile>;
  return typeof v.id === 'string' && typeof v.name === 'string' && typeof v.song_id === 'string'
    && Number.isInteger(v.start_seconds) && v.start_seconds! >= 0 && v.start_seconds! <= 360
    && Number.isInteger(v.length_seconds) && v.length_seconds! >= 5 && v.length_seconds! <= 30;
};
function readProfiles(): Profile[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE) || '[]');
    return Array.isArray(value) ? value.filter(valid) : [];
  } catch { return []; }
}

type ReferenceSetup = Pick<SetupStatus, 'audio_tokenizer' | 'active'>;

function isRecording(song: Song) {
  return song.ditModel === 'imported-audio' && song.fromPerson === true && !!song.audioUrl && !song.isGenerating;
}

export function canContinueSong(song: Song, setup?: ReferenceSetup) {
  return !!song.audioUrl && !song.isGenerating && (
    (song.ditModel === 'yue2-cpp' && song.nativeReplayAvailable === true)
    || (setup?.audio_tokenizer?.ready === true && isRecording(song))
  );
}

function PrepareRecordings({ setup, updatedAt, setupError, visible }: {
  setup?: ReferenceSetup; updatedAt?: number; setupError: boolean; visible: boolean;
}) {
  const active = setup?.active;
  const { language, t } = useI18n();
  const text = recordingRange[language];
  const [jobId, setJobId] = useState<string>();
  const [waiting, setWaiting] = useState<{ previous?: string; updatedAt?: number }>();
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const [cancelledId, setCancelledId] = useState<string>();
  const [problem, setProblem] = useState('');
  const own = active && active.id === jobId &&
    active.component_ids?.some(id => id === 'tokenizer-q8' || id === 'tokenizer-f32') ? active : null;
  const downloading = active?.status === 'downloading';
  const latestStatus = useRef({ previous: active?.id, updatedAt });
  useLayoutEffect(() => {
    latestStatus.current = { previous: active?.id, updatedAt };
  }, [active?.id, updatedAt]);
  useEffect(() => {
    if (!waiting || setupError) return;
    if (active?.id !== waiting.previous || updatedAt !== waiting.updatedAt) setWaiting(undefined);
  }, [active, waiting, updatedAt, setupError]);

  const submit = async (cancel: boolean) => {
    if (setupError || inFlight.current || (cancel ? !own || !downloading || cancelledId === own.id : downloading || waiting)) return;
    inFlight.current = true;
    setPending(true);
    setProblem('');
    try {
      const url = cancel ? '/setup/cancel?job_id=' + encodeURIComponent(own!.id) : '/setup/download';
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cancel ? {} : { audio_tokenizer: true }),
      });
      if (cancel && response.status === 409) {
        setJobId(undefined);
        return;
      }
      if (!response.ok || (!cancel && response.status !== 202))
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      if (cancel) setCancelledId(own!.id);
      else {
        const result: ReferenceSetup['active'] = await response.json();
        if (!result?.id) throw new Error(text.failed);
        setJobId(result.id);
        const snapshot = latestStatus.current;
        setWaiting(snapshot.previous === result.id ? undefined : snapshot);
        setCancelledId(undefined);
      }
    } catch (error) {
      setProblem(String(error));
    } finally {
      inFlight.current = false;
      setupStatusChanged();
      setPending(false);
    }
  };
  if (!visible || !setup?.audio_tokenizer || setup.audio_tokenizer.ready) return null;
  if (setupError) return <p role="status">{text.waiting}</p>;
  const bytes = setup.audio_tokenizer.missing_bytes;
  const size = new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 2 })
    .format(Math.ceil(bytes / 10000) / 100);
  const error = problem || (own?.status === 'failed' && (own.error || text.failed));
  return <div className="min-w-0 space-y-1 break-words" aria-live="polite">
    <p>{downloading && !own ? text.busy : text.waiting}</p>
    {own && downloading ? <div className="flex flex-wrap items-center gap-2">
      <progress className="min-w-0 max-w-full" aria-label={text.prepare} max={100}
        value={own.total_bytes > 0 ? 100 * own.downloaded_bytes / own.total_bytes : undefined} />
      <SecondaryButton disabled={pending || cancelledId === own.id} onClick={() => submit(true)}>{t('cancel')}</SecondaryButton>
    </div> : bytes > 0 && <SecondaryButton className="max-w-full whitespace-normal"
      disabled={pending || downloading || !!waiting} onClick={() => submit(false)}>
      {text.prepare} · {size}
    </SecondaryButton>}
    {error && <p role="alert" className="text-red-400">{error}</p>}
  </div>;
}

export function ArtistReferencePanel({ value, onChange, controlClassName, setup, setupUpdatedAt, setupError = false, problem }: {
  problem?: string;
  setup?: ReferenceSetup;
  setupUpdatedAt?: number;
  setupError?: boolean;
  value: YueArtistReference | null; onChange: (value: YueArtistReference | null) => void; controlClassName: string;
}) {
  const { songs, loaded, error } = useFinishedSongs();
  const { language, t } = useI18n();
  const text = studioAdditions[language];
  const rangeText = referenceRange[language];
  const [editing, setEditing] = useState(false);
  const [chosenId, setChosenId] = useState<string>();
  const choose = (profile?: Profile) => {
    setEditing(false);
    setChosenId(profile?.id);
    onChange(profile ? {
      song_id: profile.song_id, start_seconds: profile.start_seconds, length_seconds: profile.length_seconds,
    } : null);
  };
  const sources = songs.filter(song => !error && canContinueSong(song, setupError ? undefined : setup));
  const recordings = !error && !!setup?.audio_tokenizer && songs.some(isRecording);
  const recordingText = recordingRange[language];
  const sourceLabel = recordings && !setupError && setup?.audio_tokenizer?.ready ? recordingText.source : text.referenceSource;
  const [profiles, setProfiles] = useState(readProfiles);
  const [name, setName] = useState('');
  const [songId, setSongId] = useState('');
  const [start, setStart] = useState('0');
  const [length, setLength] = useState('10');
  const [issue, setIssue] = useState('');
  const matches = profiles.filter(p => p.song_id === value?.song_id && p.start_seconds === value.start_seconds && p.length_seconds === value.length_seconds);
  const selected = matches.find(p => p.id === chosenId) ?? matches[0];
  const source = sources.find(song => song.id === songId);
  useEffect(() => {
    if (!source) setEditing(false);
  }, [source]);
  const sectionValid = start.trim() !== '' && length.trim() !== '' && Number.isInteger(Number(start)) && Number.isInteger(Number(length))
    && Number(start) >= 0 && Number(start) <= 360 && Number(length) >= 5 && Number(length) <= 30
    && (!source?.durationSeconds || Number(start) + Number(length) <= source.durationSeconds);
  const save = (next: Profile[]) => {
    try { localStorage.setItem(STORAGE, JSON.stringify(next)); setProfiles(next); setIssue(''); return true; }
    catch { setIssue(text.saveError); return false; }
  };
  const add = () => {
    if (!name.trim() || !source || !sectionValid) return;
    if (profiles.some(item => item.name.toLowerCase() === name.trim().toLowerCase())) { setIssue(text.duplicate); return; }
    const profile = { id: globalThis.crypto?.randomUUID?.() ?? String(Date.now()), name: name.trim(), song_id: source.id, start_seconds: Number(start), length_seconds: Number(length) };
    if (save([...profiles, profile])) { choose(profile); setName(''); }
  };
  return <details className="mb-2 rounded-lg border border-zinc-200 px-2 py-1.5 text-xs dark:border-white/10" open={value ? true : undefined}
    onToggle={event => { if (!event.currentTarget.open) setEditing(false); }}>
    <summary className="cursor-pointer font-semibold">{recordings ? recordingText.title : text.artist}{selected ? ' · ' + selected.name : ''}</summary>
    <div className="mt-2 max-h-[32vh] space-y-2 overflow-y-auto custom-scrollbar">
      <p className="text-zinc-500">{text.artistHint}</p>
      {problem && <p role="status" className="break-words text-red-400">{problem}</p>}
      <PrepareRecordings setup={setup} updatedAt={setupUpdatedAt} setupError={setupError} visible={recordings} />
      {profiles.length > 0 && <Select<string> label={text.saved} inputClassName={controlClassName} value={selected?.id ?? ''}
        onChange={id => choose(profiles.find(profile => profile.id === id))}
        options={[{ value: '', label: text.none }, ...profiles.map(profile => ({
          value: profile.id, label: profile.name, disabled: !sources.some(song => song.id === profile.song_id),
        }))]} />}
      {value && <SecondaryButton onClick={() => onChange(null)}>{t('remove')}</SecondaryButton>}
      {selected && <SecondaryButton className="ml-2" onClick={() => {
        if (save(profiles.filter(p => p.id !== selected.id))) onChange(null);
      }}>{t('delete')} · {selected.name}</SecondaryButton>}
      {loaded && !error && profiles.filter(p => p.id !== selected?.id && !songs.some(song => song.id === p.song_id && (isRecording(song) || canContinueSong(song, setup))))
        .map(p => <div key={p.id} className="flex items-center gap-2">
          <span>{t('songNotFound')}</span>
          <SecondaryButton onClick={() => save(profiles.filter(item => item.id !== p.id))}>
            {t('delete')} · {p.name}
          </SecondaryButton>
        </div>)}
      {sources.length > 0 ? <>
        <label className="block">{text.referenceName}
          <input className={controlClassName} maxLength={100} value={name} onChange={e => setName(e.target.value)} />
        </label>
        <Combobox label={sourceLabel} placeholder={sourceLabel} inputClassName={controlClassName} value={songId}
          options={sources.map(song => ({ value: song.id, label: song.title, cover: isRecording(song) ? null : song.coverUrl || null }))}
          onChange={id => { if (id !== songId) setEditing(false); setSongId(id); }} />
        <div className="grid grid-cols-2 gap-2" onChange={() => setEditing(false)}>
          <label>{text.start}<input type="number" className={controlClassName} min={0} max={360} step={1} value={start} onChange={e => setStart(e.target.value)} /></label>
          <label>{text.length}<input type="number" className={controlClassName} min={5} max={30} step={1} value={length} onChange={e => setLength(e.target.value)} /></label>
        </div>
        {source && <div className="min-w-0 space-y-1.5">
          <SecondaryButton aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {editing ? t('close') : rangeText.choose}
          </SecondaryButton>
          <p className="text-zinc-600 dark:text-zinc-400">{rangeText.hint}</p>
          {editing && <RefTrim url={apiUrl('/v1/library/media/' + encodeURIComponent(source.id))}
            wholeSeconds maxStart={360} maxEnd={source.durationSeconds || undefined} min={5} limit={30} busy={false}
            initial={sectionValid ? [Number(start), Number(start) + Number(length)] : null}
            onApply={(from, to) => {
              setStart(String(from));
              setLength(String(to - from));
              setEditing(false);
            }} />}
        </div>}
        <SecondaryButton disabled={!name.trim() || !source || !sectionValid} onClick={add}>{t('save')}</SecondaryButton>
      </> : !recordings && !problem && <p className="text-zinc-500">{error ? recordingText.libraryUnavailable : sourceLabel}</p>}
      {issue && <p role="alert" className="text-red-400">{issue}</p>}
    </div>
  </details>;
}
