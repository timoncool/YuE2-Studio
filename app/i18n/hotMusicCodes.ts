import type { Language } from './translations';

type MusicCodeLabels = {
  copy: string;
  failed: string;
  hint: (seconds: number) => string;
  maximum: string;
  length: string;
  context: string;
  recoveries: string;
};

export const hotMusicCodesStrings: Record<Language | 'sl', MusicCodeLabels> = {
  en: {
    copy: 'Copy music codes',
    failed: 'Could not copy music codes.',
    hint: seconds => `YuE2 (HOT-Step): paste into Semantic tokens (25/s). Set at least ${seconds} s and turn planning off.`,
    maximum: 'This exceeds the 300 s maximum in this version.',
    length: 'Generation stopped at the length limit.',
    context: 'Generation stopped at the context limit.',
    recoveries: 'Loop recoveries',
  },
  ru: {
    copy: 'Копировать коды музыки',
    failed: 'Не удалось скопировать коды музыки.',
    hint: seconds => `YuE2 (HOT-Step): вставьте в поле «Семантические токены» (25/с). Задайте минимум ${seconds} с, планирование — off.`,
    maximum: 'Превышен максимум этой версии — 300 с.',
    length: 'Генерация остановлена из-за лимита длины.',
    context: 'Генерация остановлена из-за лимита контекста.',
    recoveries: 'Восстановлений после зацикливания',
  },
  de: {
    copy: 'Musikcodes kopieren',
    failed: 'Musikcodes konnten nicht kopiert werden.',
    hint: seconds => `YuE2 (HOT-Step): In „Semantische Token“ einfügen (25/s). Mindestens ${seconds} s einstellen und Planung ausschalten (off).`,
    maximum: 'Die Höchstdauer dieser Version von 300 s wird überschritten.',
    length: 'Generierung am Längenlimit gestoppt.',
    context: 'Generierung am Kontextlimit gestoppt.',
    recoveries: 'Automatisch behobene Schleifen',
  },
  sl: {
    copy: 'Kopiraj glasbene kode',
    failed: 'Glasbenih kod ni bilo mogoče kopirati.',
    hint: seconds => `YuE2 (HOT-Step): prilepite v polje »Semantični žetoni« (25/s). Nastavite vsaj ${seconds} s in izklopite načrtovanje (off).`,
    maximum: 'Presežena je omejitev te različice (300 s).',
    length: 'Ustvarjanje se je ustavilo zaradi omejitve dolžine.',
    context: 'Ustvarjanje se je ustavilo zaradi omejitve konteksta.',
    recoveries: 'Število odpravljenih zank',
  },
  zh: {
    copy: '复制音乐代码',
    failed: '无法复制音乐代码。',
    hint: seconds => `YuE2 (HOT-Step)：粘贴到“语义标记”字段（每秒 25 个）。时长至少设为 ${seconds} 秒，关闭规划（off）。`,
    maximum: '超出此版本的 300 秒上限。',
    length: '达到长度上限，生成已停止。',
    context: '达到上下文上限，生成已停止。',
    recoveries: '循环恢复次数',
  },
  ja: {
    copy: '音楽コードをコピー',
    failed: '音楽コードをコピーできませんでした。',
    hint: seconds => `YuE2 (HOT-Step)：「セマンティックトークン」欄に貼り付け（毎秒25個）。長さを${seconds}秒以上、プランニングをオフ（off）にしてください。`,
    maximum: 'このバージョンの上限（300秒）を超えています。',
    length: '長さの上限に達したため生成が停止しました。',
    context: 'コンテキストの上限に達したため生成が停止しました。',
    recoveries: 'ループからの復帰回数',
  },
  ko: {
    copy: '음악 코드 복사',
    failed: '음악 코드를 복사하지 못했습니다.',
    hint: seconds => `YuE2 (HOT-Step): 의미 토큰 필드에 붙여넣으세요(초당 25개). 길이를 최소 ${seconds}초로 설정하고 계획을 끄세요(off).`,
    maximum: '이 버전의 최대 길이인 300초를 초과합니다.',
    length: '길이 제한에 도달하여 생성이 중지되었습니다.',
    context: '컨텍스트 제한에 도달하여 생성이 중지되었습니다.',
    recoveries: '반복 루프 복구 횟수',
  },
  pt: {
    copy: 'Copiar códigos de música',
    failed: 'Não foi possível copiar os códigos de música.',
    hint: seconds => `YuE2 (HOT-Step): cole em «Tokens semânticos» (25/s). Defina pelo menos ${seconds} s e desative o planeamento (off).`,
    maximum: 'Excede o máximo de 300 s desta versão.',
    length: 'A geração parou ao atingir o limite de duração.',
    context: 'A geração parou ao atingir o limite de contexto.',
    recoveries: 'Recuperações após repetição em ciclo',
  },
  hu: {
    copy: 'Zenei kódok másolása',
    failed: 'A zenei kódok másolása sikertelen.',
    hint: seconds => `YuE2 (HOT-Step): illeszd a „Szemantikai tokenek” mezőbe (25/s). Állíts be legalább ${seconds} másodpercet, és kapcsold ki a tervezést (off).`,
    maximum: 'Meghaladja a verzió 300 másodperces korlátját.',
    length: 'A generálás a hosszkorlát elérése miatt leállt.',
    context: 'A generálás a kontextuskorlát elérése miatt leállt.',
    recoveries: 'Helyreállítások ismétlődési hurok után',
  },
};
