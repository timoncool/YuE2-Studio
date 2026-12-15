import React, { useId, useState, type CSSProperties } from 'react';
import { useI18n } from '../context/I18nContext';
import { soundWords } from '../i18n/soundAnalysis';
import { soundComparisonWords } from '../i18n/soundComparisonPlot';
import type { Language } from '../i18n/translations';
import type { Report } from './SoundAnalysis';

type ComparisonRow = { id: string; title: string; report: Report };
type Series = ComparisonRow & { paint: CSSProperties };
type Words = (typeof soundComparisonWords)[Language];
type Metric = {
  label: (words: Words, sound: (typeof soundWords)[Language]) => string;
  read: (report: Report) => number | null | undefined;
  unit?: string;
  hint?: keyof Words;
  domain?: [number, number];
};

// Measurements and calibrated indices are taken directly from the report.
const metrics = {
  richness: { label: (_, s) => s.rich, domain: [0, 100], read: r => r?.rich },
  mastering: { label: (_, s) => s.quality, domain: [0, 100], hint: 'fewerRisks', read: r => r?.quality },
  loudness: { label: w => w.loudness, unit: 'LUFS', hint: 'louder', read: r => r?.lufs },
  truePeak: { label: w => w.truePeak, unit: 'dBTP', hint: 'higherPeak', read: r => r?.tp },
  shortDynamics: { label: w => w.psr, unit: 'LU', hint: 'moreDynamics', read: r => r?.m?.psr },
  range: { label: w => w.lra, unit: 'LU', hint: 'moreContrast', read: r => r?.m?.lra },
  overallDynamics: { label: w => w.plr, unit: 'dB', hint: 'moreDynamics', read: r => r?.m?.plr },
  coverage: { label: (_, s) => s.coverage, hint: 'moreBands', read: r => r?.m?.effectiveBands },
  variation: { label: (_, s) => s.variability, unit: 'bit', hint: 'moreChange', read: r => r?.m?.texture },
  highs: { label: w => w.highs, unit: 'dB', hint: 'higherLevel', read: r => r?.m?.high },
  air: { label: w => w.air, unit: 'dB', hint: 'higherLevel', read: r => r?.m?.air },
  quietHighs: { label: w => w.quietHighs, unit: 'dB', hint: 'higherLevel', read: r => r?.ms?.quietHigh },
  centroid: { label: (_, s) => s.centre, unit: 'Hz', read: r => r?.m?.centroid },
  rolloff: { label: (_, s) => `${s.edge} (85%)`, unit: 'Hz', read: r => r?.m?.rolloff },
  flatness: { label: (_, s) => s.flatness, hint: 'flatter', read: r => r?.m?.flatness },
  side: { label: w => w.side, unit: 'dB', hint: 'wider', read: r => r?.m?.side },
  mono: { label: (_, s) => s.mono, unit: 'LU', hint: 'monoCloser', read: r => r?.m?.mono },
  bass: { label: w => w.bass, hint: 'correlation', read: r => r?.info?.bass },
  overs: { label: (_, s) => s.overs, unit: '%', read: r => r?.overs },
} satisfies Record<string, Metric>;

type MetricKey = keyof typeof metrics;
const indexMetrics = ['richness', 'mastering'] as const;
const groups = {
  overview: ['loudness', 'truePeak', 'shortDynamics', 'range', 'coverage', 'side'],
  spectrum: ['coverage', 'variation', 'highs', 'air', 'quietHighs', 'centroid', 'rolloff', 'flatness'],
  stereoDynamics: ['side', 'mono', 'bass', 'range', 'shortDynamics', 'overallDynamics', 'overs'],
} satisfies Record<string, MetricKey[]>;
type Group = keyof typeof groups;

// Dark tones on white, lighter tones on charcoal. Track names and fixed lanes
// remain usable when colours repeat or are hard to distinguish.
const palette = [
  ['#a32166', '#f78ec4'], ['#006d82', '#6ed9e7'], ['#9b4c0b', '#fab976'],
  ['#5e48a0', '#bea9fb'], ['#267147', '#83d6a4'], ['#1c55a0', '#86b7ff'],
  ['#a93d35', '#fda298'], ['#75600b', '#e5ce75'],
] as const;

const seriesColor = 'text-[var(--series-light)] dark:text-[var(--series-dark)]';
const swatch = `size-2.5 shrink-0 rounded-full bg-current ${seriesColor}`;
const muted = 'text-[var(--color-muted)]';

function canCompareIndices(visible: Series[]) {
  const reference = visible[0]?.report;
  return !!reference?.version && !!reference.masterVersion && !!reference.mixlens && !!reference.ffmpeg && visible.every(({ report }) => (
    report?.calibratedBuild === true && report.version === reference.version && report.masterVersion === reference.masterVersion
    && report.mixlens === reference.mixlens && report.ffmpeg === reference.ffmpeg
  ));
}

