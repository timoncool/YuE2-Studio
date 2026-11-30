import type { Language } from './translations';

export const settingsTails: Record<Language, {
  coverModel: string;
  ownSet: string;
  storage: string;
  needsCuda13: string;
}> = {
  en: {
    coverModel: 'What draws the covers',
    ownSet: 'Own set by roles: quants, Ruach, your own model',
    storage: 'Storage',
    needsCuda13: 'Needs an NVIDIA driver with CUDA 13.',
  },
  ru: {
    coverModel: 'Чем рисовать обложки',
    ownSet: 'Свой набор по ролям: кванты, Ruach, своя модель',
    storage: 'Хранилище',
    needsCuda13: 'Нужен драйвер NVIDIA с CUDA 13.',
  },
  zh: {
    coverModel: '用什么生成封面',
    ownSet: '按角色自定义模型集：量化版本、Ruach、自有模型',
    storage: '存储',
    needsCuda13: '需要支持 CUDA 13 的 NVIDIA 驱动程序。',
  },
  ja: {
    coverModel: 'カバー画像の生成モデル',
    ownSet: '役割別のカスタムセット：量子化モデル、Ruach、独自モデル',
    storage: 'ストレージ',
    needsCuda13: 'CUDA 13 に対応した NVIDIA ドライバーが必要です。',
  },
  ko: {
    coverModel: '커버 이미지 생성 모델',
    ownSet: '역할별 사용자 지정 세트: 양자화 모델, Ruach, 내 모델',
    storage: '저장소',
    needsCuda13: 'CUDA 13을 지원하는 NVIDIA 드라이버가 필요합니다.',
  },
  pt: {
    coverModel: 'O que gera as capas',
    ownSet: 'Conjunto personalizado por função: quantizações, Ruach, modelo próprio',
    storage: 'Armazenamento',
    needsCuda13: 'Requer um driver NVIDIA com CUDA 13.',
  },
};
