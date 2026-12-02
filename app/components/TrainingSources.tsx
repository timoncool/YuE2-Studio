import React, { useEffect, useRef, useState } from 'react';
import { CheckSquare, FolderOpen, Music, Plus, Search, Square, UploadCloud } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { failureStrings } from '../i18n/failures';
import { AUDIO_ACCEPT } from '../services/audioFiles';
import { pickedFromDrop, pickedFromInput, usable, type PickedFile } from '../services/training';
import { SecondaryButton } from './kit/Buttons';
import { ErrorNote } from './kit/ErrorNote';
import { FIELD_CONTROL } from './kit/FieldLabel';

/** Where recordings come from for a training set: dropped files and folders, or songs picked from the library. */

/** A place to drop a folder of songs or single files, or click to choose them. */
export const DropZone: React.FC<{ onPicked: (files: PickedFile[]) => void; disabled?: boolean; large?: boolean; title: string; hint?: string; children?: React.ReactNode }> = ({ onPicked, disabled, large, title, hint, children }) => {
  const { t } = useI18n();
  const [over, setOver] = useState(false);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
  }, []);
  const take = (files: PickedFile[]) => {
    const kept = usable(files);
    if (kept.length > 0) onPicked(kept);
  };
  return (
    <div
      onDragOver={event => { event.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={event => {
        event.preventDefault();
        setOver(false);
        if (!disabled) void pickedFromDrop(event.dataTransfer.items).then(take);
      }}
      className={`rounded-2xl border-2 border-dashed text-center transition-colors ${large ? 'px-6 py-14' : 'px-4 py-4'} ${over ? 'border-pink-500 bg-pink-500/5' : 'border-zinc-300 dark:border-white/15'} ${disabled ? 'pointer-events-none opacity-50' : ''}`}
    >
      {large && <UploadCloud size={36} className="mx-auto mb-3 text-pink-500" />}
      <p className={`${large ? 'text-base font-semibold text-zinc-900 dark:text-white' : 'flex items-center justify-center gap-2 text-sm text-zinc-600 dark:text-zinc-300'}`}>
        {!large && <UploadCloud size={15} className="text-pink-500" />}{title}
      </p>
      {hint && <p className="mx-auto mt-1 max-w-xl text-xs text-zinc-500">{hint}</p>}
      <div className={`${large ? 'mt-4' : 'mt-2'} flex flex-wrap justify-center gap-2`}>
        <SecondaryButton onClick={() => folderInput.current?.click()}><FolderOpen size={13} />{t('trainingDropFolder')}</SecondaryButton>
        <SecondaryButton onClick={() => fileInput.current?.click()}><Music size={13} />{t('trainingDropFiles')}</SecondaryButton>
        {children}
      </div>
      <input ref={folderInput} type="file" multiple className="hidden" onChange={event => { take(pickedFromInput(event.target.files)); event.target.value = ''; }} />
      <input ref={fileInput} type="file" multiple accept={`${AUDIO_ACCEPT},.txt,.lrc,.cue`} className="hidden" onChange={event => { take(pickedFromInput(event.target.files)); event.target.value = ''; }} />
    </div>
  );
};

/** Library songs with audio, searchable, several picked at once. */
export const LibraryPicker: React.FC<{ exclude: string[]; onAdd: (ids: string[]) => void; onClose: () => void }> = ({ exclude, onAdd, onClose }) => {
  const { t, language } = useI18n();
  const [library, setLibrary] = useState<{ id: string; title: string; caption: string }[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    void fetch('/v1/library/songs')
      .then(async response => {
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        return response.json() as Promise<{ id: string; title: string; caption: string; audio_path?: string | null }[]>;
      })
      .then(list => setLibrary(list.filter(song => song.audio_path)))
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : String(error)));
  }, []);
  const needle = query.trim().toLowerCase();
  const songs = library.filter(song => !exclude.includes(song.id));
  const visible = needle ? songs.filter(song => song.title.toLowerCase().includes(needle) || song.caption.toLowerCase().includes(needle)) : songs;
  return (
    <div className="mt-3 rounded-xl border border-zinc-200 p-3 dark:border-white/10">
      <div className="relative">
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder={t('trainingSearchLibrary')} aria-label={t('trainingSearchLibrary')} className={`${FIELD_CONTROL} pl-9`} />
      </div>
      {failed && <div className="mt-2"><ErrorNote compact text={failureStrings[language].trainingLibrary} detail={failed} /></div>}
      <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-zinc-200 dark:border-white/10">
        {visible.map(song => {
          const on = picked.includes(song.id);
          return (
            <button
              key={song.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => setPicked(current => (on ? current.filter(id => id !== song.id) : [...current, song.id]))}
              className={`flex w-full items-center gap-2 border-b border-zinc-100 px-3 py-1.5 text-left text-sm last:border-b-0 dark:border-white/5 ${on ? 'bg-pink-500/10' : 'hover:bg-zinc-100 dark:hover:bg-white/5'}`}
            >
              {on ? <CheckSquare size={14} className="shrink-0 text-pink-500" /> : <Square size={14} className="shrink-0 text-zinc-400" />}
              <span className="min-w-0 flex-1 truncate text-zinc-800 dark:text-zinc-200">{song.title}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <SecondaryButton onClick={onClose}>{t('adaptersCancel')}</SecondaryButton>
        <SecondaryButton onClick={() => onAdd(picked)} disabled={picked.length === 0}><Plus size={13} />{t('trainingAddSelected')}{picked.length ? ` · ${picked.length}` : ''}</SecondaryButton>
      </div>
    </div>
  );
};
