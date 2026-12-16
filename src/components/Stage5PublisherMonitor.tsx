import { useMemo, useState } from 'react';
import {
  Copy,
  Check,
  Loader2,
  RefreshCw,
  Zap,
  AlertTriangle,
  ArrowUpRight,
} from 'lucide-react';
import type {
  MonetizationProfile,
  PlatformTelemetryRow,
  ProductionRun,
  TopicItem,
} from '../types/pipeline';
import { computeTelemetryRates } from '../utils/feedbackEngine';
import { evaluateMonetizationReadiness } from '../utils/qaValidator';

interface Stage5PublisherMonitorProps {
  topic: TopicItem;
  run?: ProductionRun;
  monetization: MonetizationProfile;
  onUpdateMonetization: (profile: MonetizationProfile) => void;
  isGeneratingPackage: boolean;
  isGeneratingFeedback: boolean;
  error: string | null;
  onGeneratePackage: () => void;
  onUpdateTelemetry: (rows: PlatformTelemetryRow[]) => void;
  onAnalyzeTelemetry: () => void;
  onApplyFeedbackAction: (actionId: string) => void;
  onApplyAllFeedback: () => void;
  canMarkPublished: boolean;
  onMarkPublished: () => void;
}

export function Stage5PublisherMonitor({
  topic,
  run,
  monetization,
  onUpdateMonetization,
  isGeneratingPackage,
  isGeneratingFeedback,
  error,
  onGeneratePackage,
  onUpdateTelemetry,
  onAnalyzeTelemetry,
  onApplyFeedbackAction,
  onApplyAllFeedback,
  canMarkPublished,
  onMarkPublished,
}: Stage5PublisherMonitorProps) {
  const stage5 = run?.stage5;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const rates = useMemo(
    () => (stage5?.telemetry ? computeTelemetryRates(stage5.telemetry) : []),
    [stage5?.telemetry],
  );

  const readiness = useMemo(
    () => evaluateMonetizationReadiness(monetization),
    [monetization],
  );

  const handleCopy = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleMetricChange = (
    platform: PlatformTelemetryRow['platform'],
    field: 'views48h' | 'holdRate3sPct' | 'passRate5sPct' | 'avgViewedPct' | 'shares',
    value: number,
  ) => {
    if (!stage5) return;
    const nextRows = stage5.telemetry.map((row) =>
      row.platform === platform
        ? { ...row, [field]: Math.max(0, value), simulated: false }
        : row,
    );
    onUpdateTelemetry(nextRows);
  };

  const unappliedCount =
    stage5?.feedbackActions.filter((a) => !a.applied).length ?? 0;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--color-outline-variant)]">
        <div>
          <p className="ember-overline text-[var(--color-primary-strong)]">
            Stage 5 · AI Publisher, Monetization & Feedback Loop
          </p>
          <h1 className="mt-1 text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]">
            <span className="ember-data mr-2">#{topic.topicCode}</span>
            Distribution & Telemetry
          </h1>
          <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] max-w-[72ch]">
            Cross-post one clean master across TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels, track revenue KPIs, and route 48-hour telemetry directly back into Stages 1–3.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {stage5 && (
            <button
              type="button"
              onClick={onGeneratePackage}
              disabled={!run?.stage2 || isGeneratingPackage}
              aria-busy={isGeneratingPackage}
              className="btn btn-outline"
            >
              {isGeneratingPackage ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              Regenerate metadata
            </button>
          )}

          {stage5 && topic.status !== 'published' && (
            <button
              type="button"
              onClick={onMarkPublished}
              disabled={!canMarkPublished}
              title="Requires publishing metadata, passed QA, and an unlisted claim check"
              className="btn btn-primary"
            >
              Mark published
            </button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="ember-alert ember-alert-error">
          <AlertTriangle className="size-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Publisher request failed</p>
            <p className="text-xs mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Monetization Thresholds Strip */}
      <section
        aria-label="Platform monetization readiness gates"
        className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="ember-card p-6 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                TikTok CRP
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.tiktokEligible ? 'ember-badge-success' : 'ember-badge-warning'
                }`}
              >
                {readiness.tiktokEligible ? 'Eligible' : 'Below gate'}
              </span>
            </div>
            <p className="text-xs text-[var(--color-on-surface-variant)] leading-4">
              Revenue KPI: % viewers past 5s on &gt;1:00 videos · Personal account
            </p>
          </div>
          <p className="ember-data text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
            {(monetization.tiktokFollowers / 1000).toFixed(1)}K/10K · {(monetization.tiktokViews30d / 1000).toFixed(0)}K/100K
          </p>
        </div>

        <div className="ember-card p-6 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                YT Shorts · Feb 2027
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.ytCliffReady ? 'ember-badge-success' : 'ember-badge-error'
                }`}
              >
                {readiness.ytCliffReady ? 'Cleared' : 'Below 10M'}
              </span>
            </div>
            <p className="text-xs text-[var(--color-on-surface-variant)] leading-4">
              10M engaged views / 90d (~111K/day) · Accept YPP terms by Jan 31
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-sm ember-data text-[var(--color-on-surface)]">
            <span className="font-semibold whitespace-nowrap">
              {(monetization.youtubeShortsViews90d / 1_000_000).toFixed(2)}M / 10M
            </span>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-on-surface-variant)] cursor-pointer whitespace-nowrap shrink-0">
              <input
                type="checkbox"
                checked={monetization.youtubeTermsAccepted}
                onChange={(e) =>
                  onUpdateMonetization({
                    ...monetization,
                    youtubeTermsAccepted: e.target.checked,
                  })
                }
                className="size-4"
              />
              YPP Terms
            </label>
          </div>
        </div>

        <div className="ember-card p-6 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                Instagram Reels
              </span>
              <span className="ember-badge ember-badge-success shrink-0">
                Originality OK
              </span>
            </div>
            <p className="text-xs text-[var(--color-on-surface-variant)] leading-4">
              Optimize Sends ÷ Reach & Likes ÷ Reach · Monthly Account Status check
            </p>
          </div>
          <p className="ember-data text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
            Checked: {monetization.igAccountStatusChecked}
          </p>
        </div>

        <div className="ember-card p-6 flex flex-col justify-between gap-3">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                FB Fast Track
              </span>
              <span
                className={`ember-badge shrink-0 ${
                  readiness.fbFastTrackEligible ? 'ember-badge-success' : 'ember-badge-warning'
                }`}
              >
                {readiness.fbFastTrackEligible ? '$1K–$3K Ready' : 'In progress'}
              </span>
            </div>
            <p className="text-xs text-[var(--color-on-surface-variant)] leading-4">
              Cross-post clean master: ≥15 Reels across ≥10 distinct days / 30d
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-sm ember-data text-[var(--color-on-surface)]">
            <span className="font-semibold whitespace-nowrap">
              {monetization.fbReelsPosted30d}/15 · {monetization.fbDistinctDays30d}/10d
            </span>
            <button
              type="button"
              onClick={() =>
                onUpdateMonetization({
                  ...monetization,
                  fbReelsPosted30d: monetization.fbReelsPosted30d + 1,
                  fbDistinctDays30d: Math.min(30, monetization.fbDistinctDays30d + 1),
                })
              }
              className="btn btn-ghost btn-sm px-2"
            >
              + Log post
            </button>
          </div>
        </div>
      </section>

      {!stage5 && !isGeneratingPackage && (
        <div className="ember-card p-12 text-center">
          <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
            Generate Multi-Platform Package
          </h2>
          <p className="mt-2 text-sm text-[var(--color-on-surface-variant)] max-w-[56ch] mx-auto">
            Compile search-optimized captions, TikTok pinned comment asks, YouTube Shorts SEO titles, Instagram cover-frame specs, and Facebook cross-post copy.
          </p>
          <button
            type="button"
            onClick={onGeneratePackage}
            disabled={!run?.stage2}
            className="btn btn-primary mt-6"
          >
            Generate Stage 5 package
          </button>
        </div>
      )}

      {isGeneratingPackage && (
        <div className="ember-card p-12 text-center space-y-3" role="status">
          <Loader2 className="size-6 text-[var(--color-primary-strong)] animate-spin mx-auto" />
          <p className="text-base font-semibold text-[var(--color-on-surface)]">
            Tailoring metadata for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels…
          </p>
        </div>
      )}

      {stage5 && !isGeneratingPackage && (
        <>
          {/* 5A. Multi-Platform Publishing Package */}
          <section className="space-y-4">
            <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
              5A. Multi-Platform Publishing Package
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* TikTok */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">TikTok</h3>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'tiktok',
                        `${stage5.package.tiktok.caption}\n\nPinned comment: ${stage5.package.tiktok.pinnedComment}`,
                      )
                    }
                    className="btn btn-ghost btn-sm"
                  >
                    {copiedKey === 'tiktok' ? (
                      <Check className="size-3.5 text-[var(--color-success)]" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copiedKey === 'tiktok' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Caption (Keyword included)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.tiktok.caption}
                  </p>
                </div>
                <div className="pt-3 border-t border-[var(--color-outline-variant)]">
                  <p className="ember-overline text-[var(--color-primary-strong)]">
                    Pinned Comment (Placed here, not 45–60s video slot)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] leading-5">
                    {stage5.package.tiktok.pinnedComment}
                  </p>
                </div>
              </div>

              {/* YouTube Shorts */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    YouTube Shorts
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'yt',
                        `${stage5.package.youtubeShorts.title}\n\n${stage5.package.youtubeShorts.description}`,
                      )
                    }
                    className="btn btn-ghost btn-sm"
                  >
                    {copiedKey === 'yt' ? (
                      <Check className="size-3.5 text-[var(--color-success)]" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copiedKey === 'yt' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">SEO Title</p>
                  <p className="mt-1.5 text-base font-semibold text-[var(--color-on-surface)]">
                    {stage5.package.youtubeShorts.title}
                  </p>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Description
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface-variant)] leading-5">
                    {stage5.package.youtubeShorts.description}
                  </p>
                </div>
                <p className="text-xs font-semibold text-[var(--color-primary-strong)] pt-3 border-t border-[var(--color-outline-variant)]">
                  Related video funnel: {stage5.package.youtubeShorts.relatedVideoLink}
                </p>
              </div>

              {/* Instagram Reels */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    Instagram Reels
                  </h3>
                  <button
                    type="button"
                    onClick={() => handleCopy('ig', stage5.package.instagramReels.caption)}
                    className="btn btn-ghost btn-sm"
                  >
                    {copiedKey === 'ig' ? (
                      <Check className="size-3.5 text-[var(--color-success)]" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copiedKey === 'ig' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Caption (Sends-optimized)
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.instagramReels.caption}
                  </p>
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] pt-3 border-t border-[var(--color-outline-variant)]">
                  <strong className="text-[var(--color-on-surface)] font-semibold">
                    1:1 Cover Frame:
                  </strong>{' '}
                  {stage5.package.instagramReels.coverFrameSpec}
                </p>
              </div>

              {/* Facebook Reels */}
              <div className="ember-card p-6 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-[var(--color-on-surface)]">
                    Facebook Reels (Fast Track)
                  </h3>
                  <button
                    type="button"
                    onClick={() => handleCopy('fb', stage5.package.facebookReels.caption)}
                    className="btn btn-ghost btn-sm"
                  >
                    {copiedKey === 'fb' ? (
                      <Check className="size-3.5 text-[var(--color-success)]" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    {copiedKey === 'fb' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="ember-overline text-[var(--color-on-surface-variant)]">
                    Cross-Post Caption
                  </p>
                  <p className="mt-1.5 text-sm text-[var(--color-on-surface)] leading-5">
                    {stage5.package.facebookReels.caption}
                  </p>
                </div>
                <p className="ember-data text-xs text-[var(--color-on-surface-variant)] pt-3 border-t border-[var(--color-outline-variant)]">
                  Creator Fast Track cadence slot: Day {stage5.package.facebookReels.fastTrackSlotDay} of 30
                </p>
              </div>
            </div>
          </section>

          {/* 5B. 48-Hour Performance Telemetry */}
          <section className="ember-card overflow-hidden">
            <div className="p-6 border-b border-[var(--color-outline-variant)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                    5B. 48-Hour Performance Telemetry
                  </h2>
                  {stage5.telemetry.some((t) => t.simulated) && (
                    <span className="ember-badge ember-badge-warning">
                      Sample figures simulated
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                  Edit any cell with real analytics from TikTok, Shorts, Reels, or Facebook to re-run the AI Monitor Feedback Loop.
                </p>
              </div>
              <button
                type="button"
                onClick={onAnalyzeTelemetry}
                disabled={isGeneratingFeedback}
                aria-busy={isGeneratingFeedback}
                className="btn btn-outline shrink-0"
              >
                {isGeneratingFeedback ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Zap className="size-4 text-[var(--color-primary-strong)]" />
                )}
                Analyze telemetry with AI Monitor
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="ember-table-head h-10">
                    <th className="py-2 pl-6 pr-3">Platform</th>
                    <th className="py-2 px-3 text-right">Views (48h)</th>
                    <th className="py-2 px-3 text-right">3s Hold %</th>
                    <th className="py-2 px-3 text-right">5s Pass %</th>
                    <th className="py-2 px-3 text-right">Avg % Viewed</th>
                    <th className="py-2 px-3 text-right">Saves / 1K</th>
                    <th className="py-2 px-3 text-right">Shares / 1K</th>
                    <th className="py-2 pl-3 pr-6">Top Comment Demand</th>
                  </tr>
                </thead>
                <tbody className="ember-data">
                  {stage5.telemetry.map((row) => {
                    const derived = rates.find((r) => r.platform === row.platform);
                    return (
                      <tr key={row.platform} className="ember-table-row">
                        <td className="py-3 pl-6 pr-3 font-semibold text-[var(--color-on-surface)] whitespace-nowrap">
                          {row.platform}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <input
                            type="number"
                            aria-label={`${row.platform} 48h views`}
                            value={row.views48h}
                            onChange={(e) =>
                              handleMetricChange(row.platform, 'views48h', Number(e.target.value))
                            }
                            className="field-input ember-data min-h-[32px] py-1 px-2 w-24 text-right text-sm"
                          />
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-[var(--color-success)]">
                          {row.holdRate3sPct}%
                        </td>
                        <td className="py-3 px-3 text-right text-[var(--color-on-surface)]">
                          {row.passRate5sPct}%
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span
                            className={
                              row.avgViewedPct >= 100
                                ? 'font-semibold text-[var(--color-success)]'
                                : 'text-[var(--color-on-surface)]'
                            }
                          >
                            {row.avgViewedPct}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right text-[var(--color-on-surface-variant)]">
                          {derived?.savesPer1k !== null && derived?.savesPer1k !== undefined
                            ? derived.savesPer1k.toFixed(1)
                            : 'n/a'}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-[var(--color-primary-strong)]">
                          {derived ? derived.sharesPer1k.toFixed(1) : '0.0'}
                        </td>
                        <td className="py-3 pl-3 pr-6 text-[var(--color-on-surface-variant)] max-w-xs truncate">
                          “{row.topCommentTheme}”
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* 5C. Automated Feedback Loop */}
          <section className="ember-card p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]">
                  5C. Automated Feedback Loop (Routes to Stages 1, 2 & 3)
                </h2>
                <p className="text-xs text-[var(--color-on-surface-variant)] mt-1">
                  Applying these actions automatically reorders the Stage 1 Topic Queue, appends winning hook formulas to Stage 2, and logs high-retention visual templates in Stage 3.
                </p>
              </div>
              {unappliedCount > 0 && (
                <button
                  type="button"
                  onClick={onApplyAllFeedback}
                  className={
                    topic.status === 'published'
                      ? 'btn btn-primary shrink-0'
                      : 'btn btn-secondary shrink-0'
                  }
                >
                  Apply all {unappliedCount} feedback actions
                </button>
              )}
            </div>

            <div className="divide-y divide-[var(--color-outline-variant)] border-t border-[var(--color-outline-variant)]">
              {stage5.feedbackActions.map((action) => (
                <div
                  key={action.id}
                  className="py-4 last:pb-0 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-[var(--color-on-surface)]">
                        {action.title}
                      </span>
                      <span className="ember-badge ember-badge-info">
                        Routed to {action.routedTo}
                      </span>
                    </div>
                    <p className="text-sm text-[var(--color-on-surface-variant)] leading-5 max-w-[72ch]">
                      {action.signalAndResponse}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={action.applied}
                    onClick={() => onApplyFeedbackAction(action.id)}
                    className={
                      action.applied
                        ? 'ember-badge ember-badge-success min-h-[32px] px-3 shrink-0 cursor-default'
                        : 'btn btn-outline btn-sm shrink-0'
                    }
                  >
                    {action.applied ? (
                      <>
                        <Check className="size-3.5" />
                        Applied to {action.routedTo}
                      </>
                    ) : (
                      <>
                        Apply to {action.routedTo}
                        <ArrowUpRight className="size-3.5" />
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
