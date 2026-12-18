import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApprovalStage, TopicProvenance } from '../types/provenance';
import { toErrorNotice } from '../utils/apiError';
import { approveStageApi, fetchTopicProvenance } from '../utils/provenanceApi';
import { approveToast } from '../utils/provenanceView';
import { pushToast } from '../utils/toast';

export interface UseTopicProvenance {
  provenance: TopicProvenance | null;
  loading: boolean;
  error: unknown | null;
  refresh: () => void;
  approve: (stage: ApprovalStage) => Promise<boolean>;
  approving: ApprovalStage | null;
}

/**
 * Callers pass a refreshKey that changes when the run or its jobs change (run updatedAt + finished-job count), so
 * this hook stays independent of the jobs store.
 */
export function useTopicProvenance(topicId: number | null, refreshKey: unknown): UseTopicProvenance {
  const [provenance, setProvenance] = useState<TopicProvenance | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const [approving, setApproving] = useState<ApprovalStage | null>(null);
  const [nonce, setNonce] = useState(0);
  const provenanceRef = useRef<TopicProvenance | null>(null);
  provenanceRef.current = provenance;

  useEffect(() => {
    if (topicId === null) {
      setProvenance(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fetchTopicProvenance(topicId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return;
        setProvenance(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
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
      const node = current?.chain.find((n) => n.stage === stage);
      if (topicId === null || !node?.currentRevision) return false;
      setApproving(stage);
      try {
        const next = await approveStageApi(topicId, { stage, revision: node.currentRevision });
        setProvenance(next);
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

  return { provenance, loading, error, refresh, approve, approving };
}
