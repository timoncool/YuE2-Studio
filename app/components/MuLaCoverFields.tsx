import React, { useEffect, useState } from 'react';
import { ErrorNote } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { SoundSource, type SoundPick } from './kit/SoundSource';

export const mulaCoverTitle = (language: string) => (strings[language as keyof typeof strings] ?? strings.en).original;

const strings = {
  en: { original: 'Original song', choose: 'Choose from the library', install: 'Install resampler', installing: 'Installing resampler…', error: 'Could not install the MuLaCover resampler.', license: 'Noncommercial weights and output terms' },
  ru: { original: 'Исходная песня', choose: 'Выберите из библиотеки', install: 'Установить ресемплер', installing: 'Устанавливается ресемплер…', error: 'Не удалось установить ресемплер MuLaCover.', license: 'Условия некоммерческого использования весов и результатов' },
  zh: { original: '原曲', choose: '从资料库选择', install: '安装重采样器', installing: '正在安装重采样器…', error: '无法安装 MuLaCover 重采样器。', license: '权重和输出的非商业使用条款' },
  ja: { original: '原曲', choose: 'ライブラリから選択', install: 'リサンプラーをインストール', installing: 'リサンプラーをインストール中…', error: 'MuLaCover のリサンプラーをインストールできませんでした。', license: '重みと出力の非商用利用条件' },
  ko: { original: '원곡', choose: '라이브러리에서 선택', install: '리샘플러 설치', installing: '리샘플러 설치 중…', error: 'MuLaCover 리샘플러를 설치하지 못했습니다.', license: '가중치와 출력의 비상업적 사용 조건' },
  pt: { original: 'Canção original', choose: 'Escolha na biblioteca', install: 'Instalar reamostrador', installing: 'Instalando reamostrador…', error: 'Não foi possível instalar o reamostrador do MuLaCover.', license: 'Termos de uso não comercial dos pesos e das saídas' },
  hu: { original: 'Eredeti dal', choose: 'Válassz a könyvtárból', install: 'Újramintavételező telepítése', installing: 'Újramintavételező telepítése…', error: 'Nem sikerült telepíteni a MuLaCover újramintavételezőjét.', license: 'A súlyok és a kimenetek nem kereskedelmi felhasználási feltételei' },
  de: { original: 'Originalsong', choose: 'Aus der Bibliothek wählen', install: 'Resampler installieren', installing: 'Resampler wird installiert …', error: 'Der MuLaCover-Resampler konnte nicht installiert werden.', license: 'Nicht-kommerzielle Bedingungen für Gewichte und Ergebnisse' },
  sl: { original: 'Izvirna pesem', choose: 'Izberite iz knjižnice', install: 'Namesti prevzorčevalnik', installing: 'Nameščam prevzorčevalnik …', error: 'Prevzorčevalnika MuLaCover ni bilo mogoče namestiti.', license: 'Nekomercialni pogoji za uteži in rezultate' },
};

type Props = {
  value: string;
  onChange: (id: string, score: string) => void;
  onInstall: () => void;
  missingSoxr: boolean;
  controlClassName: string;
};

export function MuLaCoverFields({ value, onChange, onInstall, missingSoxr, controlClassName }: Props) {
  const { language } = useI18n();
  const text = strings[language];
  const [localPick, setLocalPick] = useState<SoundPick | null>(null);
  useEffect(() => {
    if (localPick && localPick.songId !== value) setLocalPick(null);
  }, [localPick, value]);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<{ detail: string; status?: number } | null>(null);

  const install = async () => {
    setError(null);
    setInstalling(true);
    try {
      const response = await fetch('/v1/music/audio-cpp/mulacover/runtime', { method: 'POST' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setError({ detail: typeof body?.error === 'string' ? body.error : response.statusText, status: response.status });
        return;
      }
      onInstall();
    } catch (error) {
      setError({ detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="space-y-2">
      <SoundSource place="mulacover" label={text.original} showLabel={false}
        value={localPick?.songId === value ? localPick : value ? { songId: value, title: '', origin: 'library' } : null}
        onChange={pick => {
          setLocalPick(pick?.origin === 'library' ? null : pick);
          const score = pick?.song?.generationParams?.abc;
          onChange(pick?.songId ?? '', typeof score === 'string' ? score : '');
        }} />
      {missingSoxr && <div>
        <button type="button" className="text-xs underline disabled:opacity-50" disabled={installing}
          onClick={() => void install()}>{installing ? text.installing : text.install}</button>
        {error && <ErrorNote text={text.error} detail={error.detail}
          reason={error.status === undefined ? undefined : { code: 'httpStatus', status: error.status }} onClose={() => setError(null)} />}
      </div>}
    </div>
  );
}
