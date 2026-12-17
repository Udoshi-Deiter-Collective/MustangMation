import { useMemo, useState } from 'react';
import {
  buildFormatComparison,
  buildPillarPerformance,
  formatCompactNumber,
  formatCurrencyRange,
  type CatalogueEntry,
} from '../utils/catalogueMetrics';

type PillarMetric = 'views' | 'hold' | 'shares';

export function CatalogueCharts({ entries }: { entries: CatalogueEntry[] }) {
  const [metric, setMetric] = useState<PillarMetric>('views');

  const pillarRows = useMemo(() => buildPillarPerformance(entries), [entries]);
  const formatRows = useMemo(() => buildFormatComparison(entries), [entries]);

  const maxPillarValue = useMemo(() => {
    const values = pillarRows.map((row) =>
      metric === 'views'
        ? row.totalViews48h
        : metric === 'hold'
          ? row.avgHold3sPct
          : row.sharesPer1k,
    );
    return Math.max(...values, metric === 'hold' ? 100 : 1);
  }, [pillarRows, metric]);

  if (entries.length === 0) return null;

  const masterRow = formatRows[0];
  const rapidRow = formatRows[1];
  const formatMetrics = [
    {
      label: '3s Hold %',
      master: masterRow.avgHold3sPct,
      rapid: rapidRow.avgHold3sPct,
      max: 100,
      fmt: (v: number) => `${v}%`,
    },
    {
      label: '5s Pass %',
      master: masterRow.avgPass5sPct,
      rapid: rapidRow.avgPass5sPct,
      max: 100,
      fmt: (v: number) => `${v}%`,
    },
    {
      label: 'Avg Viewed %',
      master: masterRow.avgViewedPct,
      rapid: rapidRow.avgViewedPct,
      max: Math.max(100, masterRow.avgViewedPct, rapidRow.avgViewedPct),
      fmt: (v: number) => `${v}%`,
    },
    {
      label: 'Shares / 1K',
      master: masterRow.sharesPer1k,
      rapid: rapidRow.sharesPer1k,
      max: Math.max(10, masterRow.sharesPer1k, rapidRow.sharesPer1k),
      fmt: (v: number) => v.toFixed(1),
    },
  ];

  return (
    <section aria-label="Pillar and format performance charts" className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      {/* Content Pillar Performance Bar Chart */}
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
          <div role="group" aria-label="Pillar chart metric" className="ember-segmented self-start">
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

        <div className="space-y-3" role="img" aria-label="Horizontal bar chart comparing content pillars">
          {pillarRows.map((row) => {
            const val =
              metric === 'views'
                ? row.totalViews48h
                : metric === 'hold'
                  ? row.avgHold3sPct
                  : row.sharesPer1k;
            const widthPct = maxPillarValue > 0 ? Math.max(val > 0 ? 4 : 0, (val / maxPillarValue) * 100) : 0;
            const valueText =
              metric === 'views'
                ? formatCompactNumber(val)
                : metric === 'hold'
                  ? `${val}%`
                  : val.toFixed(1);

            return (
              <div key={row.pillarId} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-3 text-xs">
                  <span className="font-semibold text-[var(--color-on-surface)] truncate">
                    <span className="ember-data text-[var(--color-primary-strong)] mr-1.5">
                      P{row.pillarCode}
                    </span>
                    {row.pillarName}
                    <span className="ember-data font-normal text-[var(--color-on-surface-variant)] ml-1.5">
                      ({row.episodeCount} {row.episodeCount === 1 ? 'episode' : 'episodes'})
                    </span>
                  </span>
                  <span className="ember-data font-semibold text-[var(--color-on-surface)] shrink-0">
                    {valueText}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)] overflow-hidden">
                  <div
                    style={{ width: `${Math.min(100, widthPct)}%` }}
                    className={`h-full rounded-[var(--radius-xs)] transition-all ${
                      metric === 'views'
                        ? 'bg-[var(--color-primary)]'
                        : metric === 'hold'
                          ? 'bg-[var(--color-tertiary)]'
                          : 'bg-[var(--color-secondary)]'
                    }`}
                  />
                </div>
              </div>
            );
          })}
        </div>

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
                    <td className="py-2 px-2 text-right">{row.avgHold3sPct}%</td>
                    <td className="py-2 px-2 text-right">{row.avgViewedPct}%</td>
                    <td className="py-2 pl-2 pr-3 text-right">{row.sharesPer1k.toFixed(1)}</td>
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

          {/* Series Legend */}
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--color-on-surface)]">
              <span className="w-3 h-3 rounded-[var(--radius-xs)] bg-[var(--color-primary)]" />
              62–68s Master ({masterRow.episodeCount})
            </span>
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--color-on-surface)]">
              <span className="w-3 h-3 rounded-[var(--radius-xs)] bg-[var(--color-tertiary)]" />
              30s Rapid ({rapidRow.episodeCount})
            </span>
          </div>

          <div className="space-y-4" role="img" aria-label="Grouped comparison bars for 62 to 68 second master versus 30 second rapid format">
            {formatMetrics.map((m) => (
              <div key={m.label} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[var(--color-on-surface)]">{m.label}</span>
                  <span className="ember-data text-[var(--color-on-surface-variant)]">
                    Master <strong className="text-[var(--color-on-surface)]">{m.fmt(m.master)}</strong>
                    {' · '}
                    Rapid <strong className="text-[var(--color-on-surface)]">{m.fmt(m.rapid)}</strong>
                  </span>
                </div>
                <div className="space-y-1">
                  <div className="h-2 w-full rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)] overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, (m.master / Math.max(m.max, 1)) * 100)}%` }}
                      className="h-full rounded-[var(--radius-xs)] bg-[var(--color-primary)]"
                    />
                  </div>
                  <div className="h-2 w-full rounded-[var(--radius-xs)] bg-[var(--color-surface-container-high)] overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, (m.rapid / Math.max(m.max, 1)) * 100)}%` }}
                      className="h-full rounded-[var(--radius-xs)] bg-[var(--color-tertiary)]"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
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
