import React, { useRef, useState } from 'react';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { useI18n } from '../context/I18nContext';
import { preferredTakeStrings } from '../i18n/preferredTake';
import { selectNativePlaylistPreferredTake } from '../services/nativeLibrary';
import { updateLibraryPlaylists } from '../services/studioQueries';
import type { Playlist, Song } from '../types';
import { TakeWords } from './TakeWords';
import { AudioCompare } from './kit/AudioCompare';
import Combobox from './kit/Combobox';
import { relativeMoment } from '../services/dates';

type BlindRound = {
  a: Pick<Song, 'id' | 'audioUrl'>;
  b: Pick<Song, 'id' | 'audioUrl'>;
  revealed?: { side: 'before' | 'after'; chosen: boolean };
};

const buttonClass = 'rounded border border-white/15 px-2 py-1 text-sm enabled:hover:bg-white/10 disabled:opacity-60';

export const PlaylistTakeComparison: React.FC<{
  playlist: Playlist;
  songs: Song[];
  playerIsPlaying: boolean;
  onError: (message: string) => void;
  onOpenLibraryTake: (song: Song) => void;
}> = ({ playlist, songs, playerIsPlaying, onOpenLibraryTake, onError }) => {
  const { language } = useI18n();
  const labels = preferredTakeStrings[language];
  const [open, setOpen] = useState(/^checkpoint-listen-v[12]-/.test(playlist.id));
  const [round, setRound] = useState<BlindRound | null>(null);
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const a = round && songs.find(song => song.id === round.a.id && song.audioUrl === round.a.audioUrl);
  const b = round && songs.find(song => song.id === round.b.id && song.audioUrl === round.b.audioUrl);
  if (round && (!a || !b || playerIsPlaying || !open)) {
    setRound(null);
    return null;
  }
  if (songs.length < 2) return null;

  const left = a ?? songs.find(song => song.id === leftId)
    ?? songs.find(song => song.id === playlist.preferredSongId)
    ?? songs[0];
  const right = b ?? songs.find(song => song.id === rightId && song.id !== left.id)
    ?? songs.find(song => song.id !== left.id)!;
  const label = (song: Song) => `${(playlist.songIds ?? []).indexOf(song.id) + 1}. ${song.title}`;
  const mark = async (song: Song) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      const preferredSongId = await selectNativePlaylistPreferredTake(playlist.id, song.id);
      updateLibraryPlaylists(lists => lists.map(entry => (
        entry.id === playlist.id && entry.songIds?.includes(preferredSongId)
          ? { ...entry, preferredSongId }
          : entry
      )));
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const sideSelect = (side: 'A' | 'B', song: Song, other: Song, choose: (id: string) => void) => (
    <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-sm">
      <span className="font-semibold" aria-hidden>{side}</span>
      <Combobox className="min-w-0 flex-1" label={side} value={song.id} onChange={choose}
        inputClassName={`${FIELD_CONTROL} font-semibold`}
        options={songs.filter(candidate => candidate.id !== other.id).map(candidate => ({ value: candidate.id, label: label(candidate),
          cover: candidate.coverUrl || null, hint: [candidate.duration, candidate.createdAt && relativeMoment(new Date(candidate.createdAt), language)].filter(Boolean).join(' · ') }))} />
    </div>
  );
  const toggle = () => {
    if (!open) {
      setLeftId(left.id);
      setRightId(right.id);
    }
    setOpen(!open);
  };
  const startBlind = () => {
    const [first, second] = Math.random() < 0.5 ? [left, right] : [right, left];
    setRound({
      a: { id: first.id, audioUrl: first.audioUrl },
      b: { id: second.id, audioUrl: second.audioUrl },
    });
  };
  const mode = round?.revealed ? 'revealed' : round ? 'blind' : 'normal';
  const blind = mode === 'blind';
  const choice = round?.revealed?.chosen ? (round.revealed.side === 'before' ? 'A' : 'B') : null;

  return (
    <section className="mb-3 rounded-lg border border-white/10 p-2">
      <button type="button" className="rounded px-2 py-1 text-sm font-medium hover:bg-white/10"
        aria-expanded={open} onClick={toggle}>{labels.compare}</button>
      {open && (playerIsPlaying ? <p className="px-2 py-1 text-sm text-zinc-400">{labels.pausePlayer}</p> : (
        <>
          {!blind && (
            <div className="flex flex-wrap items-center gap-3 px-2 py-2">
              {round ? (
                <>
                  <div role="status" className="min-w-0 break-words text-sm">
                    <p>A: {label(left)}</p>
                    <p>B: {label(right)}</p>
                    {choice && <p className="font-semibold">{labels.choice.replace('{side}', choice)}</p>}
                  </div>
                  <button type="button" className={buttonClass} onClick={() => setRound(null)}>{labels.changePair}</button>
                </>
              ) : (
                <>
                  {sideSelect('A', left, right, setLeftId)}
                  {sideSelect('B', right, left, setRightId)}
                </>
              )}
              <button type="button" className={buttonClass} disabled={saving} onClick={startBlind}>{labels.blind}</button>
            </div>
          )}
          <AudioCompare key={JSON.stringify([mode, left.id, left.audioUrl, right.id, right.audioUrl])}
            initialSide={round?.revealed?.side}
            note={blind ? <p className="mt-2 text-xs text-zinc-400">{labels.blindHint}</p> : undefined}
            original={left.audioUrl!} processed={right.audioUrl!} labels={['A', 'B']} action={side => {
              if (round && blind) {
                return (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" className={buttonClass}
                      onClick={() => setRound({ ...round, revealed: { side, chosen: true } })}>
                      {labels.pick.replace('{side}', side === 'before' ? 'A' : 'B')}
                    </button>
                    <button type="button" className={buttonClass}
                      onClick={() => setRound({ ...round, revealed: { side, chosen: false } })}>
                      {labels.reveal}
                    </button>
                  </div>
                );
              }
              const active = side === 'before' ? left : right;
              const preferred = playlist.preferredSongId === active.id;
              return (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={preferred || saving}
                    className={buttonClass}
                    onClick={() => void mark(active)}>
                    {preferred ? labels.preferred : labels.choose}
                  </button>
                  <button type="button" className="rounded border border-white/15 px-2 py-1 text-sm hover:bg-white/10"
                    onClick={() => onOpenLibraryTake(active)}>
                    {labels.openInLibrary}
                  </button>
                </div>
              );
            }} />
          {!blind && <TakeWords key={JSON.stringify([left.id, right.id, left.lyrics, left.audioUrl, right.audioUrl])} left={left} right={right}
            preferredSongId={playlist.preferredSongId} saving={saving} onChoose={song => void mark(song)} />}
        </>
      ))}
    </section>
  );
};
