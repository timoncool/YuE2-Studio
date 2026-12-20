import { useEffect, useState, type ReactNode } from 'react';
import { FailureNote, failureOf } from './kit/ErrorNote';
import { useI18n } from '../context/I18nContext';
import { rvcCodeText } from '../i18n/rvcCodes';
import { voiceReplaceStrings } from '../i18n/voiceReplace';
import { cancelRvcBurnRuntime, getRvcBurnTraining, installRvcBurnRuntime, startRvcBurnTraining, type Dataset, type RvcBurnStatus } from '../services/training';
import { poll } from '../services/poll';
import { ApiError } from '../services/rvcVoices';
import { rvcApplyStrings } from '../i18n/rvcApply';
import { Disclosure } from './kit/Disclosure';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { FIELD_CONTROL, FieldHint, FieldLabel } from './kit/FieldLabel';
import { SliderField } from './kit/SliderField';

const copy: Record<string, [string, string, string]> = {
  en: ['Add an isolated voice recording to the dataset.', 'RVC Burn requires an NVIDIA CUDA card.', 'RVC Burn components'],
  ru: ['Добавьте в датасет запись изолированного голоса.', 'Для RVC Burn нужна видеокарта NVIDIA с CUDA.', 'Компоненты RVC Burn'],
  zh: ['向数据集添加单独的人声录音。', 'RVC Burn 需要支持 CUDA 的 NVIDIA 显卡。', 'RVC Burn 组件'],
  ja: ['データセットに単独の音声録音を追加してください。', 'RVC Burn には NVIDIA CUDA GPU が必要です。', 'RVC Burn コンポーネント'],
  ko: ['데이터셋에 분리된 음성 녹음을 추가하세요.', 'RVC Burn에는 NVIDIA CUDA GPU가 필요합니다.', 'RVC Burn 구성 요소'],
  pt: ['Adicione uma gravação vocal isolada ao conjunto.', 'RVC Burn requer uma GPU NVIDIA com CUDA.', 'Componentes do RVC Burn'],
  hu: ['Adj hozzá egy elkülönített énekfelvételt a készlethez.', 'Az RVC Burn CUDA-képes NVIDIA GPU-t igényel.', 'RVC Burn-összetevők'],
  de: ['Füg dem Datensatz eine isolierte Gesangsaufnahme hinzu.', 'RVC Burn braucht eine NVIDIA-CUDA-Karte.', 'RVC-Burn-Komponenten'],
  sl: ['V podatkovni nabor dodajte izoliran posnetek vokala.', 'RVC Burn potrebuje kartico NVIDIA CUDA.', 'Komponente RVC Burn'],
};
export const rvcBurnText = (language: string) => copy[language] ?? copy.en;

/** What the server takes for a voice: 20 to 500 epochs, 200 by default. */
export const EPOCHS = { min: 20, max: 500, step: 10, initial: 200 } as const;
const BATCH_SIZE = 4;
const LEARNING_RATE = 0.0001;

const CARD = 'rounded-2xl border border-zinc-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.03]';

