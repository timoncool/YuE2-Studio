import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { selectNativePlaylistPreferredTake, setNativeSongNote } from '../services/nativeLibrary';
import { orderSongs } from '../services/songOrder';
import { updateLibraryPlaylists, updateLibrarySongs } from '../services/studioQueries';
import type { Playlist, Song } from '../types';
import { AudioCompare } from './kit/AudioCompare';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import Combobox, { type ComboOption } from './kit/Combobox';
import { Dialog } from './kit/Dialog';
import { ErrorNote, FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { SongHeart } from './SongHeart';

export interface CompareRequest {
  a: Song;
  b?: Song;
  playlistId?: string;
}

interface CompareDialogProps {
  request: CompareRequest;
  songs: Song[];
  playlists: Playlist[];
  onLike: (id: string) => Promise<void>;
  onUnlike: (id: string) => void;
  onRate: (id: string, rating: number | null) => void;
  onTrash: (song: Song) => Promise<void>;
  onOpenLibrary: (song: Song) => void;
  onClose: () => void;
}

type Side = 'A' | 'B';
type Save = { kind: 'keep' | 'trash'; run: () => Promise<void> };
type NoteDraft = { text: string; expanded: boolean; saving?: boolean; failure?: Failure };

export function CompareDialog({ request, songs, playlists, onLike, onUnlike, onRate, onTrash, onOpenLibrary, onClose }: CompareDialogProps) {
  const { t, language } = useI18n();
  const newest = useMemo(() => orderSongs(songs.filter(song => song.audioUrl), 'newest', language), [songs, language]);
  const playable = useMemo(() => new Map(newest.map(song => [song.id, song])), [newest]);
  const [a, setA] = useState(request.a);
  const [b, setB] = useState(() => request.b ?? (request.a.madeByJob
    ? newest.find(song => song.id !== request.a.id && song.madeByJob === request.a.madeByJob)
    : undefined));
  const [heardSide, setHeardSide] = useState<Side>('A');
  const [listEnded, setListEnded] = useState(false);
  const [failedAudio, setFailedAudio] = useState<Partial<Record<Side, string>>>({});
  const [saveError, setSaveError] = useState<{ action: Save; detail: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [noteDrafts, setNoteDrafts] = useState(new Map<string, NoteDraft>());
  const pendingNotes = useRef(new Set<string>());
  const fields = useRef<Partial<Record<Side, HTMLDivElement | null>>>({});

  const focus = (side: Side) => fields.current[side]?.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();
  const needsBAtOpen = useRef(!b);
  useEffect(() => {
    if (needsBAtOpen.current) focus('B');
  }, []);

  const liveA = playable.get(a.id);
  const liveB = b && playable.get(b.id);
  const brokenA = !liveA || failedAudio.A === a.id;
  const brokenB = b && (!liveB || failedAudio.B === b.id);
  const source = playlists.find(list => list.id === request.playlistId);
  const aJob = (liveA ?? a).madeByJob;
  const suggestionsList = source ?? playlists.find(list => list.kind !== 'album' && list.songIds?.includes(a.id));
  const shared = (list: Playlist) => b && list.songIds?.includes(a.id) && list.songIds.includes(b.id);
  const common = source && shared(source) ? source : playlists.find(list => list.kind !== 'album' && shared(list));
  const alternatives = newest.filter(song => song.id !== a.id);
  const suggestions = new Map<string, Song>();
  const addSuggestion = (song: Song) => { suggestions.set(song.id, song); };
  alternatives.filter(song => aJob && song.madeByJob === aJob).forEach(addSuggestion);
  suggestionsList?.songIds?.forEach(id => {
    const song = playable.get(id);
    if (song && id !== a.id) addSuggestion(song);
  });
  alternatives.slice(0, 20).forEach(addSuggestion);
  alternatives.forEach(addSuggestion);
  if (b) addSuggestion(liveB ?? b);
  addSuggestion(liveA ?? a);
  const takes = [...suggestions.values()].filter(song => song.id !== a.id);
  const nextTake = b ? takes[takes.findIndex(song => song.id === b.id) + 1] : undefined;

  const option = (song: Song, other?: Song): ComboOption => ({
    value: song.id,
    label: song.title,
    cover: song.coverUrl || null,
    disabled: song.id === other?.id || !playable.has(song.id),
  });
  const aOptions = newest.map(song => option(song, b));
  if (!liveA) aOptions.unshift(option(a, b));
  const bOptions = takes.map(song => option(song, a));

  const choose = (side: Side, id: string) => {
    const song = playable.get(id);
    if (!song) return;
    if (side === 'A') setA(song);
    else setB(song);
    setListEnded(false);
    setFailedAudio(previous => ({ ...previous, [side]: undefined }));
    setSaveError(null);
  };

  const save = async (action: Save) => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await action.run();
      if (action.kind === 'trash') onClose();
    } catch (error) {
      setSaveError({ action, detail: error instanceof Error ? error.message : String(error) });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const changeDraft = (id: string, draft: NoteDraft | null) => {
    setNoteDrafts(previous => {
      const next = new Map(previous);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  };

  const saveNote = async (id: string, text: string) => {
    if (pendingNotes.current.has(id)) return;
    pendingNotes.current.add(id);
    changeDraft(id, { text, expanded: true, saving: true });
    try {
      const saved = await setNativeSongNote(id, text);
      updateLibrarySongs(current => current.map(song => song.id === id ? { ...song, note: saved.note } : song));
      changeDraft(id, null);
    } catch (error) {
      changeDraft(id, { text, expanded: true, failure: failureOf('songNote', error) });
    } finally {
      pendingNotes.current.delete(id);
    }
  };

  const keep = async (song: Song) => {
    if (!common) {
      await onLike(song.id);
      return;
    }
    if (common.preferredSongId === song.id) return;
    const preferredSongId = await selectNativePlaylistPreferredTake(common.id, song.id);
    updateLibraryPlaylists(lists => lists.map(list => list.id === common.id && list.songIds?.includes(preferredSongId)
      ? { ...list, preferredSongId }
      : list));
  };

  const sideField = (side: Side, song: Song | undefined, options: ComboOption[]) => (
    <div ref={element => { fields.current[side] = element; }} className="flex min-w-0 items-center gap-2 text-sm">
      <span aria-hidden className="font-semibold">{side}</span>
      <Combobox className="min-w-0 flex-1" label={side} value={song?.id ?? ''} options={options}
        inputClassName={FIELD_CONTROL} disabled={saving} onChange={id => choose(side, id)}
        noResults={side === 'B' ? t('compareNeedsSecond') : undefined} />
      {song && playable.has(song.id) && (
        <SongHeart
          key={song.id}
          liked={Boolean(playable.get(song.id)?.liked)}
          rating={playable.get(song.id)?.rating}
          onLike={() => void save({ kind: 'keep', run: () => onLike(song.id) })}
          onUnlike={() => onUnlike(song.id)}
          onRate={rating => onRate(song.id, rating)}
          portal={false}
          className="shrink-0 text-zinc-500 hover:text-pink-600 dark:text-zinc-400"
        />
      )}
    </div>
  );

  const songError = (side: Side, song: Song) => (
    <ErrorNote compact text={t('compareSongError').replace('{name}', () => song.title)}
      action={{ label: t('compareChooseAnother'), run: () => focus(side) }} />
  );
  const hasAudioPair = liveA?.audioUrl && liveB?.audioUrl;
  const canCompare = hasAudioPair && !brokenA && !brokenB;

  const keys = useRef({ heardSide, liveA, liveB, canCompare, nextTake, onRate });
  useEffect(() => { keys.current = { heardSide, liveA, liveB, canCompare, nextTake, onRate }; });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !/^[0-5]$/.test(event.key) || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (document.querySelector('[role="menu"], [role="listbox"]')) return;
      const now = keys.current;
      const song = now.heardSide === 'A' ? now.liveA : now.liveB;
      if (!now.canCompare || !song) return;
      const level = Number(event.key);
      event.preventDefault();
      if (level === 0) {
        if (song.rating !== undefined) now.onRate(song.id, null);
        return;
      }
      now.onRate(song.id, level);
      if (now.heardSide === 'B') {
        if (now.nextTake) setB(now.nextTake);
        else setListEnded(true);
        setFailedAudio(previous => ({ ...previous, B: undefined }));
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <Dialog title={t('compareTitle')} closeLabel={t('close')} onClose={onClose}>
      <div className="min-h-0 space-y-3 overflow-y-auto px-5 py-4">
        {sideField('A', a, aOptions)}
        {sideField('B', b, bOptions)}
        {!b && <div role="status" className="text-sm text-zinc-500">{t('compareChooseSecond')}</div>}
        {brokenA && songError('A', liveA ?? a)}
        {brokenB && songError('B', liveB ?? b)}
        {saveError && <ErrorNote compact text={t('compareSaveError')} detail={saveError.detail}
          action={{ label: t('compareRetry'), run: () => void save(saveError.action), disabled: !canCompare || saving }} />}
        {hasAudioPair ? (
          <AudioCompare
            original={liveA.audioUrl} processed={liveB.audioUrl} labels={['A', 'B']} initialSide="before"
            onSideChange={side => setHeardSide(side === 'before' ? 'A' : 'B')}
            note={canCompare ? <>
              <p className="mt-2 text-[11px] text-zinc-500">{t('compareRatingHint')}</p>
              {listEnded && <p role="status" className="mt-1 text-[11px] text-zinc-500">{t('compareRatingEnd')}</p>}
            </> : false}
            onSideError={side => setFailedAudio(previous => side === 'before'
              ? { ...previous, A: liveA.id }
              : { ...previous, B: liveB.id })}
            action={side => {
              if (!canCompare) return <div className="mt-3 flex justify-end"><SecondaryButton onClick={onClose}>{t('close')}</SecondaryButton></div>;
              const [active, other, activeSide, otherSide] = side === 'before'
                ? [liveA, liveB, 'A', 'B'] as const
                : [liveB, liveA, 'B', 'A'] as const;
              const draft = noteDrafts.get(active.id);
              const noteLabel = `${activeSide} · ${t('songNote')}`;
              return (
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <div key={active.id} className="min-w-0 basis-full space-y-2">
                    <SecondaryButton aria-expanded={Boolean(draft?.expanded)} disabled={draft?.saving}
                      onClick={() => changeDraft(active.id, draft
                        ? { ...draft, expanded: !draft.expanded }
                        : { text: active.note ?? '', expanded: true })}>
                      {noteLabel}
                    </SecondaryButton>
                    {draft?.expanded && <>
                      <label className="block text-xs">
                        <span className="sr-only">{noteLabel}: </span>
                        <span className="block [overflow-wrap:anywhere]">{active.title}</span>
                        <textarea rows={2} className={`${FIELD_CONTROL} mt-1 w-full resize-y`}
                          placeholder={t('songNotePlaceholder')} value={draft.text} disabled={draft.saving}
                          onChange={event => changeDraft(active.id, { text: event.target.value, expanded: true })} />
                      </label>
                      {draft.failure && <FailureNote compact failure={draft.failure} />}
                      <div className="flex flex-wrap justify-end gap-2">
                        <SecondaryButton disabled={draft.saving} onClick={() => changeDraft(active.id, null)}>
                          {t('cancel')}
                        </SecondaryButton>
                        <PrimaryButton disabled={draft.saving} onClick={() => void saveNote(active.id, draft.text)}>
                          {t('save')}
                        </PrimaryButton>
                      </div>
                    </>}
                  </div>
                  <SecondaryButton disabled={saving} onClick={() => { onOpenLibrary(active); onClose(); }}>
                    {t('compareOpenLibrary')}
                  </SecondaryButton>
                  <SecondaryButton disabled={saving} onClick={() => void save({ kind: 'trash', run: () => onTrash(other) })}>
                    {t('compareTrash').replace('{side}', otherSide)}
                  </SecondaryButton>
                  <PrimaryButton disabled={saving} onClick={() => void save({ kind: 'keep', run: () => keep(active) })}>
                    {t('compareKeep').replace('{side}', activeSide)}
                  </PrimaryButton>
                </div>
              );
            }} />
        ) : <div className="flex justify-end"><SecondaryButton onClick={onClose}>{t('close')}</SecondaryButton></div>}
      </div>
    </Dialog>
  );
}
