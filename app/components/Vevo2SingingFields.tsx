import React, { useState } from 'react';
import { ErrorNote } from './kit/ErrorNote';
import { apiUrl } from '../services/apiBase';
import { useI18n } from '../context/I18nContext';
import { SoundSource } from './kit/SoundSource';
import { LibrarySongPicker, useFinishedSongs } from './LibrarySongPicker';
import { FieldLabel } from './kit/FieldLabel';
import { SecondaryButton } from './kit/Buttons';
import { FolderOpen } from 'lucide-react';

export type Vevo2References = { voice_song_id: string; melody_song_id?: string };

const lengthAdvice = {
  en: 'Try a short excerpt first. Vevo2 generates step by step, so a full song can take hours.',
  ru: 'Начните с короткого фрагмента. Vevo2 генерирует пошагово, поэтому на целую песню могут уйти часы.',
  zh: '建议先试一小段。Vevo2 逐步生成，整首歌可能需要数小时。',
  ja: 'まず短い区間でお試しください。Vevo2 は順に生成するため、曲全体では数時間かかる場合があります。',
  ko: '먼저 짧은 구간으로 시도하세요. Vevo2는 단계별로 생성하므로 곡 전체는 몇 시간이 걸릴 수 있습니다.',
  pt: 'Comece com um trecho curto. O Vevo2 gera passo a passo e uma música inteira pode levar horas.',
  hu: 'Először próbálj ki egy rövid részletet. A Vevo2 lépésenként generál, így egy teljes dal órákig is eltarthat.',
  de: 'Teste zuerst einen kurzen Ausschnitt. Vevo2 erzeugt die Musik schrittweise. Ein ganzer Song kann Stunden dauern.',
  sl: 'Najprej preizkusite kratek izsek. Vevo2 glasbo ustvarja postopoma. Cela pesem lahko traja več ur.',
};

export const vevo2SingingStrings = {
  en: { voice: 'Voice reference', melody: 'Melody reference (optional)', choose: 'Choose from the library', none: 'No melody reference', empty: 'Import a voice recording into the library.', required: 'Enter text to sing and choose a voice reference.' },
  ru: { voice: 'Образец голоса', melody: 'Образец мелодии (необязательно)', choose: 'Выберите из библиотеки', none: 'Без образца мелодии', empty: 'Добавьте запись голоса в библиотеку.', required: 'Введите текст для пения и выберите образец голоса.' },
  zh: { voice: '嗓音参考', melody: '旋律参考（可选）', choose: '从资料库选择', none: '无旋律参考', empty: '请将一段人声录音导入资料库。', required: '请输入演唱文本并选择嗓音参考。' },
  ja: { voice: '声の参照音源', melody: 'メロディーの参照音源（任意）', choose: 'ライブラリから選択', none: 'メロディーの参照なし', empty: '声の録音をライブラリにインポートしてください。', required: '歌うテキストを入力して声の参照音源を選択してください。' },
  ko: { voice: '음성 참조', melody: '멜로디 참조(선택)', choose: '라이브러리에서 선택', none: '멜로디 참조 없음', empty: '음성 녹음을 라이브러리로 가져오세요.', required: '노래할 텍스트를 입력하고 음성 참조를 선택하세요.' },
  pt: { voice: 'Referência de voz', melody: 'Referência de melodia (opcional)', choose: 'Escolha na biblioteca', none: 'Sem referência de melodia', empty: 'Importe uma gravação de voz para a biblioteca.', required: 'Digite o texto para cantar e selecione uma referência de voz.' },
  hu: { voice: 'Hangreferencia', melody: 'Dallamreferencia (választható)', choose: 'Válassz a könyvtárból', none: 'Nincs dallamreferencia', empty: 'Importálj egy hangfelvételt a könyvtárba.', required: 'Írd be az eléneklendő szöveget, és válassz hangreferenciát.' },
  de: { voice: 'Stimmreferenz', melody: 'Melodiereferenz (optional)', choose: 'Aus der Bibliothek wählen', none: 'Keine Melodiereferenz', empty: 'Importiere eine Gesangsaufnahme in die Bibliothek.', required: 'Gib einen zu singenden Text ein und wähle eine Stimmreferenz.' },
  sl: { voice: 'Referenca glasu', melody: 'Referenca melodije (neobvezno)', choose: 'Izberite iz knjižnice', none: 'Brez reference melodije', empty: 'V knjižnico uvozite posnetek vokala.', required: 'Vnesite besedilo za petje in izberite referenco glasu.' },
};

