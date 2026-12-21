import React, { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useI18n } from '../context/I18nContext';
import { updateItem, type Dataset, type DatasetItem } from '../services/training';

const labels = {
  en: ['Tempo', 'Language', 'Time signature', 'Key', 'ABC score', 'Save', 'Check the highlighted fields'],
  ru: ['Темп', 'Язык', 'Размер', 'Тональность', 'Партитура ABC', 'Сохранить', 'Проверьте выделенные поля'],
  zh: ['速度', '语言', '拍号', '调性', 'ABC 乐谱', '保存', '请检查标记的字段'],
  ja: ['テンポ', '言語', '拍子', '調性', 'ABC 楽譜', '保存', '強調表示された項目を確認してください'],
  ko: ['템포', '언어', '박자', '조성', 'ABC 악보', '저장', '표시된 항목을 확인하세요'],
  de: ['Tempo', 'Sprache', 'Taktart', 'Tonart', 'ABC-Notation', 'Speichern', 'Markierte Felder prüfen'],
  pt: ['Andamento', 'Idioma', 'Compasso', 'Tonalidade', 'Partitura ABC', 'Salvar', 'Verifique os campos destacados'],
  hu: ['Tempó', 'Nyelv', 'Ütemmutató', 'Hangnem', 'ABC-kotta', 'Mentés', 'Ellenőrizze a kiemelt mezőket'],
  sl: ['Tempo', 'Jezik', 'Taktovski način', 'Tonaliteta', 'Notni zapis ABC', 'Shrani', 'Preverite označena polja'],
};

type Fields = Record<keyof NonNullable<DatasetItem['flash_meta']>, string>;
const encoder = new TextEncoder();
const MAX_U32 = 4294967295;

// SongEditor is keyed by recording. The PATCH outlives that editor, not the recording.
const pending = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function markSaving(key: string, busy: boolean) {
  if (busy) pending.add(key);
  else pending.delete(key);
  for (const listener of listeners) listener();
}

function invalidFields(values: Fields) {
  const { bpm, language, timesignature, keyscale, abc } = values;
  const meter = /^ *[2346] *(?:\/ *([0-9]+) *)?$/.exec(timesignature);
  return {
    bpm: bpm !== '' && (!/^[0-9]+$/.test(bpm) || Number(bpm) < 1 || Number(bpm) > MAX_U32),
    language: language !== '' && !/^[a-zA-Z]{2,3}$/.test(language),
    timesignature: timesignature !== '' && (timesignature.length > 12 || !meter ||
      (meter[1] !== undefined && (Number(meter[1]) < 1 || Number(meter[1]) > MAX_U32))),
    keyscale: keyscale !== '' && (encoder.encode(keyscale).length > 40 || !/^ *[A-G][#b♯♭]? *(major|minor) *$/i.test(keyscale)),
    abc: encoder.encode(abc).length > 65536 || /<\||<\/?abc>|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/i.test(abc),
  };
}

interface Props {
  datasetId: string;
  item: DatasetItem;
  disabled: boolean;
  label: string;
  control: string;
  outline: string;
  onChanged: (dataset: Dataset) => void;
  onRefresh: () => void | Promise<void>;
  onError: (message: string) => void;
}

export function FlashRecordingMeta({ datasetId, item, disabled, label, control, outline, onChanged, onRefresh, onError }: Props) {
  const { language } = useI18n();
  const [tempo, lang, meter, key, score, saveLabel, check] = labels[language];
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const saveKey = JSON.stringify([datasetId, item.id]);
  const saving = useSyncExternalStore(subscribe, () => pending.has(saveKey));
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // PATCH replaces the block; untouched fields must follow preparation refreshes.
  const meta = item.flash_meta;
  const values: Fields = {
    bpm: String(meta?.bpm ?? ''), language: meta?.language ?? '', timesignature: meta?.timesignature ?? '',
    keyscale: meta?.keyscale ?? '', abc: meta?.abc ?? '', ...draft,
  };
  const invalid = invalidFields(values);
  const hasError = Object.values(invalid).some(Boolean);
  const canSave = !disabled && !saving && !hasError && Object.keys(draft).length > 0;

  async function save() {
    if (!canSave || pending.has(saveKey)) return;
    markSaving(saveKey, true);
    try {
      const dataset = await updateItem(datasetId, item.id, {
        flash_meta: { ...values, bpm: values.bpm === '' ? null : Number(values.bpm) },
      });
      if (!mounted.current) {
        await onRefresh();
        return;
      }
      setDraft({});
      onChanged(dataset);
    } catch (error) {
      if (mounted.current) onError(error instanceof Error ? error.message : String(error));
    } finally {
      markSaving(saveKey, false);
    }
  }

  const inputs = [
    ['bpm', tempo + ' (BPM)', '1–4294967295'],
    ['language', lang, 'ISO 639-1/2 · ru, en'],
    ['timesignature', meter, '2, 3, 4, 6 · 4/4'],
    ['keyscale', key, 'C major, F# minor'],
  ] as const;
  const field = (name: keyof Fields) => ({
    name, value: values[name], disabled: disabled || saving,
    'aria-invalid': invalid[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      setDraft(previous => ({ ...previous, [name]: value }));
    },
  });
  const inputClass = control + ' mt-1 min-w-0 w-full aria-invalid:ring-2 aria-invalid:ring-red-500';
  return (
    <details className="min-w-0 text-xs text-zinc-700 dark:text-zinc-200">
      <summary className="cursor-pointer rounded font-semibold focus-visible:ring-2 focus-visible:ring-pink-500">
        ACE Flash{meta?.bpm != null && ' · ' + meta.bpm + ' BPM'}
      </summary>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {inputs.map(([name, title, example]) => (
          <label key={name} className="min-w-0">
            <span className={label}>{title}</span>
            <input {...field(name)} inputMode={name === 'bpm' ? 'numeric' : 'text'} placeholder={example} className={inputClass} />
            {invalid[name] && <span className="break-words">{example}</span>}
          </label>
        ))}
        <label className="min-w-0 sm:col-span-2">
          <span className={label}>{score}</span>
          <textarea {...field('abc')} rows={5} spellCheck={false} className={inputClass + ' font-mono text-xs'} />
        </label>
      </div>
      {hasError && <p role="alert" className="mt-2 text-red-600 dark:text-red-300">{check}</p>}
      <button type="button" disabled={!canSave} onClick={save} className={outline + ' mt-2'}>{saveLabel}</button>
    </details>
  );
}
