import React from 'react';
import { AudioLines, ChevronRight, Drum, Guitar, MicVocal, Music, Music2, Piano, Sparkles, Wind } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { stemNameKey } from '../services/stemName';
import { stemOf } from '../services/songStems';
import type { Song } from '../types';

const ICONS: Record<string, React.ComponentType<{ size?: number }>> = {
  vocals: MicVocal,
  drums: Drum,
  bass: AudioLines,
  guitar: Guitar,
  ac_guitar: Guitar,
  e_guitar: Guitar,
  piano: Piano,
  keys: Piano,
  strings: Music2,
  wind: Wind,
  sitar: Guitar,
  pitched_perc: Drum,
  sfx: Sparkles,
  instrumental: AudioLines,
};

/** The stem's name in the window's language. */
export function useStemName(): (song: Song) => string {
  const { t } = useI18n();
  return song => {
    const stem = stemOf(song) ?? 'other';
    return t(stemNameKey(stem));
  };
}

export const StemIcon: React.FC<{ song: Song; size?: number }> = ({ song, size = 14 }) => {
  const name = stemOf(song) ?? 'other';
  const Icon = Object.hasOwn(ICONS, name) ? ICONS[name] : Music;
  return <Icon size={size} />;
};

/** The row under a song that folds its stems away. */
export const StemsToggle: React.FC<{ stems: Song[]; open: boolean; onToggle: () => void }> = ({ stems, open, onToggle }) => {
  const { t } = useI18n();
  const stemName = useStemName();
  const names = stems.map(stemName);
  const description = names.join(', ');
  return (
    <button
      type="button"
      aria-expanded={open}
      title={description}
      aria-description={description}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
      onClick={event => { event.stopPropagation(); onToggle(); }}
      className="flex min-w-0 max-w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-black focus-visible:ring-2 focus-visible:ring-current dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-white"
    >
      <ChevronRight size={14} aria-hidden="true" className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
      <span className="shrink-0">{t('stems')} · {stems.length}</span>
      {!open && stems.length <= 6 && (
        <span aria-hidden="true" className="flex min-w-0 items-center gap-1.5 overflow-hidden text-zinc-400 dark:text-zinc-500">
          {stems.map((stem, index) => (
            <span key={stem.id} title={names[index]} className="flex shrink-0">
              <StemIcon song={stem} />
            </span>
          ))}
        </span>
      )}
    </button>
  );
};
