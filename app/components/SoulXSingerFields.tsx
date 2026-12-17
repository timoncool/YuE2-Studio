import React, { useRef, useState } from 'react';
import { FieldError } from './kit/FieldLabel';
import { FileJson } from 'lucide-react';
import { CatalogSegments } from './kit/Catalog';
import { SecondaryButton } from './kit/Buttons';
import { FieldLabel } from './kit/FieldLabel';
import { formCardStrings } from '../i18n/formCards';
import { useI18n } from '../context/I18nContext';
import { SoundSource } from './kit/SoundSource';
import { LibrarySongPicker } from './LibrarySongPicker';

export type SoulXInputs = {
  reference_song_id: string;
  source_song_id?: string;
  reference_metadata?: string;
  target_metadata?: string;
  control?: 'score' | 'melody';
};

const strings = {
  en: ['Voice reference', 'Source vocals', 'Choose from the library', 'Reference metadata JSON', 'Target metadata JSON', 'Melody control', 'Notes', 'Pitch contour', 'Use an aligned vocals JSON file up to 256 KiB.', 'JSON attached', 'Choose the reference and supply the inputs for this mode.', 'Use aligned phonemes and notes in both JSON files. Pitch contour mode also needs F0 samples at 50 Hz.'],
  ru: ['Образец голоса', 'Исходный вокал', 'Выберите из библиотеки', 'Разметка образца JSON', 'Целевая разметка JSON', 'Управление мелодией', 'Ноты', 'Контур высоты тона', 'Загрузите JSON с разметкой вокала размером до 256 КиБ.', 'JSON прикреплён', 'Выберите образец голоса и укажите входные данные для этого режима.', 'В обоих JSON нужны синхронизированные фонемы и ноты. Для контура высоты тона также нужны отсчёты F0 с частотой 50 Гц.'],
  zh: ['嗓音参考', '原始人声', '从资料库选择', '参考音频标注 JSON', '目标音频标注 JSON', '旋律控制', '音符', '音高轮廓', '请上传不超过 256 KiB 的对齐演唱标注 JSON。', '已添加 JSON', '请选择嗓音参考并提供此模式的输入。', '两个 JSON 都需要对齐的音素和音符。音高轮廓模式还需要 50 Hz 的 F0 采样。'],
  ja: ['声の参照音源', '元のボーカル', 'ライブラリから選択', '参照音源のメタデータ JSON', '対象のメタデータ JSON', 'メロディー制御', '音符', 'ピッチ輪郭', '256 KiB 以下の歌唱アラインメント JSON を指定してください。', 'JSON を添付済み', '参照音源を選択し、このモードに必要な入力を指定してください。', '両方の JSON に位置合わせ済みの音素と音符が必要です。ピッチ輪郭モードには 50 Hz の F0 サンプルも必要です。'],
  ko: ['음성 참조', '원본 보컬', '라이브러리에서 선택', '참조 메타데이터 JSON', '대상 메타데이터 JSON', '멜로디 제어', '음표', '음높이 윤곽', '256 KiB 이하의 정렬된 보컬 JSON 파일을 선택하세요.', 'JSON 첨부됨', '음성 참조를 선택하고 이 모드에 필요한 입력을 제공하세요.', '두 JSON 파일 모두 정렬된 음소와 음표가 필요합니다. 음높이 윤곽 모드에는 50Hz F0 샘플도 필요합니다.'],
  pt: ['Referência de voz', 'Voz original', 'Escolha na biblioteca', 'JSON de referência', 'JSON de destino', 'Controle de melodia', 'Notas', 'Contorno de altura', 'Use um JSON de vocais alinhados de até 256 KiB.', 'JSON anexado', 'Escolha a referência e forneça as entradas para este modo.', 'Use fonemas e notas alinhados nos dois arquivos JSON. O modo de contorno também precisa de amostras de F0 a 50 Hz.'],
  hu: ['Hangreferencia', 'Eredeti hang', 'Válassz a könyvtárból', 'Referencia-JSON', 'Cél-JSON', 'Dallam vezérlése', 'Hangjegyek', 'Hangmagasság-görbe', 'Legfeljebb 256 KiB-os, illesztett éneket tartalmazó JSON-t használj.', 'JSON csatolva', 'Válaszd ki a referenciát, és add meg az ehhez a módhoz szükséges bemenetet.', 'Mindkét JSON-ban használj illesztett fonémákat és hangjegyeket. A hangmagasság-görbéhez 50 Hz-es F0-minták is kellenek.'],
  de: ['Stimmreferenz', 'Quellgesang', 'Aus der Bibliothek wählen', 'Referenz-Metadaten (JSON)', 'Ziel-Metadaten (JSON)', 'Melodiesteuerung', 'Noten', 'Tonhöhenverlauf', 'Verwende eine JSON-Datei mit ausgerichtetem Gesang bis 256 KiB.', 'JSON angehängt', 'Wähle die Referenz und gib die Eingaben für diesen Modus an.', 'Verwende in beiden JSON-Dateien ausgerichtete Phoneme und Noten. Der Modus „Tonhöhenverlauf“ braucht zusätzlich F0-Werte mit 50 Hz.'],
  sl: ['Referenca glasu', 'Izvorni vokal', 'Izberite iz knjižnice', 'Metapodatki reference (JSON)', 'Ciljni metapodatki (JSON)', 'Nadzor melodije', 'Note', 'Potek višine tona', 'Uporabite datoteko JSON s poravnanim petjem do 256 KiB.', 'JSON priložen', 'Izberite referenco in podajte vhode za ta način.', 'V obeh datotekah JSON uporabite poravnane foneme in note. Način „Potek višine tona“ potrebuje še vrednosti F0 pri 50 Hz.'],
} as const;

