import React, { useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../context/I18nContext';
import { lineTakeWords } from '../i18n/lineTake';
import { apiUrl } from '../services/apiBase';
import { readLineAudio, saveLineCopy } from '../services/lineLibrary';
import { spliceTake, encodeTakeWav, type TakeAudio } from '../services/lineTake';
import type { Song, YueArtistReference } from '../types';
import { canContinueSong } from './ArtistReferencePanel';
import { ConfirmDialog } from './ConfirmDialog';
import { useFinishedSongs } from './LibrarySongPicker';
import { SecondaryButton } from './kit/Buttons';
import Combobox from './kit/Combobox';
import { PreviewVolume, usePreviewVolume } from './kit/PreviewVolume';
import { RefTrim } from './kit/RefTrim';

type Props = {
  form: { lyrics: string; duration: string; artistReference: YueArtistReference | null };
  controlClassName: string;
  setup?: Parameters<typeof canContinueSong>[1];
  onPrepare: (words: string, reference: YueArtistReference, seconds: number) => void;
};

type Phrase = { start: number; end: number };
type SaveState = { lock: React.RefObject<boolean>; pending: boolean; setPending: (value: boolean) => void };

function songOptions(songs: Song[], language: string) {
  return songs.map(song => ({
    value: song.id, label: song.title, search: song.style,
    hint: [song.duration, song.createdAt && new Date(song.createdAt).toLocaleString(language), song.id].filter(Boolean).join(' · '),
  }));
}

export function LineTakePanel(props: Props) {
  const { language } = useI18n();
  const text = lineTakeWords[language];
  const [open, setOpen] = useState(false);
  const [originalId, setOriginalId] = useState('');
  const { songs, error } = useFinishedSongs();
  const original = songs.find(song => song.id === originalId);
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  return <details data-own-enter className="mb-2 min-w-0 rounded-lg border border-zinc-200 px-2 py-1.5 text-xs dark:border-white/10"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">{text.title}</summary>
    {open && (error != null ? <p role="alert">{text.readError}</p> : <>
      <p className="my-2">{text.hint}</p>
      <Combobox label={text.original} placeholder={text.original} value={original?.id || ''}
        inputClassName={props.controlClassName} options={songOptions(songs, language)} onChange={setOriginalId} />
    </>)}
    {original && <PhraseEditor key={JSON.stringify([original.id, original.audioUrl, original.durationSeconds])}
      {...props} open={open && error == null} original={original} takes={songs.filter(song => song.id !== original.id)}
      saving={{ lock, pending, setPending }} />}
  </details>;
}

function PhraseEditor({ open, original, takes, saving, setup, controlClassName, form, onPrepare }: Props & {
  open: boolean; original: Song; takes: Song[]; saving: SaveState;
}) {
  const { language, t } = useI18n();
  const text = lineTakeWords[language];
  const [editing, setEditing] = useState(false);
  const [phrase, setPhrase] = useState<Phrase>();
  const [words, setWords] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [takeId, setTakeId] = useState('');
  const [offsetOverride, setOffsetOverride] = useState<string>();
  const [fade, setFade] = useState('50');
  const take = takes.find(song => song.id === takeId);
  const contextEnd = Math.floor(phrase?.start || 0);
  const length = Math.min(15, contextEnd);
  const phraseEndInTake = phrase ? length + phrase.end - contextEnd : 0;
  const seconds = Math.min(600, Math.ceil(phraseEndInTake + 6));
  const matchesForm = form.lyrics === words && form.duration === String(seconds)
    && form.artistReference?.song_id === original.id && form.artistReference.start_seconds === contextEnd - length
    && form.artistReference.length_seconds === length;
  const canPrepare = canContinueSong(original, setup) && length >= 5 && contextEnd - length <= 360
    && phraseEndInTake < 600;
  useLayoutEffect(() => {
    if (!open) setEditing(false);
    if (!open || !canPrepare) setConfirm(false);
  }, [open, canPrepare]);
  if (!open) return null;
  const suggestedOffset = canPrepare && phrase ? (length + phrase.start - contextEnd).toFixed(1) : '0';
  const offset = offsetOverride ?? suggestedOffset;
  const shift = Number(offset);
  const transition = Number(fade);
  const invalid = !offset.trim() || !fade.trim() || !Number.isFinite(shift) || shift < 0
    || !Number.isFinite(transition) || transition < 0 || (transition > 0 && Math.round(transition * 48) < 2)
    || (phrase && transition * 2 > Math.round((phrase.end - phrase.start) * 1000));
  return <div className="mt-2 min-w-0 space-y-2 break-words">
    <SecondaryButton aria-expanded={editing} onClick={() => setEditing(!editing)}>
      {editing ? t('close') : text.region}
    </SecondaryButton>
    {phrase && <p className="tabular-nums">{text.original}: {phrase.start.toFixed(1)} – {phrase.end.toFixed(1)}</p>}
    {editing && <RefTrim url={apiUrl('/v1/library/media/' + encodeURIComponent(original.id))}
      min={0.5} maxEnd={original.durationSeconds || undefined} busy={false}
      initial={phrase ? [phrase.start, phrase.end] : null}
      onApply={(start, end) => {
        setPhrase({ start, end });
        setOffsetOverride(undefined);
        setPrepared(false);
        setEditing(false);
      }} />}
    {phrase && !editing && <>
      {canPrepare ? <>
        <label className="block">{text.words}
          <textarea rows={2} className={controlClassName} value={words}
            onChange={event => { setConfirm(false); setWords(event.target.value); setPrepared(false); }} />
        </label>
        <p>{text.prepareHint}</p>
        <SecondaryButton disabled={!words.trim()} onClick={() => setConfirm(true)}>{text.prepare}</SecondaryButton>
        <ConfirmDialog isOpen={confirm} title={text.prepare} message={text.replaceDraft} danger={false}
          confirmLabel={text.prepare} onCancel={() => setConfirm(false)} onConfirm={() => {
            setConfirm(false);
            if (!words.trim()) return;
            onPrepare(words, { song_id: original.id, start_seconds: contextEnd - length, length_seconds: length }, seconds);
            setPrepared(true);
          }} />
        {prepared && matchesForm && <p role="status">{text.ready}</p>}
      </> : canContinueSong(original, setup) && contextEnd < 5 && <p>{text.needContext}</p>}
      <Combobox label={text.take} placeholder={text.take} inputClassName={controlClassName}
        options={songOptions(takes, language)}
        value={take?.id || ''} onChange={setTakeId} />
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col justify-between">{text.takeStart}
          <input className={controlClassName} type="number" min={0} step="any" value={offset} onChange={event => setOffsetOverride(event.target.value)} />
        </label>
        <label className="flex min-w-0 flex-col justify-between">{text.fade}
          <input className={controlClassName} type="number" min={0} step="any" value={fade} onChange={event => setFade(event.target.value)} />
        </label>
      </div>
      <p>{text.unchanged}</p>
      {invalid ? <p role="alert">{text.invalid}</p> : take && <Transitions
        key={JSON.stringify([take.id, take.audioUrl, take.durationSeconds, offset, fade])}
        original={original} take={take} {...phrase} shift={shift} fade={transition / 1000} saving={saving} />}
    </>}
  </div>;
}

// Each applied edit owns its reads, playback and savable mix, even when returning to a previous value.
function Transitions({ original, take, start, end, shift, fade, saving }: Phrase & {
  original: Song; take: Song; shift: number; fade: number; saving: SaveState;
}) {
  const { language } = useI18n();
  const text = lineTakeWords[language];
  const [volume, setVolume] = usePreviewVolume(useRef(null));
  const playback = useRef<{ source: AudioBufferSourceNode; gain: GainNode } | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);
  const latestVolume = useRef(volume);
  const [mix, setMix] = useState<TakeAudio>();
  const [playing, setPlaying] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState('');
  const release = () => {
    request.current?.abort();
    request.current = undefined;
    const active = playback.current;
    playback.current = undefined;
    if (active) {
      active.source.onended = null;
      active.source.stop();
      active.source.disconnect();
      active.gain.disconnect();
    }
  };
  useLayoutEffect(() => release, []);
  useLayoutEffect(() => {
    latestVolume.current = volume;
    if (playback.current) playback.current.gain.gain.value = volume;
  }, [volume]);
  const stop = () => {
    release();
    setPlaying(false);
  };
  const listen = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPlaying(true);
    setProblem('');
    try {
      const context = new AudioContext({ sampleRate: 48000 });
      signal.addEventListener('abort', () => { void context.close(); }, { once: true });
      let audio = mix;
      if (!audio) {
        const [song, replacement] = await Promise.all([
          readLineAudio(original.id, context, signal), readLineAudio(take.id, context, signal),
        ]);
        if (signal.aborted) return;
        const rate = song.sampleRate;
        const frames = Math.round(end * rate) - Math.round(start * rate);
        if (Math.round(shift * rate) + frames > replacement.channels[0].length) {
          setProblem(text.tooShort);
          stop();
          return;
        }
        audio = spliceTake(song, replacement, start, end, shift, fade);
      }
      const from = Math.max(0, start - 1);
      const first = Math.round(from * audio.sampleRate);
      const last = Math.min(audio.channels[0].length, Math.round((end + 1) * audio.sampleRate));
      const buffer = context.createBuffer(audio.channels.length, last - first, audio.sampleRate);
      audio.channels.forEach((channel, i) => buffer.getChannelData(i).set(channel.subarray(first, last)));
      const gain = context.createGain();
      gain.gain.value = latestVolume.current;
      gain.connect(context.destination);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.onended = () => { if (!signal.aborted) stop(); };
      source.start();
      playback.current = { gain, source };
      await context.resume();
      if (!signal.aborted) setMix(audio);
    } catch (error) {
      if (!signal.aborted) {
        setProblem(error instanceof RangeError ? text.invalid : text.readError);
        stop();
      }
    }
  };
  const save = async () => {
    if (!mix || saving.lock.current || saved) return;
    stop();
    saving.lock.current = true;
    saving.setPending(true);
    setProblem('');
    try {
      await saveLineCopy(encodeTakeWav(mix), original.title + ' · ' + text.copySuffix, undefined, original.style);
      setSaved(true);
    } catch {
      setProblem(text.saveError);
    } finally {
      saving.lock.current = false;
      saving.setPending(false);
    }
  };
  return <div className="flex flex-wrap items-center gap-2">
    <SecondaryButton onClick={playing ? stop : listen}>{playing ? text.stop : text.listen}</SecondaryButton>
    <PreviewVolume value={volume} onChange={setVolume} />
    <SecondaryButton disabled={!mix || saving.pending || saved} aria-busy={saving.pending} onClick={save}>{text.save}</SecondaryButton>
    {saved && <p role="status">{text.saved}</p>}
    {problem && <p role="alert">{problem}</p>}
  </div>;
}