function makeScale(values: number[]) {
  const [first] = values;
  const { min, max } = values.reduce((limits, value) => ({
    min: Math.min(limits.min, value), max: Math.max(limits.max, value),
  }), { min: first, max: first });
  const span = max - min;
  const middle = min / 2 + max / 2;
  const ticks = min === max ? [min] : Array.from(new Set([min, middle, max]));
  const position = (value: number) => {
    if (min === max) return 50;
    // Halve only when the full span would overflow, preserving precision for
    // otherwise tiny differences and keeping percentages finite.
    const fraction = Number.isFinite(span)
      ? (value - min) / span
      : (value / 2 - min / 2) / (max / 2 - min / 2);
    return 100 * fraction;
  };
  return { ticks, position };
}

function makeFormatters(language: Language) {
  const precise = new Intl.NumberFormat(language, { maximumSignificantDigits: 21 });
  const compact = new Intl.NumberFormat(language, { maximumSignificantDigits: 5 });
  const scientific = new Intl.NumberFormat(language, { notation: 'scientific', maximumSignificantDigits: 21 });
  const useScientific = (value: number) => Math.abs(value) >= 1e8 || (value !== 0 && Math.abs(value) < 1e-6);
  return {
    exact: (value: number) => (useScientific(value) ? scientific : precise).format(value === 0 ? 0 : value),
    axis: (value: number) => (useScientific(value) ? scientific : compact).format(value === 0 ? 0 : value),
  };
}

type PlotCardProps = {
  metricKey: MetricKey;
  words: Words;
  language: Language;
  format: ReturnType<typeof makeFormatters>;
  series: Series[];
  visible: Series[];
  current?: Series;
  selectedId?: string;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onFocusTrack: (id: string | null) => void;
};