export function soulxRequired(language: keyof typeof strings) {
  return strings[language][10];
}

type Props = {
  conversion: boolean;
  value: SoulXInputs;
  onChange: React.Dispatch<React.SetStateAction<SoulXInputs>>;
  controlClassName: string;
};

export function SoulXSingerFields({ conversion, value, onChange, controlClassName }: Props) {
  const { language } = useI18n();
  const [referenceLabel, sourceLabel, choose, refJson, targetJson, control, score, melody, format, attached, , explanation] = strings[language];
  const [invalid, setInvalid] = useState<Partial<Record<'reference_metadata' | 'target_metadata', boolean>>>({});

  function recording(label: string, field: 'reference_song_id' | 'source_song_id') {
    return <SoundSource place={`soulx-${field}`} label={label} defaultSource={field === 'reference_song_id' ? 'mic' : 'library'}
      value={value[field] ? { songId: value[field] ?? '', title: '', origin: 'library' } : null}
      onChange={pick => onChange(current => ({ ...current, [field]: pick?.songId ?? '' }))} />;
  }

  const files = useRef<Partial<Record<'reference_metadata' | 'target_metadata', HTMLInputElement | null>>>({});
  function metadata(label: string, field: 'reference_metadata' | 'target_metadata') {
    return <div className="grid">
      <FieldLabel hidden>{label}</FieldLabel>
      <SecondaryButton className="justify-start" aria-label={`${label}: ${value[field] ? attached : formCardStrings[language].chooseJson}`} onClick={() => files.current[field]?.click()}>
        <FileJson size={14} aria-hidden />{value[field] ? attached : formCardStrings[language].chooseJson}
      </SecondaryButton>
      <input ref={input => { files.current[field] = input; }} type="file" accept=".json,application/json" className="hidden" aria-label={label}
        onChange={async event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          try {
            if (file.size > 256 * 1024) throw new Error();
            const text = await file.text();
            const parsed: unknown = JSON.parse(text);
            if (!Array.isArray(parsed) || !parsed.length || parsed.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error();
            setInvalid(current => ({ ...current, [field]: false }));
            onChange(current => ({ ...current, [field]: text }));
          } catch {
            setInvalid(current => ({ ...current, [field]: true }));
            onChange(current => ({ ...current, [field]: undefined }));
          }
        }} />
      {invalid[field] && <FieldError>{format}</FieldError>}
    </div>;
  }

  return <div className="grid gap-3">
    {recording(referenceLabel, 'reference_song_id')}
    {conversion ? recording(sourceLabel, 'source_song_id') : <>
      <div className="grid content-start">
        <FieldLabel hidden>{control}</FieldLabel>
        <CatalogSegments fill label={control} value={value.control ?? 'score'}
          options={[{ value: 'score', label: score }, { value: 'melody', label: melody }]}
          onChange={mode => onChange(current => ({ ...current, control: mode }))} />
      </div>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{explanation}</p>
      {metadata(refJson, 'reference_metadata')}
      {metadata(targetJson, 'target_metadata')}
    </>}
  </div>;
}
