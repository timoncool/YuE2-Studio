import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Plus, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { soundWords, type SoundWords } from '../i18n/soundAnalysis';
import { soundComparisonWords } from '../i18n/soundComparison';
import type { NativeLibrarySong } from '../types';
import { fetchSoundReport, type Report } from './SoundAnalysis';
import { SoundComparisonPlot } from './SoundComparisonPlot';
import { WorkProgress } from './WorkProgress';
import { CancelWorkButton, PrimaryButton, SecondaryButton } from './kit/Buttons';
import { ErrorNote } from './kit/ErrorNote';
import { FIELD_CONTROL, FIELD_LABEL } from './kit/FieldLabel';
import { Select } from './kit/Select';
import { ActionReason, ActionRow, ToolCard } from './kit/ToolCard';

type Recording = {
  id: string;
  title: string;
  version: string;
  key: string;
  choice: string;
  activeLabel: string;
  options: Map<string, { label: string; file: string }>;
};
type Outcome = { report: Report } | { message: keyof SoundWords; detail: string };
type Progress = { key: string; index: number; total: number };

function recording(song: NativeLibrarySong, preferred: string, originalLabel: string): Recording {
  const metadata = song.metadata;
  const active = typeof metadata?.active_version === 'string' && metadata.active_version || 'original';
  const originalFile = typeof metadata?.original_audio_path === 'string' ? metadata.original_audio_path : '';
  const options: Recording['options'] = new Map();
  if (active === 'original' || originalFile) {
    options.set('original', { label: originalLabel, file: originalFile || song.audio_path || '' });
  }
  if (Array.isArray(metadata?.audio_versions)) {
    for (const take of metadata.audio_versions) {
      if (take && typeof take.id === 'string' && take.id && typeof take.file === 'string' && !options.has(take.id)) {
        options.set(take.id, { label: typeof take.label === 'string' && take.label || take.id, file: take.file });
      }
    }
  }
  if (!options.has(active)) options.set(active, { label: active, file: song.audio_path || '' });
  const choice = options.has(preferred) ? preferred : '';
  const version = choice || active;
  return { id: song.id, title: song.title, version, choice, activeLabel: options.get(active)?.label ?? active, options,
    key: JSON.stringify([song.id, version, options.get(version)?.file]) };
}

function errorMessage(code: unknown): keyof SoundWords {
  switch (code) {
    case 'sound_busy': return 'busy';
    case 'sound_format': return 'format';
    case 'sound_changed': return 'changed';
    case 'sound_tools':
    case 'sound_ffmpeg': return 'tools';
    case 'song_trashed':
    case 'sound_audio': return 'missing';
    default: return 'failed';
  }
}

