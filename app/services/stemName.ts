import type { TranslationKey } from '../i18n/translations';

const KNOWN = [
  'vocals', 'drums', 'bass', 'guitar', 'piano', 'other', 'instrumental',
  'ac_guitar', 'e_guitar', 'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings',
] as const;
const ALIASES: Record<string, (typeof KNOWN)[number]> = { voc: 'vocals' };

/** The dictionary key of a stem's name; `null` for a stem the studio has no word for. */
export function knownStemKey(stem: string): TranslationKey | null {
  const name = ALIASES[stem] ?? stem;
  return (KNOWN as readonly string[]).includes(name) ? `stem_${name}` as TranslationKey : null;
}

/** The key to show for a stem: its own name, or the neutral one, never the raw id of the separator. */
export function stemNameKey(stem: string): TranslationKey {
  return knownStemKey(stem) ?? 'stem_unknown';
}
