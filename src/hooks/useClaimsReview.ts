import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClaimsReview, LinkCheckView } from '../types/claims';
import type { TopicProvenance } from '../types/provenance';
import { StudioApiError, toErrorNotice } from '../utils/apiError';
import { fetchClaimsReview, runLinkCheck, saveClaimAcknowledgement, signOffClaims } from '../utils/claimsApi';
import { pushToast } from '../utils/toast';

export type LinksState = 'idle' | 'checking' | 'done' | 'failed';
export type SignOffOutcome = 'ok' | 'stale' | 'no_identity' | 'error';

export interface UseClaimsReview {
  review: ClaimsReview | null;
  loading: boolean;
  error: unknown | null;
  links: Map<string, LinkCheckView> | null;
  linksState: LinksState;
  /** Set when the last link check was refused by the server cooldown. */
  linksCooldown: boolean;
  checkLinks: () => Promise<void>;
  acknowledge: (key: string, reason: string) => Promise<boolean>;
  signOff: () => Promise<SignOffOutcome>;
  /** The provenance returned by the last successful sign-off. */
  signedProvenance: TopicProvenance | null;
  reload: () => void;
}

/**
 * Loads the claims review when the sheet opens, then runs a link check (links show "Checking" on open).
 * Responses for a topic or open-session that is no longer shown are ignored via a session counter.
 */
export function useClaimsReview(topicId: number | null, open: boolean): UseClaimsReview {
  const [review, setReview] = useState<ClaimsReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const [links, setLinks] = useState<Map<string, LinkCheckView> | null>(null);
  const [linksState, setLinksState] = useState<LinksState>('idle');
  const [linksCooldown, setLinksCooldown] = useState(false);
  const [signedProvenance, setSignedProvenance] = useState<TopicProvenance | null>(null);
  const [nonce, setNonce] = useState(0);
  const sessionRef = useRef(0);
  const reviewRef = useRef<ClaimsReview | null>(null);
  reviewRef.current = review;

  const checkLinks = useCallback(async (): Promise<void> => {
    if (topicId === null) return;
    const session = sessionRef.current;
    setLinksState('checking');
    setLinksCooldown(false);
    try {
      const result = await runLinkCheck(topicId);
      if (session !== sessionRef.current) return;
      setLinks(new Map(result.results.map((r) => [r.url, r])));
      setLinksState('done');
    } catch (err) {
      if (session !== sessionRef.current) return;
      setLinksCooldown(err instanceof StudioApiError && err.code === 'LINK_CHECK_COOLDOWN');
      setLinksState('failed');
    }
  }, [topicId]);

  useEffect(() => {
    sessionRef.current += 1;
    const session = sessionRef.current;
    if (!open || topicId === null) {
      setReview(null);
      setLinks(null);
      setLinksState('idle');
      setLinksCooldown(false);
      setError(null);
      setLoading(false);
      setSignedProvenance(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchClaimsReview(topicId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted || session !== sessionRef.current) return;
        setReview(next);
        void checkLinks();
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || session !== sessionRef.current) return;
        setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted && session === sessionRef.current) setLoading(false);
      });
    return () => controller.abort();
  }, [open, topicId, nonce, checkLinks]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const acknowledge = useCallback(
    async (key: string, reason: string): Promise<boolean> => {
      if (topicId === null) return false;
      const session = sessionRef.current;
      try {
        const next = await saveClaimAcknowledgement(topicId, { key, reason });
        if (session === sessionRef.current) setReview(next);
        return true;
      } catch (err) {
        const notice = toErrorNotice(err, 'Please try again.');
        pushToast(`Could not save the acknowledgement. ${notice.message}`, 'error', { correlationId: notice.correlationId });
        return false;
      }
    },
    [topicId],
  );

  const signOff = useCallback(async (): Promise<SignOffOutcome> => {
    const current = reviewRef.current;
    if (topicId === null || !current?.revision) return 'error';
    const session = sessionRef.current;
    try {
      // Only the revision on screen is ever signed.
      const provenance = await signOffClaims(topicId, current.revision);
      if (session === sessionRef.current) setSignedProvenance(provenance);
      pushToast('Claims signed off.', 'success');
      return 'ok';
    } catch (err) {
      if (err instanceof StudioApiError) {
        if (err.status === 409 && (err.code === 'APPROVAL_STALE' || err.code === 'CLAIM_FLAGS_OPEN')) {
          setNonce((n) => n + 1);
          return 'stale';
        }
        if (err.status === 403 && err.code === 'APPROVER_REQUIRED') return 'no_identity';
      }
      const notice = toErrorNotice(err, 'Please try again.');
      pushToast(`Could not sign off. ${notice.message}`, 'error', { correlationId: notice.correlationId });
      return 'error';
    }
  }, [topicId]);

  return { review, loading, error, links, linksState, linksCooldown, checkLinks, acknowledge, signOff, signedProvenance, reload };
}
