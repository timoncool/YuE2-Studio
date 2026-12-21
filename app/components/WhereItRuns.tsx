import type { FC } from 'react';
import { useI18n } from '../context/I18nContext';
import type { TranslationKey } from '../i18n/translations';
import { Disclosure } from './kit/Disclosure';
import { FailureNote, type Failure } from './kit/ErrorNote';
import { Notice } from './kit/Notice';

/** How a part of the studio computes on a kind of machine. */
type Path = 'cuda' | 'vulkan' | 'cpu' | 'none';

/**
 * What runs where in this studio, as the code decides it: the engine walks
 * CUDA, Vulkan and the processor, and so does transcribe.cpp; the ONNX tempo model runs on the processor;
 * the rest has a CUDA build and a processor one.
 */
export const WHERE_IT_RUNS: { part: TranslationKey; name: string; nvidia: Path; other: Path; none: Path }[] = [
  { part: 'hubPartSongs', name: 'yue2.cpp', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartTraining', name: 'HOT-Step', nvidia: 'cuda', other: 'none', none: 'none' },
  { part: 'hubPartListen', name: 'MOSS-Music', nvidia: 'cuda', other: 'cpu', none: 'cpu' },
  { part: 'hubPartTempo', name: 'Beat This!', nvidia: 'cpu', other: 'cpu', none: 'cpu' },
  { part: 'hubPartStems', name: 'HT-Demucs', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartStems', name: 'Mel-Band RoFormer', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartStems', name: 'DeFormer S', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartStems', name: 'DeFormer M', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartStems', name: 'BS-RoFormer-SW', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'restoreTitle', name: 'Apollo', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartKaraoke', name: 'Parakeet', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartKaraoke', name: 'CrisperWhisper', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartAssistant', name: 'llama.cpp', nvidia: 'cuda', other: 'vulkan', none: 'cpu' },
  { part: 'hubPartMidi', name: 'MuScriptor', nvidia: 'cuda', other: 'cpu', none: 'cpu' },
];

export const WhereItRuns: FC<{ trainingVram: number | null; failure?: Failure }> = ({ trainingVram, failure }) => {
  const { t } = useI18n();
  const columns = [
    { key: 'nvidia', label: t('hubColNvidia') },
    { key: 'other', label: t('hubColOther') },
    { key: 'none', label: t('hubColNone') },
  ] as const;
  const cell = (path: Path) =>
    path === 'cpu' ? t('hubOnCpu') : path === 'none' ? t('hubNotHere') : path === 'cuda' ? 'CUDA' : 'Vulkan';
  const tone = (path: Path) => (path === 'none' ? 'text-zinc-400 dark:text-zinc-500' : path === 'cpu' ? 'text-zinc-600 dark:text-zinc-300' : 'font-semibold text-zinc-900 dark:text-white');
  return (
    <Disclosure title={t('hubRunsTitle')}>
      <div className="space-y-2">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t('hubRunsHint')}</p>
        <div className="@container min-w-0 overflow-x-auto">
          <table role="table" className="w-full text-left text-xs @max-[440px]:block @max-[440px]:wrap-anywhere">
            <thead role="rowgroup" className="@max-[440px]:sr-only">
              <tr role="row" className="text-[11px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                <th scope="col" className="py-1 pr-2 font-semibold">{t('hubColPart')}</th>
                {columns.map(({ key, label }) => (
                  <th key={key} scope="col" className="py-1 pr-2 font-semibold last:pr-0">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup" className="divide-y divide-zinc-100 dark:divide-white/5 @max-[440px]:block">
              {WHERE_IT_RUNS.map((row) => (
                <tr key={row.name} role="row" className="@max-[440px]:block @max-[440px]:pb-1.5">
                  <th scope="row" role="rowheader" className="py-1.5 pr-2 text-left font-normal text-zinc-800 dark:text-zinc-100 @max-[440px]:block @max-[440px]:pr-0">
                    {t(row.part)} <span className="text-zinc-500 dark:text-zinc-400 @min-[440px]:whitespace-nowrap">· {row.name}</span>
                  </th>
                  {columns.map(({ key, label }) => (
                    <td key={key} role="cell" className="py-1.5 pr-2 last:pr-0 @max-[440px]:flex @max-[440px]:flex-wrap @max-[440px]:justify-between @max-[440px]:gap-x-2 @max-[440px]:p-0">
                      <span aria-hidden="true" className="hidden text-zinc-500 dark:text-zinc-400 @max-[440px]:inline">{label}</span>
                      <span className={tone(row[key])}>{cell(row[key])}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Notice role={null} text={t('hubRunsExperimental')} />
        {failure && <FailureNote compact failure={failure} />}
        {trainingVram !== null && <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('hubRunsTraining').replace('{vram}', String(trainingVram))}</p>}
        <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('hubRunsStems')}</p>
        <p className="text-xs leading-5 text-zinc-500 dark:text-zinc-400">{t('hubRunsAuto')}</p>
      </div>
    </Disclosure>
  );
};
