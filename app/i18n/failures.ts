import type { Language } from './translations';

/** What did not work, said before the raw reason the service gave; one entry per action of the window. */
const en = {
  trainingComponents: 'Could not download the training components',
  listenModel: 'Could not download the recognition model',
  trainingBase: 'Could not download the base model',
  trainingStopped: 'Training stopped',
  trainingLibrary: 'Could not load the library',
  separate: 'Could not split the song into stems',
  recognise: 'Could not recognise the lyrics',
  process: 'Could not process the track',
  songs: 'Could not load the songs',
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
    separate: 'Не удалось разделить песню на дорожки',
    recognise: 'Не удалось распознать текст',
    process: 'Не удалось обработать трек',
    songs: 'Не удалось загрузить песни',
  },
  zh: {
    trainingComponents: '无法下载训练组件',
    listenModel: '无法下载识别模型',
    trainingBase: '无法下载基础模型',
    trainingStopped: '训练已停止',
    trainingLibrary: '无法加载媒体库',
    separate: '无法将歌曲分离为音轨',
    recognise: '无法识别歌词',
    process: '无法处理音轨',
    songs: '无法加载歌曲',
  },
  ja: {
    trainingComponents: '学習コンポーネントをダウンロードできませんでした',
    listenModel: '認識モデルをダウンロードできませんでした',
    trainingBase: 'ベースモデルをダウンロードできませんでした',
    trainingStopped: '学習が止まりました',
    trainingLibrary: 'ライブラリを読み込めませんでした',
    separate: '曲をステムに分けられませんでした',
    recognise: '歌詞を認識できませんでした',
    process: 'トラックを処理できませんでした',
    songs: '曲を読み込めませんでした',
  },
  ko: {
    trainingComponents: '학습 구성 요소를 다운로드하지 못했습니다',
    listenModel: '인식 모델을 다운로드하지 못했습니다',
    trainingBase: '기본 모델을 다운로드하지 못했습니다',
    trainingStopped: '학습이 멈췄습니다',
    trainingLibrary: '라이브러리를 불러오지 못했습니다',
    separate: '곡을 스템으로 나누지 못했습니다',
    recognise: '가사를 인식하지 못했습니다',
    process: '트랙을 처리하지 못했습니다',
    songs: '곡을 불러오지 못했습니다',
  },
  pt: {
    trainingComponents: 'Não foi possível descarregar os componentes de treino',
    listenModel: 'Não foi possível descarregar o modelo de reconhecimento',
    trainingBase: 'Não foi possível descarregar o modelo base',
    trainingStopped: 'O treino parou',
    trainingLibrary: 'Não foi possível carregar a biblioteca',
    separate: 'Não foi possível separar a música em faixas',
    recognise: 'Não foi possível reconhecer a letra',
    process: 'Não foi possível processar a faixa',
    songs: 'Não foi possível carregar as músicas',
  },
};
