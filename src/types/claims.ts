import type { ClaimFlagSource, ClaimLocation, ResearchCitation } from './pipeline';

export type ClaimPart = 'research' | 'script' | 'labels' | 'package';
export type LinkCheckVerdict = 'ok' | 'http_error' | 'timeout' | 'dns' | 'blocked' | 'tls' | 'too_many_redirects' | 'invalid' | 'not_checked';

export interface LinkCheckView { url: string; verdict: LinkCheckVerdict; status: number | null; checkedAt: string | null }
export interface LinkCheckResponse { results: LinkCheckView[]; summary: { ok: number; dead: number; notChecked: number } }

export interface ClaimFlagView {
  key: string;
  source: ClaimFlagSource;
  location: ClaimLocation;
  locationLabel: string;
  quote: string;
  issue: string;
  suggestion: string | null;
  state: 'open' | 'fixed' | 'acknowledged';
  acknowledgement: { reason: string; byLabel: string; at: string } | null;
}

export interface ClaimsStatView { index: number; value: string; label: string; citations: ResearchCitation[]; unsourced: boolean }
/** reason 10..300 chars (UI-SPEC) */
export interface ClaimAcknowledgementInput { key: string; reason: string }
export interface ClaimAcknowledgementRecord { key: string; quote: string; locationLabel: string; reason: string }

export interface ClaimsSignOffDetails {
  parts: Record<ClaimPart, string>;
  unsourcedStats: { index: number; value: string; label: string }[];
  acknowledgements: ClaimAcknowledgementRecord[];
  linkChecks: LinkCheckView[];
  citationCount: number;
  fixedFlagCount: number;
  /** True when an editor explicitly skipped the claims step instead of signing off each item. */
  skipped?: boolean;
}

export interface ClaimsReview {
  topicId: number;
  topicCode: string;
  /** false: "Nothing to sign off yet" */
  hasContent: boolean;
  /** claims revision to sign; null when hasContent is false */
  revision: string | null;
  stats: ClaimsStatView[];
  flags: ClaimFlagView[];
  openFlagCount: number;
  unsourcedCount: number;
  signedOff: { byLabel: string; at: string; revision: string; current: boolean; details: ClaimsSignOffDetails } | null;
}

export type FindCitationsMode = 'unsourced' | 'all';

export interface FindCitationsRequest {
  mode?: FindCitationsMode;
  statIndices?: number[];
}

export interface FindCitationsResponse {
  review: ClaimsReview;
  addedCount: number;
  matchedStats: number;
  totalTargetStats: number;
  provider: string;
  groundingStatus: 'grounded' | 'no_sources';
  linkChecks: LinkCheckView[];
}