export function SoundComparison({ songs, songId }: { songs: NativeLibrarySong[]; songId: string }) {
  const { language, t } = useI18n();
  const w = soundComparisonWords[language];
  const searchId = useId();
  // An empty choice follows the library's active version. Explicit choices are pinned.
  const [selection, setSelection] = useState(new Map<string, string>());
  const [query, setQuery] = useState('');
  const [outcomes, setOutcomes] = useState(new Map<string, Outcome>());
  const [progress, setProgress] = useState<Progress | null>(null);
  const current = useRef<AbortController | null>(null);
  const library = useMemo(() => new Map(songs.filter(song => song.audio_path).map(song => [song.id, song])), [songs]);
  const selected = Array.from(selection, ([id, choice]) => {
    const song = library.get(id);
    return song ? [recording(song, choice, w.original)] : [];
  }).flat();
  const selectionKey = JSON.stringify(selected.map(track => track.key));

  // A new selection or audio version makes the remaining queue obsolete. Keep reports for recordings still selected.
  useLayoutEffect(() => {
    const keys = new Set<string>(JSON.parse(selectionKey));
    setProgress(null);
    setOutcomes(previous => {
      const kept = new Map([...previous].filter(([key]) => keys.has(key)));
      return kept.size === previous.size ? previous : kept;
    });
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [selectionKey]);

  const update = (id: string, include: boolean, version?: string) => {
    setSelection(previous => {
      const next = new Map(previous);
      if (include) next.set(id, version ?? previous.get(id) ?? '');
      else next.delete(id);
      return next;
    });
  };

  const run = async (tracks: Recording[]) => {
    if (current.current || selected.length < 2 || !tracks.length) return;
    const request = new AbortController();
    current.current = request;
    try {
      for (const [index, track] of tracks.entries()) {
        if (request.signal.aborted) break;
        setProgress({ key: track.key, index: index + 1, total: tracks.length });
        let outcome: Outcome;
        try {
          outcome = { report: await fetchSoundReport(track.id, track.version, request.signal) };
        } catch (error: unknown) {
          outcome = { message: errorMessage(error instanceof Error && 'code' in error ? error.code : undefined),
            detail: error instanceof Error ? error.message : String(error) };
        }
        if (!request.signal.aborted) setOutcomes(previous => new Map(previous).set(track.key, outcome));
      }
    } finally {
      if (current.current === request) {
        current.current = null;
        setProgress(null);
      }
    }
  };

  const cancel = () => {
    current.current?.abort();
    current.current = null;
    setProgress(null);
  };

  const folded = (value: string) => value.normalize('NFKC').toLocaleLowerCase(language);
  const search = folded(query.trim());
  const matches = Array.from(library.values()).filter(song => folded(song.title).includes(search));
  const waiting = selected.filter(track => !outcomes.has(track.key));
  const ready = selected.flatMap(({ id, title, key }) => {
    const outcome = outcomes.get(key);
    return outcome && 'report' in outcome ? [{ id, title, report: outcome.report }] : [];
  });
  const currentTrack = selected.find(track => track.key === progress?.key);
  const currentSong = library.get(songId);

  return <ToolCard icon={<AudioLines size={17} />} title={w.title} description={w.intro}
    action={progress && currentTrack ? <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1"><WorkProgress percent={null}
        label={`${w.measuring} ${currentTrack.title} · ${progress.index.toLocaleString(language)}/${progress.total.toLocaleString(language)}`} /></div>
      <CancelWorkButton label={t('cancel')} showLabel onClick={cancel} />
    </div> : <ActionRow>
      {selected.length < 2 && <ActionReason>{w.minimum}</ActionReason>}
      <PrimaryButton disabled={selected.length < 2 || !waiting.length} onClick={() => void run(waiting)}>
        <AudioLines size={14} aria-hidden />{w.compare}
      </PrimaryButton>
    </ActionRow>}
    result={selected.length >= 2 && ready.length > 0 && <SoundComparisonPlot rows={ready} />}>
    <div>
      <div className="mb-2 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <label className={FIELD_LABEL} htmlFor={searchId}>{w.search}</label>
          <input className={FIELD_CONTROL} id={searchId} type="search" value={query}
            onChange={event => setQuery(event.target.value)} />
        </div>
        {currentSong && <SecondaryButton disabled={selection.has(songId)} onClick={() => update(songId, true)}>
          <Plus size={14} aria-hidden />{w.addCurrent}
        </SecondaryButton>}
      </div>
      {matches.length ? <div role="group" aria-label={w.library}
        className="max-h-48 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-1 dark:border-white/10 dark:bg-black/20">
        {matches.map(song => <label key={song.id}
          className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm text-zinc-800 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5">
          <input type="checkbox" checked={selection.has(song.id)} className="size-4 shrink-0 accent-pink-600"
            onChange={event => update(song.id, event.target.checked)} />
          <span className="min-w-0 wrap-break-word">{song.title}</span>
        </label>)}
      </div> : <p className="text-sm text-zinc-600 dark:text-zinc-400">{search ? w.noMatches : t('noSongsYet')}</p>}
    </div>
    {selected.length > 0 && <div>
      <h3 className={FIELD_LABEL}>{w.selected}</h3>
      <ul className="grid gap-2">
        {selected.map(track => {
          const outcome = outcomes.get(track.key);
          const error = outcome && 'message' in outcome ? outcome : null;
          return <li key={track.id} className="min-w-0 rounded-lg border border-zinc-200 px-3 py-2 dark:border-white/10">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span className="min-w-0 flex-1 basis-28 wrap-break-word text-sm font-medium text-zinc-900 dark:text-zinc-100">{track.title}</span>
              {outcome && 'report' in outcome && <span className="text-xs text-emerald-700 dark:text-emerald-300">{w.measured}</span>}
              {track.options.size > 1 && <Select label={`${w.version}: ${track.title}`} className="w-48 max-w-full"
                value={track.choice} onChange={version => update(track.id, true, version)}
                options={[
                  { value: '', label: `${w.activeVersion} · ${track.activeLabel}` },
                  ...Array.from(track.options, ([value, { label }]) => ({ value, label })),
                ]} />}
              <SecondaryButton aria-label={`${w.remove}: ${track.title}`} title={`${w.remove}: ${track.title}`} onClick={() => update(track.id, false)}>
                <X size={14} aria-hidden />
              </SecondaryButton>
            </div>
            {error && <div className="mt-2"><ErrorNote compact text={soundWords[language][error.message]} detail={error.detail}
              action={{ label: w.retry, disabled: Boolean(progress) || selected.length < 2, run: () => void run([track]) }} /></div>}
          </li>;
        })}
      </ul>
    </div>}
  </ToolCard>;
}
