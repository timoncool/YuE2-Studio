import React, { useState } from 'react';
import { PrimaryButton } from './kit/Buttons';
import { CatalogBadge } from './kit/Catalog';
import { FieldLabel } from './kit/FieldLabel';
import { Hint } from './kit/Hint';
import { FailureNote, failureOf, type Failure } from './kit/ErrorNote';
import { CheckCircle2, Loader2, Wand2 } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { Select } from './kit/Select';
import { formatSize } from '../services/fileSize';

/** FTW is an independent choice; the original TW button keeps its automatic quantisation. */
export const ModelPreset: React.FC<{ ftwV2Quants?: { quant: string; bytes: number }[]; ftwQuants?: { quant: string; bytes: number }[]; active?: string | null; quant?: string | null; disabled: boolean; onDone: () => void }> = ({ ftwQuants, ftwV2Quants, active, quant, disabled, onDone }) => {
  const { t, language } = useI18n();
  const tt = t as unknown as (key: string) => string;
  const [starting, setStarting] = useState('');
  const [picked, setPicked] = useState<string>();
  const variants = [
    ...(ftwQuants ?? []).map(file => ({ ...file, version: 'v1', id: 'ruach-ftw' as const })),
    ...(ftwV2Quants ?? []).map(file => ({ ...file, version: 'v2', id: 'ruach-ftw-v2' as const })),
  ].map(file => ({ ...file, value: file.version + ':' + file.quant }));
  const selected = variants.find(file => file.value === picked)
    ?? variants.find(file => file.id === active && file.quant === quant)
    ?? variants.find(file => file.quant === 'Q8_0') ?? variants[0];
  const [error, setError] = useState<Failure | null>(null);

  const use = async (id: 'ruach' | 'ruach-ftw' | 'ruach-ftw-v2') => {
    if (starting) return;
    setStarting(id);
    setError(null);
    try {
      const response = await fetch('/setup/preset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, quant: id === 'ruach' ? undefined : selected?.quant }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        setError(failureOf('modelPreset', body?.error || response.statusText, { code: 'httpStatus', status: response.status }));
        return;
      }
      onDone();
    } catch (reason) {
      setError(failureOf('modelPreset', reason));
    } finally {
      setStarting('');
    }
  };

  return (
    <div className="mt-4 rounded-lg border border-zinc-200 p-3 dark:border-white/10">
      <FieldLabel>{tt('presetRuachTitle')}</FieldLabel>
      <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{tt('presetRuachHint')}{' '}<Hint text={tt('presetRuachHintMore')} /></p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {active === 'ruach' ? (
          <CatalogBadge tone="good">
            <CheckCircle2 size={14} />{tt('presetRuachOn')}
          </CatalogBadge>
        ) : (
          <PrimaryButton onClick={() => void use('ruach')} disabled={disabled || !!starting}>
            {starting === 'ruach' ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}{tt('presetRuachUse')}
          </PrimaryButton>
        )}
      </div>
      {selected && <div className="mt-3 border-t border-zinc-200 pt-3 dark:border-white/10">
        <FieldLabel>Ruach Studio FTW 4.6B</FieldLabel>
        <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">{tt('presetFtwHint')}{' '}<Hint text={tt('presetFtwMore')} /></p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select<string> label="Ruach Studio FTW 4.6B" value={selected.value} onChange={setPicked} disabled={disabled || !!starting}
            options={variants.map(file => ({
              value: file.value, label: `${file.version} · ${file.quant} · ${formatSize(file.bytes, language)}`,
            }))} />
          {active === selected.id && quant === selected.quant ? (
            <CatalogBadge tone="good"><CheckCircle2 size={14} />{tt('presetRuachOn')}</CatalogBadge>
          ) : (
            <PrimaryButton onClick={() => void use(selected.id)} disabled={disabled || !!starting}>
              {starting === selected.id ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}{tt('presetRuachUse')}
            </PrimaryButton>
          )}
        </div>
      </div>}
      <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">{tt('presetRuachBack')}</p>
      {error && <div className="mt-2"><FailureNote compact failure={error} onClose={() => setError(null)} /></div>}
    </div>
  );
};
