import type { Language } from './translations';

const russian = (count: number) => {
  const tens = count % 100;
  const units = count % 10;
  if (units === 1 && tens !== 11) return 'запись';
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? 'записи' : 'записей';
};

const forms: Record<Language, (count: number) => string> = {
  ru: russian,
  en: count => (count === 1 ? 'recording' : 'recordings'),
  de: count => (count === 1 ? 'Aufnahme' : 'Aufnahmen'),
  sl: count => (count % 100 === 1 ? 'posnetek' : count % 100 === 2 ? 'posnetka' : count % 100 === 3 || count % 100 === 4 ? 'posnetki' : 'posnetkov'),
  pt: count => (count === 1 ? 'gravação' : 'gravações'),
  hu: () => 'felvétel',
  ja: () => '録音',
  ko: () => '녹음',
  zh: () => '条录音',
};

/** "1 recording", "5 записей": the number of recordings of a voice set in the window's language. */
export const recordingCount = (language: Language, count: number) => `${count} ${forms[language](count)}`;
