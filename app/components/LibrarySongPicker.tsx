import React from 'react';
import type { Song } from '../types';
import { useLibrarySongs } from '../services/studioQueries';
import Combobox, { type ComboOption } from './kit/Combobox';
import { FieldLabel } from './kit/FieldLabel';
import { useI18n } from '../context/I18nContext';
import { formCardStrings } from '../i18n/formCards';
import { nativeMusicEngineName } from '../services/nativeLibrary';
import { songRecipe } from '../services/musicRecipes';
import { relativeMoment } from '../services/dates';

/** Finished songs of the library: the ones a form can take as an original, a voice or a melody. */
export function useFinishedSongs(): { songs: Song[]; loaded: boolean; error: unknown | null; retry: () => void } {
  const { data, isSuccess, error, refetch } = useLibrarySongs();
  return {
    songs: (data ?? []).filter(song => song.audioUrl && !song.isGenerating),
    loaded: isSuccess,
    error,
    retry: () => { void refetch(); },
  };
}

/** One song of the library, found by typing a piece of its title or style. `none` adds a first choice that clears it;
 * a song that left the library stays shown as `missing`, so the form does not pretend it is still there. */
export function LibrarySongPicker({ label, value, onChange, placeholder, none, missing, showLabel = true, controlClassName, exclude }: {
  label: string;
  value: string;
  onChange: (id: string, song?: Song) => void;
  placeholder: string;
  none?: string;
  missing?: string;
  showLabel?: boolean;
  controlClassName: string;
  exclude?: string[];
}) {
  const { songs } = useFinishedSongs();
  const { language } = useI18n();
  const options: ComboOption[] = songs.filter(song => !exclude?.includes(song.id)).map(song => ({
    value: song.id, label: song.title || '—', cover: song.coverUrl || null, search: song.style,
    hint: [song.ditModel === 'imported-audio' ? '' : song.ditModel === 'openrouter' ? 'OpenRouter' : songRecipe(song)?.label ?? nativeMusicEngineName(song.ditModel), song.duration, song.createdAt && relativeMoment(new Date(song.createdAt), language)].filter(Boolean).join(' · '),
  }));
  if (value && !exclude?.includes(value) && !songs.some(song => song.id === value)) options.unshift({ value, label: missing ?? formCardStrings[language].missingSong, disabled: true });
  if (none) options.unshift({ value: '', label: none });
  const picker = <Combobox label={label} value={value} placeholder={placeholder} options={options}
    inputClassName={`${controlClassName} font-semibold placeholder:font-normal`} onChange={id => onChange(id, songs.find(song => song.id === id))} />;
  if (!showLabel) return picker;
  return <div className="grid">
    <FieldLabel hidden>{label}</FieldLabel>
    {picker}
  </div>;
}
