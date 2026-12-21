import { useId } from 'react';
import { audioYueCodes } from '../i18n/audioYueCodes';
import type { Language } from '../i18n/translations';
import { Segments } from './kit/Segments';

type Mode = 'prefix' | 'complete';

function checkCodes(raw: string, mode: Mode, frameLimit: number, language: Language) {
  // Rust str::trim uses Unicode White_Space, which excludes BOM and includes U+0085.
  if (/^\p{White_Space}*$/u.test(raw)) return { count: 0, error: '' };
  const words = audioYueCodes[language];
  const max = mode === 'prefix' ? Math.min(frameLimit, 7500) : 7500;
  const codes = raw.split(',', max + 1);
  if (codes.length > max) return { count: 0, error: words.limit(max) };
  for (const token of codes) {
    const match = /^\p{White_Space}*(\d+)\p{White_Space}*$/u.exec(token);
    if (!match || Number(match[1]) > 32767) return { count: 0, error: words.format };
  }
  return { count: codes.length, error: '' };
}

export function audioYueCodesError(raw: string, mode: Mode, frameLimit: number, language: Language): string {
  return checkCodes(raw, mode, frameLimit, language).error;
}

export function AudioYueCodes({ language, label, value, mode, frameLimit, onChange, onMode }: {
  language: Language;
  label: string;
  value: string;
  mode: Mode;
  frameLimit: number;
  onChange: (raw: string) => void;
  onMode: (mode: Mode) => void;
}) {
  const id = useId();
  const words = audioYueCodes[language];
  const { count, error } = checkCodes(value, mode, frameLimit, language);
  return <div className="@container min-w-0 space-y-2 text-xs">
    <label htmlFor={id} className="block font-medium">{label}</label>
    <Segments<Mode> label={label} value={mode} onChange={onMode} options={[
      { value: 'prefix', label: words.prefix },
      { value: 'complete', label: words.complete },
    ]} />
    <textarea id={id} rows={3} wrap="soft" spellCheck={false} aria-label={label}
      aria-describedby={id + '-info'} aria-invalid={!!error}
      className="block w-full resize-y rounded-lg border border-zinc-300 bg-white p-2 font-mono text-zinc-900 [overflow-wrap:anywhere] dark:border-zinc-700 dark:bg-black/30 dark:text-zinc-100 aria-invalid:border-red-500"
      placeholder="0, 123, 32767" value={value} onChange={event => onChange(event.currentTarget.value)} />
    <div id={id + '-info'} className="space-y-1 text-zinc-600 dark:text-zinc-400">
      {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
      {count > 0 && <p>{words.length(count, (count / 25).toLocaleString(language))}</p>}
      <p>{mode === 'prefix' ? words.prefixHint : words.completeHint}</p>
    </div>
  </div>;
}
