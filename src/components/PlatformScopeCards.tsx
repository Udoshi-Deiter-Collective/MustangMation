import { CheckCircle2, Lock, Settings2 } from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublishReceipt } from '../types/pipeline';
import { PLATFORM_SCOPE_INFO } from './PublishCheckpointDialog';

const PLATFORM_ORDER: PublishPlatformId[] = ['youtube', 'tiktok', 'instagram', 'facebook'];

interface PlatformScopeCardsProps {
  platformReadiness?: Record<PublishPlatformId, boolean>;
  receipts?: PublishReceipt[];
  onOpenPublishingAdmin?: () => void;
}

function receiptMatchesPlatform(receipt: PublishReceipt, pid: PublishPlatformId): boolean {
  const lower = receipt.platform.toLowerCase();
  if (pid === 'youtube') return lower.includes('youtube');
  if (pid === 'tiktok') return lower.includes('tiktok');
  if (pid === 'instagram') return lower.includes('instagram');
  return lower.includes('facebook');
}

export function PlatformScopeCards({
  platformReadiness,
  receipts = [],
  onOpenPublishingAdmin,
}: PlatformScopeCardsProps) {
  return (
    <div
      data-testid="platform-scope-cards"
      className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3"
    >
      {PLATFORM_ORDER.map((pid) => {
        const info = PLATFORM_SCOPE_INFO[pid];
        const isReady = Boolean(platformReadiness?.[pid]);
        const latestReceipt = receipts.find((r) => receiptMatchesPlatform(r, pid));

        return (
          <div
            key={pid}
            className="rounded-[var(--radius-lg)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)]/75 p-3.5 flex flex-col justify-between gap-2.5"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--color-on-surface)] truncate">
                  {info.label}
                </span>
                <span
                  className={`ember-badge min-h-[20px] px-1.5 text-[10px] shrink-0 ${
                    isReady ? 'ember-badge-success' : 'ember-badge-neutral'
                  }`}
                >
                  {isReady && <CheckCircle2 className="size-3" aria-hidden="true" />}
                  {isReady ? 'Connected' : 'Not configured'}
                </span>
              </div>
              <p className="text-[11px] text-[var(--color-on-surface-variant)] leading-4">
                {info.apiName} · {info.deliveryMode}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2 border-t border-[var(--color-outline-variant)]">
              <span
                title={`Required scope: ${info.scope}`}
                className="inline-flex items-center gap-1 font-mono text-[10px] text-[var(--color-on-surface-variant)] truncate max-w-full"
              >
                <Lock className="size-2.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{info.scope}</span>
              </span>
              {latestReceipt ? (
                <span className="ember-badge ember-badge-info min-h-[18px] px-1.5 text-[10px] shrink-0">
                  {latestReceipt.status === 'published' ? 'Uploaded' : latestReceipt.status.replace('_', ' ')}
                </span>
              ) : !isReady && onOpenPublishingAdmin ? (
                <button
                  type="button"
                  onClick={onOpenPublishingAdmin}
                  className="ember-link inline-flex items-center gap-1 text-[11px] font-semibold shrink-0 cursor-pointer"
                >
                  <Settings2 className="size-3" aria-hidden="true" />
                  Connect
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
