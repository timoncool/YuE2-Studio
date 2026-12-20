import type { Language } from './translations';

const russian = (count: number) => {
  const tens = count % 100;
  const units = count % 10;
  if (units === 1 && tens !== 11) return 'запись';
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? 'записи' : 'записей';
};

const forms: Record<Language | 'sl', (count: number) => string> = {
  sl: count => {
    const lastTwo = count % 100;
    if (lastTwo === 1) return 'posnetek';
    if (lastTwo === 2) return 'posnetka';
    return lastTwo === 3 || lastTwo === 4 ? 'posnetki' : 'posnetkov';
  },
  ru: russian,
  en: count => (count === 1 ? 'recording' : 'recordings'),
  de: count => (count === 1 ? 'Aufnahme' : 'Aufnahmen'),
  pt: count => (count === 1 ? 'gravação' : 'gravações'),
  hu: () => 'felvétel',
  ja: () => '録音',
  ko: () => '녹음',
  zh: () => '条录音',
};

/** "1 recording", "5 записей": the number of recordings of a voice set in the window's language. */
export const recordingCount = (language: Language | 'sl', count: number) => `${count} ${forms[language](count)}`;
