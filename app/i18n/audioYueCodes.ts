import type { Language } from './translations';

type Words = {
  prefix: string;
  complete: string;
  prefixHint: string;
  completeHint: string;
  format: string;
  limit: (max: number) => string;
  length: (count: number, seconds: string) => string;
};

export const audioYueCodes: Record<Language, Words> = {
  en: {
    prefix: 'Continue fragment',
    complete: 'Render full sequence',
    prefixHint: 'Add music after the fragment within the selected duration.',
    completeHint: 'Render only the supplied codes. They determine the duration. Score and sampling settings are ignored.',
    format: 'Enter comma-separated integers from 0 to 32767 without gaps.',
    limit: max => `Maximum codes: ${max}.`,
    length: (count, seconds) => `Codes: ${count} · ${seconds} s`,
  },
  ru: {
    prefix: 'Продолжить фрагмент',
    complete: 'Озвучить целиком',
    prefixHint: 'Добавить музыку после фрагмента в пределах выбранной длительности.',
    completeHint: 'Звучат только введённые коды. Они задают длительность. Настройки партитуры и семплирования не применяются.',
    format: 'Введите целые числа от 0 до 32767 через запятую без пропусков.',
    limit: max => `Максимум кодов: ${max}.`,
    length: (count, seconds) => `Кодов: ${count} · ${seconds} с`,
  },
  de: {
    prefix: 'Fragment fortsetzen',
    complete: 'Vollständig wiedergeben',
    prefixHint: 'Das Fragment innerhalb der gewählten Dauer musikalisch fortsetzen.',
    completeHint: 'Nur die eingegebenen Codes erklingen und bestimmen die Dauer. Partitur- und Sampling-Einstellungen werden ignoriert.',
    format: 'Ganze Zahlen von 0 bis 32767 durch Kommas trennen, ohne Lücken.',
    limit: max => `Maximale Anzahl der Codes: ${max}.`,
    length: (count, seconds) => `Codes: ${count} · ${seconds} s`,
  },
  zh: {
    prefix: '续写片段',
    complete: '完整渲染',
    prefixHint: '在所选时长内接着片段创作音乐。',
    completeHint: '仅渲染输入的编码，时长由编码决定。不应用乐谱和采样设置。',
    format: '请输入 0 到 32767 的整数，用英文逗号分隔，不可留空。',
    limit: max => `最多可输入 ${max} 个编码。`,
    length: (count, seconds) => `${count} 个编码 · ${seconds} 秒`,
  },
  ja: {
    prefix: '続きを生成',
    complete: '全体を音声化',
    prefixHint: '指定した長さの範囲内でフレーズの続きを生成します。',
    completeHint: '入力したコードだけを音声化し、長さはコード数で決まります。楽譜とサンプリングの設定は適用されません。',
    format: '0～32767 の整数を半角カンマで区切り、空欄を残さず入力してください。',
    limit: max => `コード数の上限は ${max} です。`,
    length: (count, seconds) => `コード数: ${count} · ${seconds} 秒`,
  },
  ko: {
    prefix: '구간 이어서 생성',
    complete: '전체 렌더링',
    prefixHint: '선택한 길이 안에서 구간 뒤에 음악을 추가합니다.',
    completeHint: '입력한 코드만 렌더링하며 코드 수에 따라 길이가 정해집니다. 악보와 샘플링 설정은 적용되지 않습니다.',
    format: '0부터 32767까지의 정수를 빈 항목 없이 쉼표로 구분하세요.',
    limit: max => `최대 코드 수: ${max}`,
    length: (count, seconds) => `코드 ${count}개 · ${seconds}초`,
  },
  pt: {
    prefix: 'Continuar trecho',
    complete: 'Renderizar sequência completa',
    prefixHint: 'Adicionar música após o trecho dentro da duração escolhida.',
    completeHint: 'Somente os códigos informados serão reproduzidos e definirão a duração. Os ajustes de partitura e amostragem serão ignorados.',
    format: 'Insira inteiros de 0 a 32767 separados por vírgulas, sem lacunas.',
    limit: max => `Máximo de códigos: ${max}.`,
    length: (count, seconds) => `Códigos: ${count} · ${seconds} s`,
  },
  hu: {
    prefix: 'Részlet folytatása',
    complete: 'Teljes sorozat lejátszása',
    prefixHint: 'Zene hozzáadása a részlet után a kiválasztott időtartamon belül.',
    completeHint: 'Csak a megadott kódok szólalnak meg, ezek határozzák meg a hosszt. A kotta és a mintavételezés beállításai nem érvényesülnek.',
    format: 'Adjon meg 0 és 32767 közötti egész számokat vesszővel elválasztva, üres elemek nélkül.',
    limit: max => `A kódok maximális száma: ${max}.`,
    length: (count, seconds) => `Kódok száma: ${count} · ${seconds} mp`,
  },
  sl: {
    prefix: 'Nadaljuj odlomek',
    complete: 'Predvajaj celotno zaporedje',
    prefixHint: 'Dodaj glasbo za odlomkom v okviru izbranega trajanja.',
    completeHint: 'Predvajajo se samo vnesene kode, ki določajo trajanje. Nastavitve partiture in vzorčenja se ne upoštevajo.',
    format: 'Vnesite cela števila od 0 do 32767, ločena z vejicami, brez praznih mest.',
    limit: max => `Največje število kod: ${max}.`,
    length: (count, seconds) => `Število kod: ${count} · ${seconds} s`,
  },
};
