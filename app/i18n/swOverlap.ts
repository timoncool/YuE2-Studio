import type { Language } from './translations';

export const swOverlapStrings: Record<Language, { label: string; hint: string }> = {
  en: {
    label: 'Segment overlap',
    hint: 'More overlaps take more time to separate the track. The usual setting is 2×.',
  },
  ru: {
    label: 'Перекрытие фрагментов',
    hint: 'Больше перекрытий — больше времени на разделение. Обычное значение — 2×.',
  },
  zh: {
    label: '片段重叠次数',
    hint: '重叠次数越多，分离所需的时间越长。通常设为 2×。',
  },
  ja: {
    label: '区間の重なり',
    hint: '重なりを増やすほど分離に時間がかかります。通常は 2× です。',
  },
  ko: {
    label: '구간 겹침 횟수',
    hint: '겹침 횟수가 많을수록 분리에 시간이 더 걸립니다. 일반적인 설정은 2×입니다.',
  },
  pt: {
    label: 'Sobreposição de trechos',
    hint: 'Quanto mais sobreposições, mais tempo leva a separação. O valor habitual é 2×.',
  },
  hu: {
    label: 'Szakaszok átfedése',
    hint: 'Több átfedéssel tovább tart a szétválasztás. A szokásos érték 2×.',
  },
  de: {
    label: 'Überlappung der Abschnitte',
    hint: 'Je mehr Überlappungen, desto länger dauert die Trennung. Der übliche Wert ist 2×.',
  },
  sl: {
    label: 'Prekrivanje odsekov',
    hint: 'Več prekrivanj pomeni daljši čas ločevanja. Običajna vrednost je 2×.',
  },
};