function PlotCard({ metricKey, words, language, format, series, visible, current, selectedId, onSelect, onHover, onFocusTrack }: PlotCardProps) {
  const heading = useId();
  const metric: Metric = metrics[metricKey];
  const title = metric.label(words, soundWords[language]);
  const unit = metric.unit === 'bit' ? words.bit : metric.unit;
  const values = new Map<string, number>();
  for (const track of series) {
    const value = metric.read(track.report);
    if (typeof value === 'number' && Number.isFinite(value)
      && (!metric.domain || (value >= metric.domain[0] && value <= metric.domain[1]))) values.set(track.id, value);
  }

  const display = (value: number) => unit ? `${format.exact(value)} ${unit}` : format.exact(value);
  const scale = values.size ? makeScale(metric.domain ?? [...values.values()]) : null;
  const ticks = scale?.ticks ?? [];
  const labels = ticks.map(format.axis);
  const axisLabels = new Set(labels).size === labels.length ? labels : ticks.map(format.exact);
  const currentValue = current && values.get(current.id);

  return (
    <section aria-labelledby={heading} data-metric={metricKey} className="flex min-w-0 flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3.5 py-3 sm:px-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <h5 id={heading} className="text-sm font-semibold">{title}</h5>
        {unit && <span className={`text-xs ${muted}`}>{unit}</span>}
      </div>
      {scale && visible.some(track => values.has(track.id)) ? (
        <div className="mt-auto">
          <div className="relative mx-[22px]">
            {ticks.map(tick => (
              <span key={tick} aria-hidden="true" className="pointer-events-none absolute inset-y-0 border-s border-dashed border-[var(--color-border)]" style={{ left: `${scale.position(tick)}%` }} />
            ))}
            {visible.map(track => {
              const value = values.get(track.id);
              const showHighlight = track.id === current?.id;
              return (
                <div key={track.id} className="relative grid h-11 items-center">
                  <span aria-hidden="true" className="pointer-events-none h-px w-full bg-[var(--color-border)]" />
                  {value !== undefined && (
                    <button type="button" data-point={track.id} aria-label={`${track.title} · ${title}: ${display(value)}`}
                      aria-pressed={track.id === selectedId}
                      className={`absolute top-0 grid size-11 -translate-x-1/2 place-items-center rounded-full focus-visible:bg-[var(--color-surface-2)] focus-visible:outline-none forced-colors:focus-visible:outline ${seriesColor}`}
                      style={{ ...track.paint, left: `${scale.position(value)}%` }}
                      onClick={() => onSelect(track.id)}
                      onMouseEnter={() => onHover(track.id)} onMouseLeave={() => onHover(null)}
                      onFocus={() => onFocusTrack(track.id)} onBlur={() => onFocusTrack(null)}>
                      <span aria-hidden="true" className={`size-3.5 rounded-full ${showHighlight
                        ? 'bg-current shadow-[0_0_12px_currentColor]'
                        : 'bg-[color-mix(in_srgb,currentColor_72%,var(--color-surface))]'}`} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div aria-hidden="true" data-scale className={`mx-[22px] grid grid-cols-3 gap-1 text-[10px] leading-tight tabular-nums ${muted}`}>
            {axisLabels.map((label, index) => {
              const isMiddle = ticks.length === 1 || (index === 1 && ticks.length === 3);
              const placement = isMiddle ? 'col-start-2 text-center' : index === 0 ? 'col-start-1' : 'col-start-3 text-end';
              return <span key={ticks[index]} className={`min-w-0 [overflow-wrap:anywhere] ${placement}`}>{label}</span>;
            })}
          </div>
        </div>
      ) : <p className={`my-auto px-2 py-4 text-center text-xs ${muted}`}>{words.unavailable}</p>}
      <div className="mt-2 flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 border-t border-[var(--color-border)] pt-2 text-xs">
        <span className={muted}>{metric.hint && words[metric.hint]}</span>
        <span data-readout className={`ms-auto text-end font-semibold tabular-nums [overflow-wrap:anywhere] ${currentValue === undefined ? muted : seriesColor}`} style={current?.paint}>
          {currentValue === undefined ? '—' : display(currentValue)}
        </span>
      </div>
    </section>
  );
}

export function SoundComparisonPlot({ rows }: { rows: ComparisonRow[] }) {
  const { language } = useI18n();
  const words = soundComparisonWords[language];
  const format = makeFormatters(language);
  const heading = useId();
  const [group, setGroup] = useState<Group>('overview');
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const counts = new Map<string, number>();
  for (const row of rows) {
    const title = row.title.trim();
    if (title) counts.set(title, (counts.get(title) ?? 0) + 1);
  }
  const series: Series[] = rows.map((row, index) => {
    const rawTitle = row.title.trim();
    const number = format.exact(index + 1);
    const title = (counts.get(rawTitle) ?? 0) > 1 ? `${rawTitle} (${number})` : rawTitle || words.fallbackTitle.replace('{number}', number);
    const [light, dark] = palette[index % palette.length];
    return { ...row, title, paint: { '--series-light': light, '--series-dark': dark } as CSSProperties };
  });
  const visible = series.filter(track => !hiddenIds.has(track.id));
  const selected = visible.find(track => track.id === selectedId) ?? visible[0];
  const current = visible.find(track => track.id === hoveredId) ?? visible.find(track => track.id === focusedId) ?? selected;
  const showIndices = group === 'overview' && canCompareIndices(visible);
  const plotMetrics = showIndices ? [...indexMetrics, ...groups.overview] : groups[group];
  const hasIndices = visible.some(({ report }) => indexMetrics.some(key => Number.isFinite(metrics[key].read(report))));

  const clearPreview = () => {
    setHoveredId(null);
    setFocusedId(null);
  };
  const toggle = (id: string) => {
    clearPreview();
    setHiddenIds(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  return (
    <section aria-labelledby={heading} className="min-w-0 space-y-3 text-[var(--color-text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 id={heading} className="text-sm font-semibold">{words.title}</h4>
        {rows.length > 0 && <span className={`text-xs tabular-nums ${muted}`}>{words.visible
          .replace('{visible}', format.exact(visible.length)).replace('{total}', format.exact(rows.length))}</span>}
      </div>
      {rows.length === 0 ? <p className={`text-sm ${muted}`}>{words.empty}</p> : <>
        <fieldset className="min-w-0">
          <legend className="sr-only">{words.tracks}</legend>
          <div className="flex flex-wrap gap-1.5">
            {series.map(track => (
              <label key={track.id} className="flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-lg bg-[var(--color-surface-2)] px-2.5 py-1 text-xs font-medium" style={track.paint}>
                <input type="checkbox" checked={!hiddenIds.has(track.id)} onChange={() => toggle(track.id)} className={`shrink-0 accent-current ${seriesColor}`} />
                <span aria-hidden="true" className={swatch} />
                <span className="[overflow-wrap:anywhere]">{track.title}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {selected ? <>
          <div role="group" aria-label={words.group} className="flex flex-wrap gap-1.5">
            {(Object.keys(groups) as Group[]).map(key => (
              <button key={key} type="button" aria-pressed={group === key} onClick={() => { clearPreview(); setGroup(key); }}
                className="min-h-11 rounded-lg bg-[var(--color-surface-2)] px-3 py-1 text-xs font-semibold aria-pressed:bg-pink-100 aria-pressed:text-pink-900 dark:aria-pressed:bg-pink-950 dark:aria-pressed:text-pink-200">
                {words[key]}
              </button>
            ))}
          </div>
          <p className={`text-xs ${muted}`}>{words.guide}</p>
          {group === 'overview' && (showIndices || hasIndices) && <p className={`text-xs ${muted}`}>
            {showIndices ? soundWords[language].scope : words.indicesUnavailable}
          </p>}
          <p role="status" className="sr-only">{words.selected}: {selected.title}</p>
          <p aria-hidden="true" data-preview className="flex min-w-0 items-baseline gap-1.5 text-xs">
            <span className={muted}>{current?.id === selected.id ? words.selected : words.preview}:</span>
            <strong className={`truncate ${seriesColor}`} style={current?.paint} title={current?.title}>{current?.title}</strong>
          </p>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))] gap-2.5">
            {plotMetrics.map(key => <PlotCard key={key} metricKey={key} words={words} language={language}
              format={format} series={series} visible={visible} current={current} selectedId={selected.id}
              onSelect={setSelectedId} onHover={setHoveredId} onFocusTrack={setFocusedId} />)}
          </div>
        </> : <p className={`text-sm ${muted}`}>{words.hidden}</p>}
      </>}
    </section>
  );
}
