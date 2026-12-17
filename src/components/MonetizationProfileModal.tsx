import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { MonetizationProfile } from '../types/pipeline';
import { evaluateMonetizationReadiness } from '../utils/qaValidator';
import { useFocusTrap } from '../utils/useFocusTrap';
import { pushToast } from '../utils/toast';

interface MonetizationProfileModalProps {
  open: boolean;
  profile: MonetizationProfile;
  onSave: (next: MonetizationProfile) => void;
  onClose: () => void;
}

function toNonNegativeInt(value: string, max = 1_000_000_000): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(max, Math.round(num));
}

export function MonetizationProfileModal({
  open,
  profile,
  onSave,
  onClose,
}: MonetizationProfileModalProps) {
  const [draft, setDraft] = useState<MonetizationProfile>(profile);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setDraft(profile);
  }, [open, profile]);

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    onEscape: onClose,
    initialFocusRef: firstInputRef,
  });

  const preview = useMemo(() => evaluateMonetizationReadiness(draft), [draft]);

  if (!open) return null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSave(draft);
    pushToast('Account monetization thresholds updated.', 'success');
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="monetization-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center ember-modal-scrim p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ember-modal w-full max-w-[560px] max-h-[calc(100vh-32px)] overflow-y-auto space-y-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="ember-overline text-[var(--color-primary-strong)]">
              Playbook §4 monetization thresholds
            </p>
            <h2
              id="monetization-modal-title"
              className="mt-1 text-[20px] leading-[28px] font-semibold tracking-[-0.005em] text-[var(--color-on-surface)]"
            >
              Update account metrics
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close monetization modal"
            title="Close modal"
            className="btn-icon btn-icon-sm shrink-0"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* TikTok CRP */}
          <fieldset className="space-y-3 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
            <div className="flex items-center justify-between gap-2">
              <legend className="text-sm font-semibold text-[var(--color-on-surface)]">
                TikTok Creator Rewards (CRP)
              </legend>
              <span
                className={`ember-badge ${
                  preview.tiktokEligible ? 'ember-badge-success' : 'ember-badge-warning'
                }`}
              >
                {preview.tiktokEligible ? 'Eligible' : 'Below gate'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="mon-tt-followers" className="field-label text-xs mb-1">
                  Followers (10,000 gate)
                </label>
                <input
                  ref={firstInputRef}
                  id="mon-tt-followers"
                  type="number"
                  min={0}
                  value={draft.tiktokFollowers}
                  onChange={(e) =>
                    setDraft({ ...draft, tiktokFollowers: toNonNegativeInt(e.target.value) })
                  }
                  className="field-input ember-data"
                />
              </div>
              <div>
                <label htmlFor="mon-tt-views30d" className="field-label text-xs mb-1">
                  30-day views (100,000 gate)
                </label>
                <input
                  id="mon-tt-views30d"
                  type="number"
                  min={0}
                  value={draft.tiktokViews30d}
                  onChange={(e) =>
                    setDraft({ ...draft, tiktokViews30d: toNonNegativeInt(e.target.value) })
                  }
                  className="field-input ember-data"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.tiktokPersonalAccount}
                onChange={(e) =>
                  setDraft({ ...draft, tiktokPersonalAccount: e.target.checked })
                }
                className="size-4"
              />
              Personal account (Business accounts are excluded from CRP)
            </label>
          </fieldset>

          {/* YouTube Shorts */}
          <fieldset className="space-y-3 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
            <div className="flex items-center justify-between gap-2">
              <legend className="text-sm font-semibold text-[var(--color-on-surface)]">
                YouTube Shorts (Feb 2027 Cliff)
              </legend>
              <span
                className={`ember-badge ${
                  preview.ytCliffReady ? 'ember-badge-success' : 'ember-badge-error'
                }`}
              >
                {preview.ytCliffReady ? 'Cleared' : 'Below 10M'}
              </span>
            </div>
            <div>
              <label htmlFor="mon-yt-views90d" className="field-label text-xs mb-1">
                Trailing 90-day engaged Shorts views (10,000,000 gate)
              </label>
              <input
                id="mon-yt-views90d"
                type="number"
                min={0}
                value={draft.youtubeShortsViews90d}
                onChange={(e) =>
                  setDraft({ ...draft, youtubeShortsViews90d: toNonNegativeInt(e.target.value) })
                }
                className="field-input ember-data"
              />
              <p className="field-helper ember-data mt-1">
                Daily pace: {preview.ytDailyAvg.toLocaleString()}/day (target {preview.ytTargetDaily.toLocaleString()}/day)
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--color-on-surface)] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.youtubeTermsAccepted}
                onChange={(e) =>
                  setDraft({ ...draft, youtubeTermsAccepted: e.target.checked })
                }
                className="size-4"
              />
              Updated YPP terms accepted (required by Jan 31, 2027)
            </label>
          </fieldset>

          {/* Instagram & Facebook */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <fieldset className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
              <legend className="text-sm font-semibold text-[var(--color-on-surface)]">
                Instagram Reels
              </legend>
              <div>
                <label htmlFor="mon-ig-checked" className="field-label text-xs mb-1">
                  Account Status last checked
                </label>
                <input
                  id="mon-ig-checked"
                  type="date"
                  value={draft.igAccountStatusChecked}
                  onChange={(e) =>
                    setDraft({ ...draft, igAccountStatusChecked: e.target.value })
                  }
                  className="field-input ember-data"
                />
              </div>
              <p className="field-helper">Monthly originality check protects non-follower reach.</p>
            </fieldset>

            <fieldset className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-4">
              <div className="flex items-center justify-between gap-2">
                <legend className="text-sm font-semibold text-[var(--color-on-surface)]">
                  Facebook Fast Track
                </legend>
                <span
                  className={`ember-badge ${
                    preview.fbFastTrackEligible ? 'ember-badge-success' : 'ember-badge-warning'
                  }`}
                >
                  {preview.fbFastTrackEligible ? 'Ready' : 'Building'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="mon-fb-reels" className="field-label text-xs mb-1">
                    Reels / 30d
                  </label>
                  <input
                    id="mon-fb-reels"
                    type="number"
                    min={0}
                    value={draft.fbReelsPosted30d}
                    onChange={(e) =>
                      setDraft({ ...draft, fbReelsPosted30d: toNonNegativeInt(e.target.value, 999) })
                    }
                    className="field-input ember-data"
                  />
                </div>
                <div>
                  <label htmlFor="mon-fb-days" className="field-label text-xs mb-1">
                    Distinct days
                  </label>
                  <input
                    id="mon-fb-days"
                    type="number"
                    min={0}
                    max={30}
                    value={draft.fbDistinctDays30d}
                    onChange={(e) =>
                      setDraft({ ...draft, fbDistinctDays30d: toNonNegativeInt(e.target.value, 30) })
                    }
                    className="field-input ember-data"
                  />
                </div>
              </div>
              <p className="field-helper">Gate: ≥15 Reels across ≥10 distinct days / 30d.</p>
            </fieldset>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--color-outline-variant)]">
            <button type="button" onClick={onClose} className="btn btn-outline">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save account metrics
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
