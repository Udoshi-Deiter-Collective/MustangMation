import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalStage, TopicProvenance } from '../types/provenance';
import { toErrorNotice } from '../utils/apiError';
import { approveStageApi, fetchTopicProvenance } from '../utils/provenanceApi';
import { skipClaims as skipClaimsApi } from '../utils/claimsApi';
import { approveToast, createResponseOrder, provenanceForTopic } from '../utils/provenanceView';
import { pushToast } from '../utils/toast';

export interface UseTopicProvenance {
  provenance: TopicProvenance | null;
  loading: boolean;
  error: unknown | null;
  refresh: () => void;
  approve: (stage: ApprovalStage) => Promise<boolean>;
  skipClaims: () => Promise<boolean>;
  approving: ApprovalStage | null;
}

/**
 * Callers pass a refreshKey that changes when the run or its jobs change (run updatedAt + finished-job count), so
 * this hook stays independent of the jobs store.
 *
 * Only the current topic's provenance is ever returned (P3 WR-03): on a topic switch the previous copy is dropped
 * before the new fetch starts, so a failed fetch leaves `provenance` null with `error` set, never another topic's data.
 */
export function useTopicProvenance(topicId: number | null, refreshKey: unknown): UseTopicProvenance {
  const [provenance, setProvenance] = useState<TopicProvenance | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const [errorTopicId, setErrorTopicId] = useState<number | null>(null);
  const [approving, setApproving] = useState<ApprovalStage | null>(null);
  const [nonce, setNonce] = useState(0);
  const shown = provenanceForTopic(provenance, topicId);
  const provenanceRef = useRef<TopicProvenance | null>(shown);
  provenanceRef.current = shown;
  const orderRef = useRef(createResponseOrder());

  useEffect(() => {
    setProvenance((current) => provenanceForTopic(current, topicId));
    if (topicId === null) {
      setError(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const ticket = orderRef.current.start();
    setLoading(true);
    fetchTopicProvenance(topicId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted || !orderRef.current.accept(ticket)) return;
        setProvenance(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !orderRef.current.accept(ticket)) return;
        setError(err);
        setErrorTopicId(topicId);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [topicId, refreshKey, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  const approve = useCallback(
    async (stage: ApprovalStage): Promise<boolean> => {
      const current = provenanceRef.current;
      // Only what is on screen for this topic is ever approved (P3 WR-02): its revision and, for media, its version.
      if (topicId === null || current?.topicId !== topicId) return false;
      const node = current.chain.find((n) => n.stage === stage);
      if (!node?.currentRevision) return false;
      const versionId = stage === 'voiceover'
        ? current.narration.activeVoiceoverVersionId ?? undefined
        : stage === 'master'
          ? current.versions.find((v) => v.kind === 'master' && v.status === 'active')?.id
          : undefined;
      const ticket = orderRef.current.start();
      setApproving(stage);
      try {
        const next = await approveStageApi(topicId, { stage, revision: node.currentRevision, ...(versionId !== undefined ? { versionId } : {}) });
        if (orderRef.current.accept(ticket)) setProvenance(next);
        pushToast(approveToast(stage), 'success');
        return true;
      } catch (err) {
        const notice = toErrorNotice(err, 'Please try again.');
        pushToast(`Could not approve. ${notice.message}`, 'error', { correlationId: notice.correlationId });
        // A stale or blocked approval means the chain moved on; reload so the editor sees the current state.
        setNonce((n) => n + 1);
        return false;
      } finally {
        setApproving(null);
      }
    },
    [topicId],
  );

  const skipClaims = useCallback(async (): Promise<boolean> => {
    const current = provenanceRef.current;
    if (topicId === null || current?.topicId !== topicId) return false;
    const ticket = orderRef.current.start();
    setApproving('claims');
    try {
      const next = await skipClaimsApi(topicId);
      if (orderRef.current.accept(ticket)) setProvenance(next);
      pushToast('Claims step skipped.', 'success');
      return true;
    } catch (err) {
      const notice = toErrorNotice(err, 'Please try again.');
      pushToast(`Could not skip claims. ${notice.message}`, 'error', { correlationId: notice.correlationId });
      setNonce((n) => n + 1);
      return false;
    } finally {
      setApproving(null);
    }
  }, [topicId]);

  return {
    provenance: shown,
    loading,
    error: errorTopicId === topicId ? error : null,
    refresh,
    approve,
    skipClaims,
    approving,
  };
}
