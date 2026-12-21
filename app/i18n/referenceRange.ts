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

export const recordingRange = {
  en: {
    title: 'Continue an excerpt in YuE2', source: 'YuE2 song or imported recording', prepare: 'Prepare recordings',
    waiting: 'Recordings are not ready yet.', busy: 'Another download is in progress.', failed: 'Download failed',
    libraryUnavailable: 'The library is unavailable.', sourceUnavailable: 'The selected excerpt is unavailable.',
    notReady: 'This model set is not ready to continue recordings.',
  },
  ru: {
    title: 'Продолжить фрагмент в YuE2', source: 'Песня YuE2 или импортированная запись', prepare: 'Подготовить записи',
    waiting: 'Записи пока недоступны.', busy: 'Идёт другая загрузка.', failed: 'Ошибка загрузки',
    libraryUnavailable: 'Медиатека недоступна.', sourceUnavailable: 'Выбранный фрагмент недоступен.',
    notReady: 'Этот набор моделей пока не готов к продолжению записей.',
  },
  zh: {
    title: '用 YuE2 续写片段', source: 'YuE2 歌曲或导入的录音', prepare: '准备录音',
    waiting: '录音尚不可用。', busy: '另一个下载正在进行。', failed: '下载失败',
    libraryUnavailable: '媒体库暂不可用。', sourceUnavailable: '所选片段不可用。',
    notReady: '此模型组尚未准备好续写录音。',
  },
  ja: {
    title: 'YuE2 で続きを作成', source: 'YuE2 の曲または読み込んだ録音', prepare: '録音を準備',
    waiting: '録音はまだ使えません。', busy: '別のダウンロードが進行中です。', failed: 'ダウンロード失敗',
    libraryUnavailable: 'ライブラリを利用できません。', sourceUnavailable: '選択した部分を利用できません。',
    notReady: 'このモデルセットではまだ録音の続きを作成できません。',
  },
  ko: {
    title: 'YuE2로 구간 이어 만들기', source: 'YuE2 노래 또는 가져온 녹음', prepare: '녹음 준비',
    waiting: '녹음이 아직 준비되지 않았습니다.', busy: '다른 다운로드가 진행 중입니다.', failed: '다운로드 실패',
    libraryUnavailable: '라이브러리를 사용할 수 없습니다.', sourceUnavailable: '선택한 구간을 사용할 수 없습니다.',
    notReady: '이 모델 세트는 아직 녹음을 이어 만들 준비가 되지 않았습니다.',
  },
  pt: {
    title: 'Continuar um trecho no YuE2', source: 'Música do YuE2 ou gravação importada', prepare: 'Preparar gravações',
    waiting: 'Gravações ainda indisponíveis.', busy: 'Outro download em andamento.', failed: 'Falha no download',
    libraryUnavailable: 'Biblioteca indisponível.', sourceUnavailable: 'O trecho selecionado está indisponível.',
    notReady: 'Este conjunto de modelos ainda não está pronto para continuar gravações.',
  },
  hu: {
    title: 'Részlet folytatása a YuE2-ben', source: 'YuE2-dal vagy importált felvétel', prepare: 'Felvételek előkészítése',
    waiting: 'A felvételek még nem érhetők el.', busy: 'Másik letöltés van folyamatban.', failed: 'Sikertelen letöltés',
    libraryUnavailable: 'A médiatár nem érhető el.', sourceUnavailable: 'A kijelölt részlet nem érhető el.',
    notReady: 'Ez a modellkészlet még nem áll készen a felvételek folytatására.',
  },
  de: {
    title: 'Ausschnitt in YuE2 fortsetzen', source: 'YuE2-Song oder importierte Aufnahme', prepare: 'Aufnahmen vorbereiten',
    waiting: 'Aufnahmen sind noch nicht verfügbar.', busy: 'Ein anderer Download läuft.', failed: 'Download fehlgeschlagen',
    libraryUnavailable: 'Die Bibliothek ist nicht verfügbar.', sourceUnavailable: 'Der gewählte Ausschnitt ist nicht verfügbar.',
    notReady: 'Dieses Modellpaket ist noch nicht bereit, Aufnahmen fortzusetzen.',
  },
  sl: {
    title: 'Nadaljuj odlomek v YuE2', source: 'Pesem YuE2 ali uvožen posnetek', prepare: 'Pripravi posnetke',
    waiting: 'Posnetki še niso na voljo.', busy: 'Poteka drug prenos.', failed: 'Prenos ni uspel',
    libraryUnavailable: 'Knjižnica ni na voljo.', sourceUnavailable: 'Izbrani odlomek ni na voljo.',
    notReady: 'Ta nabor modelov še ni pripravljen za nadaljevanje posnetkov.',
  },
} satisfies Record<Language | 'sl', {
  title: string; source: string; prepare: string; waiting: string; busy: string; failed: string;
  libraryUnavailable: string; sourceUnavailable: string; notReady: string;
}>;
