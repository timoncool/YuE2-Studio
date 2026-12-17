import React, { useEffect, useRef, useState } from 'react';
import { Headphones, Loader2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useAssistantStatus } from '../services/studioQueries';
import { streamWritingAssistant } from '../services/writingAssistant';
import { PrimaryButton, SecondaryButton } from './kit/Buttons';
import { Dialog } from './kit/Dialog';
import { ErrorNote } from './kit/ErrorNote';
import { FIELD_CONTROL } from './kit/FieldLabel';
import { openAssistantSetup, StyleAssistantButton, StylePromptField } from './StylePromptField';

const STYLE_EXAMPLE = 'English, upbeat synth-pop, bright female vocals, shimmering synths, punchy drums, catchy chorus, 112 BPM';

const words = {
  en: ['Compare checkpoints', 'Compare', 'Enter a musical style. The base model and each checkpoint get the same style and seed, 35 seconds per take.'],
  de: ['Checkpoints vergleichen', 'Vergleichen', 'Gib einen Musikstil ein. Das Basismodell und alle Checkpoints verwenden denselben Stil und Seed, mit 35 Sekunden pro Aufnahme.'],
  ru: ['Сравнение чекпойнтов', 'Сравнить', 'Укажите музыкальный стиль. Базовая модель и все чекпойнты используют один стиль и один seed, по 35 секунд на дубль.'],
  pt: ['Comparar checkpoints', 'Comparar', 'Digite um estilo musical. O modelo base e cada checkpoint usam o mesmo estilo e a mesma semente, com 35 segundos por tomada.'],
  ja: ['チェックポイントを比較', '比較', '音楽スタイルを入力します。ベースモデルと各チェックポイントに同じスタイルとシードを使用し、各テイクは35秒です。'],
  ko: ['체크포인트 비교', '비교', '음악 스타일을 입력하세요. 기본 모델과 모든 체크포인트에 같은 스타일과 시드를 적용하며, 테이크당 35초입니다.'],
  zh: ['比较检查点', '比较', '请输入音乐风格。基础模型和所有检查点使用相同的风格和随机种子，每个版本为 35 秒。'],
  hu: ['Ellenőrzőpontok összehasonlítása', 'Összehasonlítás', 'Adj meg egy zenei stílust. Az alapmodell és minden ellenőrzőpont ugyanazt a stílust és véletlenmagot kapja, felvételenként 35 másodpercre.'],
} as const;

export function CheckpointCompareDialog({ onClose, onCompare }: {
  onClose: () => void;
  onCompare: (style: string) => Promise<void>;
}) {
  const { t, language } = useI18n();
  const [title, compare, hint] = words[language];
  const [style, setStyle] = useState('');
  const [working, setWorking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  const request = useRef<AbortController | null>(null);
  const submission = useRef(false);
  const status = useAssistantStatus<{ available?: boolean }>();
  const ready = !status.isError && status.data?.available === true;
  const prompt = style.trim();
  const valid = prompt.length > 0 && [...prompt].length <= 2000;

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    return () => request.current?.abort();
  }, []);

  const close = () => {
    if (submission.current) return;
    request.current?.abort();
    request.current = null;
    onClose();
  };

  const improve = async () => {
    if (!ready || !valid || request.current || submission.current) return;
    const run = new AbortController();
    request.current = run;
    setWorking(true);
    setError('');
    try {
      // Only the typed style is sent. No training metadata, lyrics or audio.
      const draft = await streamWritingAssistant(JSON.stringify({
        target: 'style', style: prompt, duration_seconds: 35, locale: language,
      }), run.signal);
      if (request.current !== run) return;
      if (typeof draft?.style === 'string' && draft.style.trim()) setStyle(draft.style.trim());
      else setError(t('assistantNoAnswer'));
    } catch (reason) {
      if (request.current === run && !run.signal.aborted) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      if (request.current === run) {
        request.current = null;
        setWorking(false);
      }
    }
  };

  const start = async () => {
    if (!valid || request.current || submission.current) return;
    submission.current = true;
    setSubmitting(true);
    setError('');
    try {
      await onCompare(prompt);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      submission.current = false;
      setSubmitting(false);
    }
  };

  return <Dialog title={<><Headphones size={17} aria-hidden />{title}</>} closeLabel={t('close')} onClose={close}>
    <form className="space-y-3 overflow-y-auto p-5" onSubmit={event => {
      event.preventDefault();
      void start();
    }}>
      <p className="text-xs text-zinc-500 dark:text-zinc-400">{hint}</p>
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1 space-y-1">
          <span className="block text-xs font-semibold">{t('trainingStyle')}</span>
          <StylePromptField inputRef={field} value={style} onChange={event => setStyle(event.target.value)} placeholder={STYLE_EXAMPLE}
            readOnly={working || submitting} className={`${FIELD_CONTROL} resize-none overflow-y-auto leading-5`} />
        </label>
        <StyleAssistantButton ready={ready} working={working}
          disabled={status.isPending || working || submitting || (ready && !valid)}
          onAssist={() => void improve()} onSetup={() => { close(); openAssistantSetup(); }}
          className="rounded-lg border border-zinc-200 p-2 text-zinc-500 hover:border-pink-400 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10" />
      </div>
      {[...prompt].length > 2000 && <p className="text-right text-xs text-rose-600" aria-live="polite">{[...prompt].length} / 2000</p>}
      {error && <ErrorNote compact text={error} />}
      <div className="flex justify-end gap-2">
        <SecondaryButton onClick={close} disabled={submitting}>{t('cancel')}</SecondaryButton>
        <PrimaryButton type="submit" disabled={!valid || working || submitting}>
          {submitting && <Loader2 size={14} className="animate-spin" aria-hidden />}
          {compare}
        </PrimaryButton>
      </div>
    </form>
  </Dialog>;
}
