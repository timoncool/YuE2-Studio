import type { Language } from './translations';

export const referenceRange = {
  en: { choose: 'Select on waveform', hint: 'Whole seconds only. Start: 0–360 s. Length: 5–30 s.' },
  ru: { choose: 'Выбрать на волне', hint: 'Только целые секунды. Начало: 0–360 с. Длина: 5–30 с.' },
  zh: { choose: '在波形上选择', hint: '仅限整数秒。起点：0–360 秒。长度：5–30 秒。' },
  ja: { choose: '波形で選択', hint: '秒単位で指定。開始：0–360 秒。長さ：5–30 秒。' },
  ko: { choose: '파형에서 선택', hint: '정수 초 단위로 선택하세요. 시작: 0–360초. 길이: 5–30초.' },
  pt: { choose: 'Selecionar na forma de onda', hint: 'Apenas segundos inteiros. Início: 0–360 s. Duração: 5–30 s.' },
  hu: { choose: 'Kijelölés a hullámformán', hint: 'Csak egész másodpercek. Kezdés: 0–360 mp. Hossz: 5–30 mp.' },
  de: { choose: 'In der Wellenform auswählen', hint: 'Nur ganze Sekunden. Start: 0–360 s. Dauer: 5–30 s.' },
  sl: { choose: 'Izberi na valovni obliki', hint: 'Samo cele sekunde. Začetek: 0–360 s. Trajanje: 5–30 s.' },
} satisfies Record<Language | 'sl', { choose: string; hint: string }>;