const modelStrings = {
  en: { folder: 'Weights folder', set: 'Choose folder', reset: 'Use the Studio folder', terms: 'Original model terms', have: 'Already have the weights?', failure: 'Could not save the Vevo2 folder.' },
  ru: { folder: 'Папка с весами', set: 'Указать папку', reset: 'Вернуть папку Studio', terms: 'Условия автора модели', have: 'Веса уже скачаны?', failure: 'Не удалось сохранить папку Vevo2.' },
  zh: { folder: '权重文件夹', set: '选择文件夹', reset: '使用 Studio 文件夹', terms: '原始模型使用条款', have: '已有权重？', failure: '无法保存 Vevo2 文件夹。' },
  ja: { folder: '重みのフォルダー', set: 'フォルダーを選ぶ', reset: 'Studio のフォルダーを使う', terms: '元のモデルの利用条件', have: '重みをお持ちですか？', failure: 'Vevo2 フォルダーを保存できませんでした。' },
  ko: { folder: '가중치 폴더', set: '폴더 선택', reset: 'Studio 폴더 사용', terms: '원본 모델 이용 조건', have: '가중치가 이미 있나요?', failure: 'Vevo2 폴더를 저장하지 못했습니다.' },
  pt: { folder: 'Pasta dos pesos', set: 'Escolher pasta', reset: 'Usar a pasta do Studio', terms: 'Termos do modelo original', have: 'Já tem os pesos?', failure: 'Não foi possível salvar a pasta do Vevo2.' },
  hu: { folder: 'Súlyok mappája', set: 'Mappa kiválasztása', reset: 'A stúdió mappájának használata', terms: 'Az eredeti modell feltételei', have: 'Már megvannak a súlyok?', failure: 'Nem sikerült menteni a Vevo2 mappáját.' },
  de: { folder: 'Gewichtsordner', set: 'Ordner wählen', reset: 'Studio-Ordner verwenden', terms: 'Bedingungen des Originalmodells', have: 'Hast du die Gewichte schon?', failure: 'Der Vevo2-Ordner konnte nicht gespeichert werden.' },
  sl: { folder: 'Mapa uteži', set: 'Izberite mapo', reset: 'Uporabi mapo studia', terms: 'Pogoji izvirnega modela', have: 'Ali uteži že imate?', failure: 'Mape Vevo2 ni bilo mogoče shraniti.' },
};

export function Vevo2ModelDirectory({ directory, licenseUrl, onChanged }: {
  directory: string;
  licenseUrl?: string;
  onChanged: () => void;
}) {
  const { language } = useI18n();
  const strings = modelStrings[language];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ detail: string; status?: number } | null>(null);
  async function save(pick: boolean) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(apiUrl('/v1/music/audio-cpp/vevo2/model-directory'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ directory: null, pick }),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        setError({ detail: problem?.error || response.statusText, status: response.status });
        return;
      }
      onChanged();
    } catch (problem) {
      setError({ detail: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    {licenseUrl && <a href={licenseUrl} target="_blank" rel="noreferrer" className="block text-xs underline">{strings.terms}</a>}
    {directory ? <div className="grid gap-1 text-xs">
      <FieldLabel>{strings.folder}</FieldLabel>
      <p className="break-all font-mono text-zinc-700 dark:text-zinc-200">{directory}</p>
      <div className="flex flex-wrap items-center gap-3">
        <SecondaryButton disabled={busy} onClick={() => void save(true)}><FolderOpen size={14} aria-hidden />{strings.set}</SecondaryButton>
        <button type="button" className="underline disabled:opacity-50" disabled={busy} onClick={() => void save(false)}>{strings.reset}</button>
      </div>
    </div> : <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-300">
      <span>{strings.have}</span>
      <SecondaryButton disabled={busy} onClick={() => void save(true)}><FolderOpen size={14} aria-hidden />{strings.set}</SecondaryButton>
    </div>}
    {error && <ErrorNote compact text={strings.failure} detail={error.detail}
      reason={error.status === undefined ? undefined : { code: 'httpStatus', status: error.status }} onClose={() => setError(null)} />}
    </>
  );
}

type Props = {
  value: Vevo2References;
  onChange: (value: Vevo2References) => void;
  controlClassName: string;
};

export function Vevo2SingingFields({ value, onChange, controlClassName }: Props) {
  const { language } = useI18n();
  const strings = vevo2SingingStrings[language];
  const { songs } = useFinishedSongs();
  const melody = songs.find(song => song.id === value.melody_song_id);

  return (
    <div className="grid gap-3">
      <SoundSource place="vevo2-voice" label={strings.voice} defaultSource="mic"
        value={value.voice_song_id ? { songId: value.voice_song_id, title: '', origin: 'library' } : null}
        onChange={pick => onChange({ ...value, voice_song_id: pick?.songId ?? '' })} />
      <SoundSource place="vevo2-melody" label={strings.melody} none={strings.none}
        value={value.melody_song_id ? { songId: value.melody_song_id, title: '', origin: 'library' } : null}
        onChange={pick => onChange({ ...value, melody_song_id: pick?.songId || undefined })} />
      <p role="status" className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">
        {melody?.duration && <strong>{strings.melody}: {melody.duration}. </strong>}
        {lengthAdvice[language]}
      </p>
    </div>
  );
}
