import type { ClaimFlagView, ClaimsReview, LinkCheckView } from '../types/claims';

export interface FlagBadge { label: string; tone: 'warning' | 'success' | 'neutral' }

const DEAD_TEXT: Record<string, string> = {
  timeout: 'Dead link · timed out',
  dns: 'Dead link · address not found',
  blocked: 'Dead link · blocked address',
  tls: 'Dead link · secure connection failed',
  too_many_redirects: 'Dead link · too many redirects',
  invalid: 'Dead link · not a web address',
};

export function linkStatusText(link: Pick<LinkCheckView, 'verdict' | 'status'>): string {
  if (link.verdict === 'ok') return 'Reachable';
  if (link.verdict === 'not_checked') return 'Not checked';
  if (link.verdict === 'http_error') {
    return link.status !== null && link.status >= 400 && link.status < 500
      ? `Dead link · ${link.status}`
      : 'Dead link · server error';
  }
  return DEAD_TEXT[link.verdict] ?? 'Not checked';
}

export function linkSummary(results: readonly Pick<LinkCheckView, 'verdict'>[], checking: boolean, total: number = results.length): string {
  if (checking) return `Checking ${total} ${total === 1 ? 'link' : 'links'}…`;
  const ok = results.filter((r) => r.verdict === 'ok').length;
  const nc = results.filter((r) => r.verdict === 'not_checked').length;
  return `${ok} reachable, ${results.length - ok - nc} dead, ${nc} not checked.`;
}

/**
 * Number of distinct URLs the link check covers. Link results are keyed by URL, so counting citations would
 * make "Checking {n} links…" disagree with the final summary whenever a URL is cited more than once.
 */
export function uniqueLinkCount(stats: readonly Pick<ClaimsReview['stats'][number], 'citations'>[]): number {
  return new Set(stats.flatMap((s) => s.citations.map((c) => c.url))).size;
}

export function flagBadge(flag: Pick<ClaimFlagView, 'state'>): FlagBadge {
  if (flag.state === 'open') return { label: 'Needs decision', tone: 'warning' };
  if (flag.state === 'fixed') return { label: 'Fixed', tone: 'success' };
  return { label: 'Acknowledged', tone: 'neutral' };
}

/**
 * Claims are reviewed and signed on the SERVER's copy of the content. While this browser still has edits the server
 * has not confirmed, the review would show (and the sign-off would record) the previous revision, so it waits.
 */
export function claimsReviewWait(sync: { status: string; pendingCount: number }): string | null {
  if (sync.pendingCount <= 0 && sync.status !== 'saving') return null;
  if (sync.status === 'offline') {
    return 'Your latest edits are not saved yet. Claims can be reviewed once they reach the server.';
  }
  return 'Saving your latest edits… Claims can be reviewed once they are saved.';
}

export function signOffHelper(review: Pick<ClaimsReview, 'hasContent' | 'openFlagCount'>): string | null {
  if (!review.hasContent) return 'Nothing to sign off yet';
  if (review.openFlagCount > 0) {
    return `Resolve ${review.openFlagCount} claim ${review.openFlagCount === 1 ? 'flag' : 'flags'} before signing off.`;
  }
  return null;
}

/** Only absolute http(s) URLs may become links; everything else renders as plain text. */
export function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function acknowledgementError(reason: string): string | null {
  const length = reason.trim().length;
  if (length < 10) return 'Write at least 10 characters.';
  if (length > 300) return 'Keep it to 300 characters.';
  return null;
}
