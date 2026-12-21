import type { Language } from './translations';

type MusicCodeLabels = {
  copy: string;
  failed: string;
  hint: (seconds: number, field: string, mode: string) => string;
  maximum: string;
  length: string;
  context: string;
  recoveries: string;
};

export const hotMusicCodesStrings: Record<Language | 'sl', MusicCodeLabels> = {
  en: {
    copy: 'Copy music codes',
    failed: 'Could not copy music codes.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): paste into “${field}” (25/s). Set at least ${seconds} s and select “${mode}”.`,
    maximum: 'The full sequence exceeds the 300 s maximum in YuE2 (HOT-Step).',
    length: 'Generation stopped at the length limit.',
    context: 'Generation stopped at the context limit.',
    recoveries: 'Loop recoveries',
  },
  ru: {
    copy: 'Копировать коды музыки',
    failed: 'Не удалось скопировать коды музыки.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): вставьте коды в поле «${field}» (25/с). Задайте минимум ${seconds} с и выберите «${mode}».`,
    maximum: 'Вся последовательность кодов превышает лимит YuE2 (HOT-Step) в 300 с.',
    length: 'Генерация остановлена из-за лимита длины.',
    context: 'Генерация остановлена из-за лимита контекста.',
    recoveries: 'Восстановлений после зацикливания',
  },
  de: {
    copy: 'Musikcodes kopieren',
    failed: 'Musikcodes konnten nicht kopiert werden.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): In „${field}“ einfügen (25/s). Mindestens ${seconds} s einstellen und „${mode}“ auswählen.`,
    maximum: 'Die gesamte Sequenz überschreitet die Höchstdauer von 300 s in YuE2 (HOT-Step).',
    length: 'Generierung am Längenlimit gestoppt.',
    context: 'Generierung am Kontextlimit gestoppt.',
    recoveries: 'Automatisch behobene Schleifen',
  },
  sl: {
    copy: 'Kopiraj glasbene kode',
    failed: 'Glasbenih kod ni bilo mogoče kopirati.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): prilepite v polje »${field}« (25/s). Nastavite vsaj ${seconds} s in izberite »${mode}«.`,
    maximum: 'Celotno zaporedje presega omejitev 300 s v YuE2 (HOT-Step).',
    length: 'Ustvarjanje se je ustavilo zaradi omejitve dolžine.',
    context: 'Ustvarjanje se je ustavilo zaradi omejitve konteksta.',
    recoveries: 'Število odpravljenih zank',
  },
  zh: {
    copy: '复制音乐代码',
    failed: '无法复制音乐代码。',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step)：粘贴到“${field}”字段（每秒 25 个）。时长至少设为 ${seconds} 秒，并选择“${mode}”。`,
    maximum: '完整序列超出 YuE2 (HOT-Step) 的 300 秒上限。',
    length: '达到长度上限，生成已停止。',
    context: '达到上下文上限，生成已停止。',
    recoveries: '循环恢复次数',
  },
  ja: {
    copy: '音楽コードをコピー',
    failed: '音楽コードをコピーできませんでした。',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step)：「${field}」欄に貼り付け（毎秒25個）。長さを${seconds}秒以上に設定し、「${mode}」を選択してください。`,
    maximum: 'コード列全体の長さが YuE2 (HOT-Step) の上限（300秒）を超えています。',
    length: '長さの上限に達したため生成が停止しました。',
    context: 'コンテキストの上限に達したため生成が停止しました。',
    recoveries: 'ループからの復帰回数',
  },
  ko: {
    copy: '음악 코드 복사',
    failed: '음악 코드를 복사하지 못했습니다.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): “${field}” 필드에 붙여넣으세요(초당 25개). 길이를 최소 ${seconds}초로 설정하고 “${mode}” 옵션을 선택하세요.`,
    maximum: '전체 코드 시퀀스가 YuE2 (HOT-Step)의 최대 길이인 300초를 초과합니다.',
    length: '길이 제한에 도달하여 생성이 중지되었습니다.',
    context: '컨텍스트 제한에 도달하여 생성이 중지되었습니다.',
    recoveries: '반복 루프 복구 횟수',
  },
  pt: {
    copy: 'Copiar códigos de música',
    failed: 'Não foi possível copiar os códigos de música.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): cole no campo «${field}» (25/s). Defina pelo menos ${seconds} s e selecione «${mode}».`,
    maximum: 'A sequência completa excede o limite de 300 s do YuE2 (HOT-Step).',
    length: 'A geração parou ao atingir o limite de duração.',
    context: 'A geração parou ao atingir o limite de contexto.',
    recoveries: 'Recuperações após repetição em ciclo',
  },
  hu: {
    copy: 'Zenei kódok másolása',
    failed: 'A zenei kódok másolása sikertelen.',
    hint: (seconds, field, mode) => `YuE2 (HOT-Step): illeszd be a „${field}” mezőbe (25/s). Állíts be legalább ${seconds} másodpercet, és válaszd a „${mode}” lehetőséget.`,
    maximum: 'A teljes sorozat meghaladja a YuE2 (HOT-Step) 300 másodperces korlátját.',
    length: 'A generálás a hosszkorlát elérése miatt leállt.',
    context: 'A generálás a kontextuskorlát elérése miatt leállt.',
    recoveries: 'Helyreállítások ismétlődési hurok után',
  },
};
