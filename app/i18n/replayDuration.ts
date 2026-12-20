import type { Language } from './translations';

type ReplayDuration = {
  auto: string;
  target: (seconds: number) => string;
  limit: (seconds: number) => string;
};

export const replayDuration: Record<Language | 'sl', ReplayDuration> = {
  en: {
    auto: 'Duration: Auto',
    target: seconds => `Duration: about ${seconds} s`,
    limit: seconds => `Duration: no longer than ${seconds} s`,
  },
  ru: {
    auto: 'Длительность: Авто',
    target: seconds => `Длительность: примерно ${seconds} с`,
    limit: seconds => `Длительность: не дольше ${seconds} с`,
  },
  zh: {
    auto: '时长：自动',
    target: seconds => `时长：约 ${seconds} 秒`,
    limit: seconds => `时长：不超过 ${seconds} 秒`,
  },
  ja: {
    auto: '長さ：自動',
    target: seconds => `長さ：約${seconds}秒`,
    limit: seconds => `長さ：最長${seconds}秒`,
  },
  ko: {
    auto: '길이: 자동',
    target: seconds => `길이: 약 ${seconds}초`,
    limit: seconds => `길이: 최대 ${seconds}초`,
  },
  pt: {
    auto: 'Duração: automática',
    target: seconds => `Duração: cerca de ${seconds} s`,
    limit: seconds => `Duração: no máximo ${seconds} s`,
  },
  hu: {
    auto: 'Időtartam: automatikus',
    target: seconds => `Időtartam: kb. ${seconds} mp`,
    limit: seconds => `Időtartam: legfeljebb ${seconds} mp`,
  },
  de: {
    auto: 'Dauer: automatisch',
    target: seconds => `Dauer: ca. ${seconds} s`,
    limit: seconds => `Dauer: höchstens ${seconds} s`,
  },
  sl: {
    auto: 'Trajanje: samodejno',
    target: seconds => `Trajanje: približno ${seconds} s`,
    limit: seconds => `Trajanje: največ ${seconds} s`,
  },
};
