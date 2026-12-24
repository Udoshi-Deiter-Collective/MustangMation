import { useCallback, useEffect, useRef, useState } from 'react';
import type { TopicProvenance } from '../types/provenance';
import { fetchTopicProvenance } from '../utils/provenanceApi';
import { createResponseOrder, provenanceForTopic } from '../utils/provenanceView';

export interface UseTopicProvenance {
  provenance: TopicProvenance | null;
  loading: boolean;
  error: unknown | null;
  refresh: () => void;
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
  const [nonce, setNonce] = useState(0);
  const shown = provenanceForTopic(provenance, topicId);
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

  return {
    provenance: shown,
    loading,
    error: errorTopicId === topicId ? error : null,
    refresh,
  };
}
