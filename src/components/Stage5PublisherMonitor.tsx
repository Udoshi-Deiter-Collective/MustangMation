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
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-white/[0.08]">
        <div>
          <p className="text-xs font-mono text-[#00F5A0]">
            Stage 5 · AI Publisher, Monetization & Feedback Loop
          </p>
          <h1 className="mt-1 text-2xl lg:text-3xl font-bold tracking-tight text-white">
            #{topic.topicCode} Distribution & Telemetry
          </h1>
          <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
            Cross-post one clean master across TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels, track revenue KPIs, and route 48-hour telemetry directly back into Stages 1–3.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onGeneratePackage}
            disabled={!run?.stage2 || isGeneratingPackage}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#181E2B] hover:bg-[#222B3D] disabled:opacity-50 border border-white/[0.08] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {isGeneratingPackage ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            {stage5 ? 'Regenerate Metadata' : 'Generate Publishing Package'}
          </button>

          {topic.status !== 'published' && (
            <button
              type="button"
              onClick={onMarkPublished}
              disabled={!canMarkPublished || !stage5}
              title="Requires publishing metadata, passed QA, and an unlisted claim check"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              Mark Published
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-xl bg-[#FF4D6D]/10 border border-[#FF4D6D]/30 text-sm text-[#FF99AB] flex items-start gap-3"
        >
          <AlertTriangle className="w-4 h-4 text-[#FF4D6D] shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-white">Publisher request failed</p>
            <p className="text-xs mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Monetization Thresholds Strip (Directly from Playbook §4 / Checklist §7) */}
      <section aria-label="Platform monetization readiness gates" className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white whitespace-nowrap">TikTok CRP</span>
              <span className={`font-mono whitespace-nowrap shrink-0 ${readiness.tiktokEligible ? 'text-[#00F5A0]' : 'text-amber-400'}`}>
                {readiness.tiktokEligible ? 'Eligible' : 'Below gate'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Revenue KPI: % viewers past 5s on &gt;1:00 videos · Personal account
            </p>
          </div>
          <p className="font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
            {(monetization.tiktokFollowers / 1000).toFixed(1)}K/10K · {(monetization.tiktokViews30d / 1000).toFixed(0)}K/100K
          </p>
        </div>

        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white whitespace-nowrap">YT Shorts · Feb 2027</span>
              <span className={`font-mono whitespace-nowrap shrink-0 ${readiness.ytCliffReady ? 'text-[#00F5A0]' : 'text-[#FF4D6D]'}`}>
                {readiness.ytCliffReady ? 'Cleared' : 'Below 10M'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              10M engaged views / 90d (~111K/day) · Accept YPP terms by Jan 31
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-200">
            <span className="whitespace-nowrap">{(monetization.youtubeShortsViews90d / 1_000_000).toFixed(2)}M / 10M</span>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer whitespace-nowrap shrink-0">
              <input
                type="checkbox"
                checked={monetization.youtubeTermsAccepted}
                onChange={(e) =>
                  onUpdateMonetization({
                    ...monetization,
                    youtubeTermsAccepted: e.target.checked,
                  })
                }
                className="accent-[#00F5A0]"
              />
              YPP Terms
            </label>
          </div>
        </div>

        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white whitespace-nowrap">Instagram Reels</span>
              <span className="font-mono text-[#00F5A0] whitespace-nowrap shrink-0">Originality OK</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Optimize Sends ÷ Reach & Likes ÷ Reach · Monthly Account Status check
            </p>
          </div>
          <p className="font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
            Checked: {monetization.igAccountStatusChecked}
          </p>
        </div>

        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white whitespace-nowrap">FB Fast Track</span>
              <span className={`font-mono whitespace-nowrap shrink-0 ${readiness.fbFastTrackEligible ? 'text-[#00F5A0]' : 'text-amber-400'}`}>
                {readiness.fbFastTrackEligible ? '$1K–$3K Ready' : 'In Progress'}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Cross-post clean master: ≥15 Reels across ≥10 distinct days / 30d
            </p>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-200">
            <span className="whitespace-nowrap">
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
              className="text-[11px] text-[#00F5A0] hover:underline cursor-pointer whitespace-nowrap shrink-0"
            >
              + Log Post
            </button>
          </div>
        </div>
      </section>

      {!stage5 && !isGeneratingPackage && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center">
          <h2 className="text-base font-semibold text-white">Generate Multi-Platform Package</h2>
          <p className="mt-1.5 text-sm text-slate-400 max-w-lg mx-auto">
            Compile search-optimized captions, TikTok pinned comment asks, YouTube Shorts SEO titles, Instagram cover-frame specs, and Facebook cross-post copy.
          </p>
          <button
            type="button"
            onClick={onGeneratePackage}
            disabled={!run?.stage2}
            className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] disabled:opacity-50 rounded-lg cursor-pointer"
          >
            Generate Stage 5 Package
          </button>
        </div>
      )}

      {isGeneratingPackage && (
        <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-10 text-center space-y-2.5">
          <Loader2 className="w-6 h-6 text-[#00F5A0] animate-spin mx-auto" />
          <p className="text-sm font-medium text-white">
            Tailoring metadata for TikTok, YouTube Shorts, Instagram Reels, and Facebook Reels...
          </p>
        </div>
      )}

      {stage5 && !isGeneratingPackage && (
        <>
          {/* 5A. Multi-Platform Publishing Package */}
          <section className="space-y-4">
            <h2 className="text-base font-semibold text-white">5A. Multi-Platform Publishing Package</h2>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* TikTok */}
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">TikTok</h3>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'tiktok',
                        `${stage5.package.tiktok.caption}\n\nPinned comment: ${stage5.package.tiktok.pinnedComment}`,
                      )
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    {copiedKey === 'tiktok' ? <Check className="w-3.5 h-3.5 text-[#00F5A0]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'tiktok' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="text-[11px] font-mono text-slate-500">Caption (Keyword included)</p>
                  <p className="mt-1 text-xs text-slate-200 leading-relaxed">
                    {stage5.package.tiktok.caption}
                  </p>
                </div>
                <div className="pt-2 border-t border-white/[0.06]">
                  <p className="text-[11px] font-mono text-[#00F5A0]">
                    Pinned Comment (Comment ask placed here, not 45–60s video slot)
                  </p>
                  <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                    {stage5.package.tiktok.pinnedComment}
                  </p>
                </div>
              </div>

              {/* YouTube Shorts */}
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">YouTube Shorts</h3>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'yt',
                        `${stage5.package.youtubeShorts.title}\n\n${stage5.package.youtubeShorts.description}`,
                      )
                    }
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    {copiedKey === 'yt' ? <Check className="w-3.5 h-3.5 text-[#00F5A0]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'yt' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="text-[11px] font-mono text-slate-500">SEO Title</p>
                  <p className="mt-1 text-sm font-medium text-white">
                    {stage5.package.youtubeShorts.title}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-mono text-slate-500">Description</p>
                  <p className="mt-1 text-xs text-slate-300 leading-relaxed">
                    {stage5.package.youtubeShorts.description}
                  </p>
                </div>
                <p className="text-xs text-[#00F5A0]">
                  Related video funnel: {stage5.package.youtubeShorts.relatedVideoLink}
                </p>
              </div>

              {/* Instagram Reels */}
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Instagram Reels</h3>
                  <button
                    type="button"
                    onClick={() => handleCopy('ig', stage5.package.instagramReels.caption)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    {copiedKey === 'ig' ? <Check className="w-3.5 h-3.5 text-[#00F5A0]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'ig' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="text-[11px] font-mono text-slate-500">Caption (Sends-optimized)</p>
                  <p className="mt-1 text-xs text-slate-200 leading-relaxed">
                    {stage5.package.instagramReels.caption}
                  </p>
                </div>
                <p className="text-xs text-slate-400 pt-2 border-t border-white/[0.06]">
                  <strong className="text-slate-200 font-medium">1:1 Cover Frame:</strong>{' '}
                  {stage5.package.instagramReels.coverFrameSpec}
                </p>
              </div>

              {/* Facebook Reels */}
              <div className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Facebook Reels (Fast Track)</h3>
                  <button
                    type="button"
                    onClick={() => handleCopy('fb', stage5.package.facebookReels.caption)}
                    className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    {copiedKey === 'fb' ? <Check className="w-3.5 h-3.5 text-[#00F5A0]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'fb' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div>
                  <p className="text-[11px] font-mono text-slate-500">Cross-Post Caption</p>
                  <p className="mt-1 text-xs text-slate-200 leading-relaxed">
                    {stage5.package.facebookReels.caption}
                  </p>
                </div>
                <p className="text-xs font-mono text-slate-400 pt-2 border-t border-white/[0.06]">
                  Creator Fast Track cadence slot: Day {stage5.package.facebookReels.fastTrackSlotDay} of 30
                </p>
              </div>
            </div>
          </section>

          {/* 5B. 48-Hour Performance Telemetry */}
          <section className="bg-[#141923] border border-white/[0.08] rounded-xl overflow-hidden">
            <div className="p-5 border-b border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  5B. 48-Hour Performance Telemetry
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Edit any cell with real analytics from TikTok, Shorts, Reels, or Facebook to re-run the AI Monitor Feedback Loop.
                  {stage5.telemetry.some((t) => t.simulated) && (
                    <span className="font-mono text-[#FF4D6D] ml-2">
                      · Sample figures labeled simulated
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={onAnalyzeTelemetry}
                disabled={isGeneratingFeedback}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#1B2231] hover:bg-[#242D40] border border-white/[0.08] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                {isGeneratingFeedback ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Zap className="w-3.5 h-3.5 text-[#00F5A0]" />
                )}
                Analyze Telemetry with AI Monitor
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[11px] font-medium text-slate-400">
                    <th className="py-3 pl-5 pr-3">Platform</th>
                    <th className="py-3 px-3 text-right">Views (48h)</th>
                    <th className="py-3 px-3 text-right">3s Hold %</th>
                    <th className="py-3 px-3 text-right">5s Pass %</th>
                    <th className="py-3 px-3 text-right">Avg % Viewed</th>
                    <th className="py-3 px-3 text-right">Saves / 1K</th>
                    <th className="py-3 px-3 text-right">Shares / 1K</th>
                    <th className="py-3 pl-3 pr-5">Top Comment Demand</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06] font-mono tabular-nums">
                  {stage5.telemetry.map((row) => {
                    const derived = rates.find((r) => r.platform === row.platform);
                    return (
                      <tr key={row.platform} className="hover:bg-white/[0.02]">
                        <td className="py-3 pl-5 pr-3 font-sans font-medium text-white whitespace-nowrap">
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
                            className="w-24 text-right bg-[#0E1117] border border-white/[0.08] rounded px-2 py-1 text-slate-100"
                          />
                        </td>
                        <td className="py-3 px-3 text-right text-[#00F5A0]">
                          {row.holdRate3sPct}%
                        </td>
                        <td className="py-3 px-3 text-right text-slate-200">
                          {row.passRate5sPct}%
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span className={row.avgViewedPct >= 100 ? 'text-[#00F5A0] font-semibold' : 'text-slate-200'}>
                            {row.avgViewedPct}%
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right text-slate-300">
                          {derived?.savesPer1k !== null && derived?.savesPer1k !== undefined
                            ? derived.savesPer1k.toFixed(1)
                            : 'n/a'}
                        </td>
                        <td className="py-3 px-3 text-right text-[#00F5A0]">
                          {derived ? derived.sharesPer1k.toFixed(1) : '0.0'}
                        </td>
                        <td className="py-3 pl-3 pr-5 font-sans text-slate-300 max-w-xs truncate">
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
          <section className="bg-[#141923] border border-white/[0.08] rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-white">
                  5C. Automated Feedback Loop (Routes to Stages 1, 2 & 3)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Applying these actions automatically reorders the Stage 1 Topic Queue, appends winning hook formulas to Stage 2, and logs high-retention visual templates in Stage 3.
                </p>
              </div>
              {unappliedCount > 0 && (
                <button
                  type="button"
                  onClick={onApplyAllFeedback}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#0E1117] bg-[#00F5A0] hover:bg-[#00DF92] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Apply All {unappliedCount} Feedback Actions
                </button>
              )}
            </div>

            <div className="divide-y divide-white/[0.06] border-t border-white/[0.08]">
              {stage5.feedbackActions.map((action) => (
                <div
                  key={action.id}
                  className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-white">{action.title}</span>
                      <span className="text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="font-mono text-[#00F5A0]">Routed to {action.routedTo}</span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed max-w-3xl">
                      {action.signalAndResponse}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={action.applied}
                    onClick={() => onApplyFeedbackAction(action.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                      action.applied
                        ? 'bg-[#00F5A0]/10 text-[#00F5A0] border border-[#00F5A0]/25 cursor-default'
                        : 'bg-[#1F293B] hover:bg-[#2A374F] text-white border border-white/10 cursor-pointer'
                    }`}
                  >
                    {action.applied ? (
                      <>
                        <Check className="w-3.5 h-3.5" />
                        Applied to {action.routedTo}
                      </>
                    ) : (
                      <>
                        Apply to {action.routedTo}
                        <ArrowUpRight className="w-3.5 h-3.5" />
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