export function RvcBurnTraining({ dataset, busy, records, onStarted, onError }: {
  dataset: Dataset; busy: boolean;
  /** The recordings, shown between the components and the voice's name. */
  records?: ReactNode;
  onStarted: () => void; onError: (error: string) => void;
}) {
  const { t, language } = useI18n();
  const [needsAudio, needsCuda, components] = rvcBurnText(language);
  const words = voiceReplaceStrings[language];
  const [status, setStatus] = useState<RvcBurnStatus>();
  const [epochs, setEpochs] = useState<number>(EPOCHS.initial);
  const [name, setName] = useState(dataset.name);
  const [working, setWorking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [starting, setStarting] = useState(false);
  const labels = rvcApplyStrings[language] ?? rvcApplyStrings.en;
  const told = (error: unknown) => onError(error instanceof ApiError
    ? rvcCodeText(language, error.code, error.message, dataset.name) ?? error.message : String(error));
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const next = await getRvcBurnTraining();
        if (!active) return;
        setStatus(next);
        if (next.ready || next.download?.done) setInstalling(false);
        else if (next.download) setInstalling(true);
      } catch (error) {
        if (active) onError(String(error));
      }
    }
    const stop = installing ? poll(refresh, 700) : undefined;
    if (!installing) void refresh();
    return () => { active = false; stop?.(); };
  }, [installing, onError]);
  const songs = dataset.items.some(item => !item.instrumental);
  const valid = Number.isInteger(epochs) && epochs >= EPOCHS.min && epochs <= EPOCHS.max;
  async function start() {
    setWorking(true);
    try {
      await startRvcBurnTraining(dataset.id, name.trim(), { epochs, batch_size: BATCH_SIZE, learning_rate: LEARNING_RATE });
      onStarted();
    } catch (error) { told(error); }
    finally { setWorking(false); }
  }
  async function installRuntime() {
    setStarting(true);
    try {
      const { started } = await installRvcBurnRuntime();
      setInstalling(started);
      if (!started) setStatus(await getRvcBurnTraining());
    }
    catch (error) { told(error); }
    finally { setStarting(false); }
  }
  async function cancelRuntime() {
    try { setStatus(await cancelRvcBurnRuntime()); }
    catch (error) { told(error); }
  }
  const download = status?.download;
  const downloadSize = new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 })
    .format((status?.missing_bytes ?? 0) / 1_000_000);
  const needsPack = Boolean(status && !status.ready && status.installable);
  return <section className={CARD}>
    {!songs && <p role="status">{needsAudio}</p>}
    {status?.cuda === false && <p role="status">{needsCuda}</p>}
    {status && !status.ready && !status.installable && status.missing.length > 0 && <p className="break-words text-xs" role="status">
      {components} · {status.install_reason ?? status.folder}
    </p>}
    {download?.error && <FailureNote failure={failureOf('component', download.error)} />}
    {records && <div className="mt-3">{records}</div>}
    <div className="mt-3 grid gap-1 text-xs">
      <FieldLabel>{words.trainName}</FieldLabel>
      <input type="text" className={FIELD_CONTROL} value={name} maxLength={120} placeholder={dataset.name} aria-label={words.trainName}
        onChange={event => setName(event.target.value)} />
    </div>
    <div className="mt-3">
      <Disclosure title={words.trainSettings}>
        <div className="grid gap-2 pt-2">
          <SliderField label={words.trainEpochs} value={String(epochs)} fallback={EPOCHS.initial} min={EPOCHS.min} max={EPOCHS.max}
            step={EPOCHS.step} onChange={value => setEpochs(Number(value))} />
          <FieldHint>{words.trainEpochsHint}</FieldHint>
        </div>
      </Disclosure>
    </div>
    <div className="mt-4 flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-zinc-200 pt-4 dark:border-white/10">
      <p className="min-w-0 flex-1 basis-48 text-xs text-zinc-500 dark:text-zinc-400">{words.trainCloseNote}</p>
      {needsPack ? (installing ? (
        <div className="flex items-center gap-3" role="status">
          <span className="text-xs">{labels.installing}</span>
          {download && !download.done && download.total_bytes > 0 && <progress className="w-40 accent-pink-500"
            value={Math.min(download.downloaded_bytes, download.total_bytes)} max={download.total_bytes} aria-label={labels.installing} />}
          {download && !download.done && <SecondaryButton onClick={() => void cancelRuntime()}>{t('cancel')}</SecondaryButton>}
        </div>
      ) : <PrimaryButton disabled={busy || starting}
        onClick={() => void installRuntime()}>{words.trainDownload} · {downloadSize}</PrimaryButton>
      ) : <PrimaryButton disabled={busy || working || !status?.ready || !songs || !valid}
        onClick={() => void start()}>{words.trainStart}</PrimaryButton>}
    </div>
  </section>;
}
