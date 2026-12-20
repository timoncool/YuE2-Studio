import type { YueRequest } from '../types';
import { createTextStrings } from '../i18n/ruFixCreateText';
import type { Language } from '../i18n/translations';
import { Select } from './kit/Select';

export const hotStepSa3Profile = 'stable-audio-3-medium';
export const hotStepHeartmulaProfile = 'heartmula-3b-q8_0';
export type HotStepSa3Draft = NonNullable<YueRequest['hotstep_sa3']>;

const labels: Record<Language | 'sl', [string, string, string, string]> = {
  en: ['Sampler', 'Adapter', 'None', 'Adapter strength'],
  ru: ['Сэмплер', 'Адаптер', 'Без адаптера', 'Сила адаптера'],
  zh: ['采样器', '适配器', '不使用适配器', '适配器强度'],
  ja: ['サンプラー', 'アダプター', 'アダプターなし', 'アダプター強度'],
  ko: ['샘플러', '어댑터', '어댑터 없음', '어댑터 강도'],
  pt: ['Amostrador', 'Adaptador', 'Sem adaptador', 'Intensidade do adaptador'],
  hu: ['Mintavételező', 'Adaptáló', 'Nincs', 'Adaptáló erőssége'],
  de: ['Sampler', 'Adapter', 'Keiner', 'Adapter-Stärke'],
  sl: ['Vzorčevalnik', 'Adapter', 'Brez', 'Moč adapterja'],
};

export function HotStepSa3Controls({ value, onChange, adapters, control, language, hasSampler = true }: {
  value: HotStepSa3Draft;
  onChange: (value: HotStepSa3Draft) => void;
  adapters: string[];
  control: string;
  language: Language;
  hasSampler?: boolean;
}) {
  const [sampler, adapter, none, strength] = labels[language];
  const { samplerPingPong, samplerEuler } = createTextStrings[language];
  return <div className="grid grid-cols-2 gap-2">
    {hasSampler && <label className="space-y-1 text-xs">
      <span>{sampler}</span>
      <Select<string> label={sampler} inputClassName={control} value={value.sampler ?? 'pingpong'}
        onChange={next => onChange({ ...value, sampler: next === 'euler' ? 'euler' : 'pingpong' })}
        options={[{ value: 'pingpong', label: samplerPingPong }, { value: 'euler', label: samplerEuler }]} />
    </label>}
    {(adapters.length > 0 || value.adapter) && <label className="space-y-1 text-xs">
      <span>{adapter}</span>
      <Select<string> label={adapter} inputClassName={control} value={value.adapter ?? ''}
        onChange={next => onChange({ ...value, adapter: next || undefined })}
        options={[
          { value: '', label: none },
          ...(value.adapter && !adapters.includes(value.adapter) ? [{ value: value.adapter, label: value.adapter, disabled: true }] : []),
          ...adapters.map(name => ({ value: name, label: name })),
        ]} />
    </label>}
    {value.adapter && <label className="space-y-1 text-xs">
      <span>{strength}</span>
      <input type="number" className={control} value={value.adapter_scale ?? 1} min={0} max={2} step={0.05}
        onChange={event => onChange({ ...value, adapter_scale: event.target.value === '' ? undefined : event.target.valueAsNumber })} />
    </label>}
  </div>;
}
