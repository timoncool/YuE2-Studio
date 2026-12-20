import React, { useEffect, useRef, useState } from 'react';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import type { Song } from '../types';
import { useI18n } from '../context/I18nContext';
import { transcribe } from '../services/transcription';
import { SoundSource } from './kit/SoundSource';
import { LibrarySongPicker, useFinishedSongs } from './LibrarySongPicker';
import { FieldLabel } from './kit/FieldLabel';

export type HotStepCoverDraft = { original: string; abc: string };

const labels = {
  en: { original: 'Original song', choose: 'Choose from the library', transcribe: 'Hear melody and chords', listening: 'Transcribing…', score: 'Cover score (ABC)', install: 'Install HOT-Step and cover weights', installing: 'Installing HOT-Step…', error: 'HOT-Step installation is incomplete.', license: 'Noncommercial model and output terms' },
  ru: { original: 'Исходная песня', choose: 'Выберите из библиотеки', transcribe: 'Определить мелодию и аккорды', listening: 'Распознавание…', score: 'Партитура кавера (ABC)', install: 'Установить HOT-Step и веса для каверов', installing: 'Устанавливается HOT-Step…', error: 'Установка HOT-Step не завершена.', license: 'Условия некоммерческого использования модели и результатов' },
  zh: { original: '原曲', choose: '从资料库选择', transcribe: '识别旋律和和弦', listening: '正在识别…', score: '翻唱乐谱 (ABC)', install: '安装 HOT-Step 和翻唱权重', installing: '正在安装 HOT-Step…', error: 'HOT-Step 安装尚未完成。', license: '模型及输出的非商业使用条款' },
  ja: { original: '原曲', choose: 'ライブラリから選択', transcribe: 'メロディーとコードを採譜', listening: '採譜中…', score: 'カバー譜 (ABC)', install: 'HOT-Step とカバー用重みをインストール', installing: 'HOT-Step をインストール中…', error: 'HOT-Step のインストールが完了していません。', license: 'モデルと出力の非商用利用条件' },
  ko: { original: '원곡', choose: '라이브러리에서 선택', transcribe: '멜로디와 코드 채보', listening: '채보 중…', score: '커버 악보 (ABC)', install: 'HOT-Step과 커버 가중치 설치', installing: 'HOT-Step 설치 중…', error: 'HOT-Step 설치가 완료되지 않았습니다.', license: '모델과 출력의 비상업적 사용 조건' },
  pt: { original: 'Canção original', choose: 'Escolha na biblioteca', transcribe: 'Transcrever melodia e acordes', listening: 'Transcrevendo…', score: 'Partitura do cover (ABC)', install: 'Instalar HOT-Step e os pesos de cover', installing: 'Instalando o HOT-Step…', error: 'A instalação do HOT-Step está incompleta.', license: 'Termos de uso não comercial do modelo e das saídas' },
  hu: { original: 'Eredeti dal', choose: 'Válassz a könyvtárból', transcribe: 'Dallam és akkordok lejegyzése', listening: 'Lejegyzés…', score: 'Feldolgozás kottája (ABC)', install: 'HOT-Step és a feldolgozási súlyok telepítése', installing: 'HOT-Step telepítése…', error: 'A HOT-Step telepítése hiányos.', license: 'A modell és a kimenetek nem kereskedelmi felhasználási feltételei' },
  de: { original: 'Originalsong', choose: 'Aus der Bibliothek wählen', transcribe: 'Melodie und Akkorde heraushören', listening: 'Wird transkribiert …', score: 'Cover-Partitur (ABC)', install: 'HOT-Step und Cover-Gewichte installieren', installing: 'HOT-Step wird installiert …', error: 'Die Installation von HOT-Step ist unvollständig.', license: 'Nicht-kommerzielle Bedingungen für Modell und Ergebnisse' },
  sl: { original: 'Izvirna pesem', choose: 'Izberite iz knjižnice', transcribe: 'Prepiši melodijo in akorde po posluhu', listening: 'Prepisujem …', score: 'Notni zapis priredbe (ABC)', install: 'Namesti HOT-Step in uteži za priredbe', installing: 'Nameščam HOT-Step …', error: 'Namestitev HOT-Step ni popolna.', license: 'Nekomercialni pogoji za model in rezultate' },
};

export function HotStepCoverFields({ draft, onChange, ready, refresh, controlClassName }: {
  draft: HotStepCoverDraft; onChange: (draft: HotStepCoverDraft) => void;
  ready: boolean; refresh: () => void; controlClassName: string;
}) {
  const { language } = useI18n();
  const text = labels[language];
  const { songs: tracks } = useFinishedSongs();
  const active = useRef<AbortController | null>(null);
  const [listening, setListening] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  useEffect(() => () => active.current?.abort(), [draft.original]);

  const choose = (original: string) => {
    active.current?.abort();
    setListening(false);
    setError(null);
    const track = tracks.find(song => song.id === original);
    const savedAbc = (track?.generationParams as Song['generationParams'] & { abc?: string } | undefined)?.abc;
    onChange({ original, abc: typeof savedAbc === 'string' ? savedAbc : '' });
  };
  const hear = async () => {
    const run = new AbortController();
    active.current?.abort();
    active.current = run;
    setError(null);
    setListening(true);
    try {
      const abc = await transcribe({ songId: draft.original }, false, run.signal);
      if (!run.signal.aborted) onChange({ original: draft.original, abc });
    } catch (error) {
      if (!run.signal.aborted) setError(failureOf('scoreByEar', error));
    } finally {
      if (active.current === run) setListening(false);
    }
  };
  const install = async () => {
    setError(null);
    setInstalling(true);
    try {
      const reply = await fetch('/v1/music/native/hotstep/install', { method: 'POST' });
      if (!reply.ok) {
        const problem = await reply.json().catch(() => null);
        setError(failureOf('component', problem?.error || reply.statusText, { code: 'httpStatus', status: reply.status }));
        return;
      }
      const state = await reply.json();
      if (!state?.ready) {
        setError(failureOf('component', state?.error, { code: 'nativeRuntimeReason_invalidStart' }));
        return;
      }
      refresh();
    } catch (error) {
      setError(failureOf('component', error));
    } finally {
      setInstalling(false);
    }
  };

  return <div className="space-y-2">
    <SoundSource place="hotstep-cover" label={text.original} showLabel={false}
      value={draft.original ? { songId: draft.original, title: '', origin: 'library' } : null} onChange={pick => choose(pick?.songId ?? '')} />
    <button type="button" disabled={!draft.original || listening} className="text-xs underline disabled:opacity-50"
      onClick={() => void hear()}>{listening ? text.listening : text.transcribe}</button>
    <label className="grid">
      <FieldLabel>{text.score}</FieldLabel>
      <textarea rows={4} className={controlClassName} value={draft.abc} disabled={listening}
        onChange={event => onChange({ ...draft, abc: event.target.value })} />
    </label>
    {!ready && <button type="button" disabled={installing} className="block text-xs underline disabled:opacity-50"
      onClick={() => void install()}>{installing ? text.installing : text.install}</button>}
    {error && <FailureNote failure={error} onClose={() => setError(null)} />}
    <a className="text-xs underline" target="_blank" rel="noreferrer"
      href="https://github.com/HeartMuLa/MuLaCover/blob/e27fa7fa0da7c9817879cc6210cc5693f9327946/MODEL_LICENSE">{text.license}</a>
  </div>;
}
