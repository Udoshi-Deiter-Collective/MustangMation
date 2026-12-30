import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, CheckCircle2, Copy, ExternalLink, Loader2, Send, Settings2 } from 'lucide-react';
import type { PublishPlatformId } from '../types/admin';
import type { PublishReceipt, PublishingPackage } from '../types/pipeline';
import { publishText } from '../utils/platformCopy';
import { receiptNextStep } from '../utils/publishOutcome';
import { latestReceipt } from '../utils/stageActions';
import { pushToast } from '../utils/toast';
import { PLATFORM_SCOPE_INFO } from './PublishCheckpointDialog';

export const RECEIPT_STATUS_META: Record<PublishReceipt['status'], { label: string; cls: string }> = {
  unlisted_checking: { label: 'Unlisted · Checking', cls: 'ember-badge-info' },
  private: { label: 'Private', cls: 'ember-badge-neutral' },
  draft: { label: 'Draft', cls: 'ember-badge-warning' },
  published: { label: 'Published', cls: 'ember-badge-success' },
  failed: { label: 'Failed', cls: 'ember-badge-error' },
};

/** How to make one upload public. Renders nothing for an upload that is already live. */
export function PublishNextStep({ receipt, named = false }: { receipt: PublishReceipt; named?: boolean }) {
  const step = receiptNextStep(receipt);
  if (!step) return null;
  return (
    <li className="text-xs leading-5 text-[var(--color-on-surface)]">
      <strong className="font-semibold">{named ? receipt.platform : 'To make it public'}:</strong> {step.text}
      {step.link && (
        <>
          {' '}
          <a href={step.link.href} target="_blank" rel="noreferrer" className="font-semibold underline">{step.link.label}</a>
        </>
      )}
    </li>
  );
}

interface PlatformCopy {
  id: PublishPlatformId;
  fields: { label: string; text: string }[];
  note: string;
  /** What Copy puts on the clipboard. */
  clipboard: string;
}

function platformCopy(pkg: PublishingPackage): PlatformCopy[] {
  const { tiktok, youtubeShorts, instagramReels, facebookReels } = pkg;
  return [
    {
      id: 'tiktok',
      fields: [{ label: 'Caption', text: tiktok.caption }, { label: 'Pinned comment', text: tiktok.pinnedComment }],
      note: tiktok.pinnedComment ? 'Pin the comment yourself after posting.' : '',
      clipboard: !tiktok.pinnedComment ? tiktok.caption : `${tiktok.caption}\n\nPinned comment: ${tiktok.pinnedComment}`,
    },
    {
      id: 'youtube',
      fields: [{ label: 'Title', text: youtubeShorts.title }, { label: 'Description', text: youtubeShorts.description }],
      note: !youtubeShorts.relatedVideoLink ? '' : `Related video: ${youtubeShorts.relatedVideoLink}`,
      clipboard: youtubeShorts.title + '\n\n' + publishText(pkg, 'youtube'),
    },
    {
      id: 'instagram',
      fields: [{ label: 'Caption', text: instagramReels.caption }],
      note: `Cover frame: ${instagramReels.coverFrameSpec}`,
      clipboard: instagramReels.caption,
    },
    {
      id: 'facebook',
      fields: [{ label: 'Caption', text: facebookReels.caption }],
      note: `Fast Track: day ${facebookReels.fastTrackSlotDay} of 30`,
      clipboard: facebookReels.caption,
    },
  ];
}

interface PlatformPublishCardsProps {
  pkg: PublishingPackage;
  receipts?: PublishReceipt[];
  readiness?: Record<PublishPlatformId, boolean>;
  /** Why the video cannot be published yet; null when it can. */
  blockedReason: string | null;
  publishing: PublishPlatformId | 'all' | null;
  onPublish: (id: PublishPlatformId) => void;
  onConnect?: () => void;
}

/** One card per platform: whether it is connected, what will be posted, and what happened to the last upload. */
export function PlatformPublishCards({ pkg, receipts, readiness, blockedReason, publishing, onPublish, onConnect }: PlatformPublishCardsProps) {
  const [copied, setCopied] = useState<PublishPlatformId | null>(null);
  const reset = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  const copy = async (id: PublishPlatformId, label: string, text: string) => {
    window.clearTimeout(reset.current);
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      pushToast('Copied the ' + label + ' text.', 'success');
      reset.current = window.setTimeout(() => setCopied(null), 1500);
    } catch {
      pushToast('Clipboard access is unavailable. Select the post text and copy it manually.', 'error');
    }
  };

  return (
    <div data-testid="platform-cards" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {platformCopy(pkg).map(({ id, fields, note, clipboard }) => {
        const { label } = PLATFORM_SCOPE_INFO[id];
        const connected = Boolean(readiness?.[id]);
        const receipt = latestReceipt(receipts, id);
        const sent = receipt !== null && receipt.status !== 'failed';
        let action: ReactNode = null;
        if (connected) {
          action = (
            <button
              type="button"
              disabled={blockedReason !== null || publishing !== null}
              aria-busy={publishing === id}
              title={blockedReason ?? undefined}
              onClick={() => onPublish(id)}
              className={sent ? 'btn btn-ghost btn-sm' : 'btn btn-outline btn-sm'}
            >
              {publishing === id ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Send className="size-3.5" aria-hidden="true" />}
              {sent ? 'Publish again' : `Publish to ${label}`}
            </button>
          );
        } else if (onConnect) {
          action = (
            <button type="button" onClick={onConnect} className="btn btn-outline btn-sm">
              <Settings2 className="size-3.5" aria-hidden="true" />
              Connect {label}
            </button>
          );
        }
        return (
          <article key={id} data-testid={`platform-card-${id}`} className="ember-card p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-[var(--color-on-surface)]">{label}</h3>
              {receipt ? (
                <span className={`ember-badge ${RECEIPT_STATUS_META[receipt.status].cls}`}>{RECEIPT_STATUS_META[receipt.status].label}</span>
              ) : (
                <span className={`ember-badge ${connected ? 'ember-badge-success' : 'ember-badge-neutral'}`}>
                  {connected && <CheckCircle2 className="size-3" aria-hidden="true" />}
                  {connected ? 'Connected' : 'Not connected'}
                </span>
              )}
            </div>
            {receipt && (
              <div className="space-y-1">
                {receipt.message && <p className="text-xs text-[var(--color-on-surface-variant)] break-words">{receipt.message}</p>}
                <ul><PublishNextStep receipt={receipt} /></ul>
                {receipt.url && (
                  <a href={receipt.url} target="_blank" rel="noreferrer" className="ember-link inline-flex items-center gap-1 text-xs font-semibold">
                    Open the post
                    <ExternalLink className="size-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}
            {fields.filter(field=>field.text).map((field) => (
              <div key={field.label}>
                <p className="text-xs font-semibold text-[var(--color-on-surface-variant)]">{field.label}</p>
                <p className="mt-1 text-sm leading-5 text-[var(--color-on-surface)] break-words whitespace-pre-line" dir="auto">{field.text}</p>
              </div>
            ))}
            <div className="mt-auto pt-3 border-t border-[var(--color-outline-variant)] flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-[var(--color-on-surface-variant)] min-w-0 break-words">{note}</p>
              <div className="flex items-center gap-1.5 ml-auto">
                <button type="button" onClick={() => copy(id, label, clipboard)} className="btn btn-ghost btn-sm">
                  {copied === id
                    ? <Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
                    : <Copy className="size-3.5" aria-hidden="true" />}
                  {copied === id ? 'Copied' : 'Copy text'}
                </button>
                {action}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
