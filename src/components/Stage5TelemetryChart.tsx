import { useMemo, useState } from 'react';
import type { PlatformTelemetryRow } from '../types/pipeline';
import { formatCompactNumber } from '../utils/catalogueMetrics';
import { measuredRow, telemetrySource } from '../utils/telemetryRows';
import { TrendChart } from './aicanvas/andromeda/components/TrendChart';

interface Stage5TelemetryChartProps {
  telemetry: PlatformTelemetryRow[];
}

function shortPlatform(platform: PlatformTelemetryRow['platform']): string {
  switch (platform) {
    case 'TikTok':
      return 'TT';
    case 'YT Shorts':
      return 'YT';
    case 'IG Reels':
      return 'IG';
    case 'FB Reels':
      return 'FB';
  }
}

export function Stage5TelemetryChart({ telemetry }: Stage5TelemetryChartProps) {
  const [view, setView] = useState<'retention' | 'views'>('retention');

  const chartData = useMemo(
    () =>
      telemetry.map(measuredRow).map((row) => ({
        platform: shortPlatform(row.platform),
        platformFull: row.platform,
        hold3s: row.holdRate3sPct,
        pass5s: row.passRate5sPct,
        avgViewed: row.avgViewedPct,
        views48h: row.views48h,
      })),
    [telemetry],
  );

  if (telemetry.length === 0) return null;

  const simulatedCount = telemetry.filter((t) => t.simulated).length;
  const measuredCount = telemetry.filter((t) => ['Manual', 'Zernio', 'Zernio + manual'].includes(telemetrySource(t).label)).length;

  return (
    <div
      data-testid="stage5-telemetry-chart"
      className="px-6 py-5 border-b border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/50 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-[var(--color-on-surface)]">
            48h Cross-Platform Telemetry Comparison
          </span>
          {measuredCount > 0 && (
            <span className="ember-badge ember-badge-success min-h-[20px] px-1.5 text-[11px]">
              {measuredCount} measured
            </span>
          )}
          {simulatedCount > 0 && (
            <span className="ember-badge ember-badge-warning min-h-[20px] px-1.5 text-[11px]">
              {simulatedCount} simulated
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="Telemetry chart metric"
          className="ember-segmented flex-nowrap shrink-0"
        >
          <button
            type="button"
            aria-pressed={view === 'retention'}
            onClick={() => setView('retention')}
            className={`ember-segmented-btn whitespace-nowrap ${
              view === 'retention' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            Retention %
          </button>
          <button
            type="button"
            aria-pressed={view === 'views'}
            onClick={() => setView('views')}
            className={`ember-segmented-btn whitespace-nowrap ${
              view === 'views' ? 'ember-segmented-btn-active' : ''
            }`}
          >
            48h Views
          </button>
        </div>
      </div>

      {view === 'retention' ? (
        <TrendChart
          data={chartData}
          xKey="platform"
          xInterval={0}
          modes={['bar', 'line']}
          defaultMode="bar"
          yLabel="Percent (%)"
          height={210}
          showLegend
          domain={[0, 'auto']}
          series={[
            {
              key: 'hold3s',
              label: '3s Hold %',
              color: 'var(--color-success)',
            },
            {
              key: 'pass5s',
              label: '5s Pass %',
              color: 'var(--color-tertiary)',
            },
            {
              key: 'avgViewed',
              label: 'Avg % Viewed',
              color: 'var(--color-primary)',
            },
          ]}
          tooltipLabelFormatter={(label) => {
            const found = chartData.find((d) => d.platform === label);
            return found ? found.platformFull : String(label);
          }}
          valueFormatter={(value) => (value === null || value === undefined ? 'n/a' : `${Number(value) || 0}%`)}
        />
      ) : (
        <TrendChart
          data={chartData}
          xKey="platform"
          xInterval={0}
          modes={['bar', 'area']}
          defaultMode="bar"
          yLabel="48h Views"
          height={210}
          domain={[0, 'auto']}
          series={[
            {
              key: 'views48h',
              label: '48h Views',
              color: 'var(--color-primary)',
            },
          ]}
          tooltipLabelFormatter={(label) => {
            const found = chartData.find((d) => d.platform === label);
            return found ? found.platformFull : String(label);
          }}
          valueFormatter={(value) => formatCompactNumber(Number(value) || 0)}
        />
      )}
    </div>
  );
}
