import type { Language } from './translations';

/** What did not work, said before the raw reason the service gave; one entry per action of the window. */
const en = {
  trainingComponents: 'Could not download the training components',
  listenModel: 'Could not download the recognition model',
  trainingBase: 'Could not download the base model',
  trainingStopped: 'Training stopped',
  trainingLibrary: 'Could not load the library',
};

export type FailureKey = keyof typeof en;

export const failureStrings: Record<Language, typeof en> = {
  en,
  ru: {
    trainingComponents: 'Не удалось скачать компоненты обучения',
    listenModel: 'Не удалось скачать модель распознавания',
    trainingBase: 'Не удалось скачать базовую модель',
    trainingStopped: 'Обучение остановилось',
    trainingLibrary: 'Не удалось загрузить медиатеку',
  },
  zh: {
    trainingComponents: '无法下载训练组件',
    listenModel: '无法下载识别模型',
    trainingBase: '无法下载基础模型',
    trainingStopped: '训练已停止',
    trainingLibrary: '无法加载媒体库',
  },
  ja: {
    trainingComponents: '学習コンポーネントをダウンロードできませんでした',
    listenModel: '認識モデルをダウンロードできませんでした',
    trainingBase: 'ベースモデルをダウンロードできませんでした',
    trainingStopped: '学習が止まりました',
    trainingLibrary: 'ライブラリを読み込めませんでした',
  },
  ko: {
    trainingComponents: '학습 구성 요소를 다운로드하지 못했습니다',
    listenModel: '인식 모델을 다운로드하지 못했습니다',
    trainingBase: '기본 모델을 다운로드하지 못했습니다',
    trainingStopped: '학습이 멈췄습니다',
    trainingLibrary: '라이브러리를 불러오지 못했습니다',
  },
  pt: {
    trainingComponents: 'Não foi possível descarregar os componentes de treino',
    listenModel: 'Não foi possível descarregar o modelo de reconhecimento',
    trainingBase: 'Não foi possível descarregar o modelo base',
    trainingStopped: 'O treino parou',
    trainingLibrary: 'Não foi possível carregar a biblioteca',
  },
};
