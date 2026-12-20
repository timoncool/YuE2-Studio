export const DEFORMER_STEMS = [
  'drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar',
  'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings',
] as const;

const families: readonly (readonly string[])[] = [
  DEFORMER_STEMS,
  ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'],
  ['vocals', 'instrumental'],
];
const knownStems = new Set(families.flat());

export function compatibleNativeStems(names: string[]): string[] {
  if (!Array.isArray(names)) return [];
  const stems = [...new Set(names.filter(name => knownStems.has(name)))];
  return families.some(family => stems.every(name => family.includes(name))) ? stems : [];
}
