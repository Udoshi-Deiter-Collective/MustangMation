import { useMemo, useState } from 'react';
import {
  buildFormatComparison,
  buildPillarPerformance,
  formatCompactNumber,
  formatCurrencyRange,
  type CatalogueEntry,
} from '../utils/catalogueMetrics';
import { formatPct } from '../utils/telemetryRows';
import { TrendChart } from './aicanvas/andromeda/components/TrendChart';

type PillarMetric = 'views' | 'hold' | 'shares';

export function CatalogueCharts({ entries }: { entries: CatalogueEntry[] }) {
  const [metric, setMetric] = useState<PillarMetric>('views');

  const pillarRows = useMemo(() => buildPillarPerformance(entries), [entries]);
  const formatRows = useMemo(() => buildFormatComparison(entries), [entries]);

  const masterRow = formatRows[0];
  const rapidRow = formatRows[1];
  const formatMetrics = useMemo(() => {
    if (!masterRow || !rapidRow) return [];
    return [
      {
        short: '3s Hold',
        label: '3s Hold %',
        master: masterRow.avgHold3sPct,
        rapid: rapidRow.avgHold3sPct,
        max: 100,
        fmt: (v: number) => `${v}%`,
      },
      {
        short: '5s Pass',
        label: '5s Pass %',
        master: masterRow.avgPass5sPct,
        rapid: rapidRow.avgPass5sPct,
        max: 100,
        fmt: (v: number) => `${v}%`,
      },
      {
        short: 'Avg View',
        label: 'Avg Viewed %',
        master: masterRow.avgViewedPct,
        rapid: rapidRow.avgViewedPct,
        max: Math.max(100, masterRow.avgViewedPct ?? 0, rapidRow.avgViewedPct ?? 0),
        fmt: (v: number) => `${v}%`,
      },
      {
        short: 'Shares/1K',
        label: 'Shares / 1K',
        master: masterRow.sharesPer1k,
        rapid: rapidRow.sharesPer1k,
        max: Math.max(10, masterRow.sharesPer1k ?? 0, rapidRow.sharesPer1k ?? 0),
        fmt: (v: number) => v.toFixed(1),
      },
    ];
  }, [masterRow, rapidRow]);

  const pillarChartData = useMemo(
    () =>
      pillarRows.map((row) => ({
        pillar: `P${row.pillarCode}`,
        pillarFull: `P${row.pillarCode} · ${row.pillarName} (${row.episodeCount} ${row.episodeCount === 1 ? 'ep' : 'eps'})`,
        value:
          metric === 'views'
            ? row.totalViews48h
            : metric === 'hold'
              ? row.avgHold3sPct
              : row.sharesPer1k,
      })),
    [pillarRows, metric],
  );

  const formatChartData = useMemo(
    () =>
      formatMetrics.map((m) => ({
        metric: m.short,
        fullLabel: m.label,
        master: m.master,
        rapid: m.rapid,
      })),
    [formatMetrics],
  );

  if (entries.length === 0 || !masterRow || !rapidRow) return null;

  const pillarMetricLabel =
    metric === 'views' ? '48h Views' : metric === 'hold' ? '3s Hold %' : 'Shares / 1K';

  const pillarMetricColor =
    metric === 'views'
      ? 'var(--color-primary)'
      : metric === 'hold'
        ? 'var(--color-tertiary)'
        : 'var(--color-secondary)';

  return (
    <section aria-label="Pillar and format performance charts" className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Content Pillar Performance Chart (AI Canvas Andromeda TrendChart bridged to Emberline) */}
      <div className="xl:col-span-7 ember-card p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              Performance by Content Pillar
            </h2>
            <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
              Compare generated episodes across content pillars to prioritize next week&apos;s queue.
            </p>
          </div>
          <div role="group" aria-label="Pillar chart metric" className="ember-segmented flex-nowrap shrink-0 self-start">
            {(
              [
                { id: 'views', label: '48h Views' },
                { id: 'hold', label: '3s Hold %' },
                { id: 'shares', label: 'Shares / 1K' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={metric === opt.id}
                onClick={() => setMetric(opt.id)}
                className={`ember-segmented-btn ${
                  metric === opt.id ? 'ember-segmented-btn-active' : ''
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <TrendChart
          data={pillarChartData}
          xKey="pillar"
          xInterval={0}
          modes={['bar', 'area', 'line']}
          defaultMode="bar"
          yLabel={pillarMetricLabel}
          height={230}
          domain={metric === 'hold' ? [0, 100] : [0, 'auto']}
          series={[
            {
              key: 'value',
              label: pillarMetricLabel,
              color: pillarMetricColor,
            },
          ]}
          tooltipLabelFormatter={(label) => {
            const match = pillarChartData.find((d) => d.pillar === label);
            return match ? match.pillarFull : String(label);
          }}
          valueFormatter={(value) => {
            if (value === null || value === undefined) return 'n/a';
            const num = Number(value) || 0;
            return metric === 'views'
              ? formatCompactNumber(num)
              : metric === 'hold'
                ? `${num}%`
                : num.toFixed(1);
          }}
        />

        <details className="pt-3 border-t border-[var(--color-outline-variant)]">
          <summary className="cursor-pointer text-xs font-semibold text-[var(--color-primary-strong)] hover:underline underline-offset-2">
            View pillar data table
          </summary>
          <div className="mt-3 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--color-outline-variant)]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="ember-table-head h-9">
                  <th className="py-2 pl-3 pr-2">Pillar</th>
                  <th className="py-2 px-2 text-right">Episodes</th>
                  <th className="py-2 px-2 text-right">48h Views</th>
                  <th className="py-2 px-2 text-right">3s Hold</th>
                  <th className="py-2 px-2 text-right">Avg Viewed</th>
                  <th className="py-2 pl-2 pr-3 text-right">Shares/1K</th>
                </tr>
              </thead>
              <tbody className="ember-data">
                {pillarRows.map((row) => (
                  <tr key={row.pillarId} className="ember-table-row">
                    <td className="py-2 pl-3 pr-2 font-sans font-medium text-[var(--color-on-surface)]">
                      P{row.pillarCode} · {row.pillarName}
                    </td>
                    <td className="py-2 px-2 text-right">{row.episodeCount}</td>
                    <td className="py-2 px-2 text-right">{formatCompactNumber(row.totalViews48h)}</td>
                    <td className="py-2 px-2 text-right">{formatPct(row.avgHold3sPct)}</td>
                    <td className="py-2 px-2 text-right">{formatPct(row.avgViewedPct)}</td>
                    <td className="py-2 pl-2 pr-3 text-right">{row.sharesPer1k?.toFixed(1) ?? 'n/a'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>

      {/* Format Comparison: 62-68s Master vs 30s Rapid */}
      <div className="xl:col-span-5 ember-card p-6 flex flex-col justify-between space-y-5">
        <div className="space-y-4">
          <div>
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              Format Comparison
            </h2>
            <p className="text-xs text-[var(--color-on-surface-variant)] mt-0.5">
              62–68s Cross-Post Master (CRP-eligible) vs. 30s Four-Beat Rapid.
            </p>
          </div>

          <TrendChart
            data={formatChartData}
            xKey="metric"
            xInterval={0}
            modes={['bar', 'line']}
            defaultMode="bar"
            height={230}
            series={[
              {
                key: 'master',
                label: `62–68s Master (${masterRow.episodeCount})`,
                color: 'var(--color-primary)',
              },
              {
                key: 'rapid',
                label: `30s Rapid (${rapidRow.episodeCount})`,
                color: 'var(--color-tertiary)',
              },
            ]}
            tooltipLabelFormatter={(label) => {
              const match = formatChartData.find((d) => d.metric === label);
              return match ? match.fullLabel : String(label);
            }}
            valueFormatter={(value) => {
              if (value === null || value === undefined) return 'n/a';
              const num = Number(value) || 0;
              return num % 1 === 0 ? `${num}` : num.toFixed(1);
            }}
          />
        </div>

        {/* Summary Split Footer */}
        <div className="grid grid-cols-2 gap-3 pt-4 border-t border-[var(--color-outline-variant)]">
          {formatRows.map((row) => (
            <div
              key={row.format}
              className="rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3 space-y-1"
            >
              <p className="text-xs font-semibold text-[var(--color-on-surface)]">{row.label}</p>
              <p className="ember-data text-sm font-bold text-[var(--color-on-surface)]">
                {formatCompactNumber(row.avgViewsPerEpisode)} avg views
              </p>
              <p className="ember-data text-xs text-[var(--color-on-surface-variant)]">
                Est. {formatCurrencyRange(row.estRevenueLow, row.estRevenueHigh)}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
