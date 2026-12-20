import type { Language } from './translations';

const en = {
  full: 'Full',
  balanced: 'Bal',
  light: 'Light',
  fast: 'Fast',
  import: 'Import',
  own: 'Own',
};

export const songListBadges: Record<Language | 'sl', typeof en> = {
  en,
  ru: {
    full: 'Исходные',
    balanced: 'Баланс',
    light: 'Лёгкая',
    fast: 'Быстрая',
    import: 'Импорт',
    own: 'Своя',
  },
  zh: {
    full: '完整',
    balanced: '均衡',
    light: '轻量',
    fast: '快速',
    import: '导入',
    own: '自选',
  },
  ja: {
    full: '完全',
    balanced: 'バランス',
    light: '軽量',
    fast: '高速',
    import: '取込',
    own: 'カスタム',
  },
  ko: {
    full: '전체',
    balanced: '균형',
    light: '경량',
    fast: '고속',
    import: '가져옴',
    own: '맞춤',
  },
  pt: {
    full: 'Original',
    balanced: 'Equilibrada',
    light: 'Leve',
    fast: 'Rápida',
    import: 'Importado',
    own: 'Próprio',
  },
  hu: {
    full: 'Teljes',
    balanced: 'Kiegyensúlyozott',
    light: 'Könnyű',
    fast: 'Gyors',
    import: 'Importált',
    own: 'Saját',
  },
  de: {
    full: 'Voll',
    balanced: 'Ausgewogen',
    light: 'Leicht',
    fast: 'Schnell',
    import: 'Import',
    own: 'Eigen',
  },
  sl: {
    full: 'Polni',
    balanced: 'Uravnotežen',
    light: 'Lahek',
    fast: 'Hiter',
    import: 'Uvoz',
    own: 'Lasten',
  },
};
