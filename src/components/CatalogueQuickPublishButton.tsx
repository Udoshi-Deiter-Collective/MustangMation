import { Loader2, Send } from 'lucide-react';
import { useTopicProvenance } from '../hooks/useTopicProvenance';
import type { ProductionRun } from '../types/pipeline';
import { masterPublishState } from '../utils/productionRun';

const CHECK_FAILED = 'Could not check that the master is current. Open Stage 5 to publish.';

/**
 * The Catalogue's quick publish, gated like Stage 5 (P3 CR-02): it stays disabled until this topic's provenance has
 * loaded and says the master is current, so a stale master is never offered. The server refuses it anyway.
 */
export function CatalogueQuickPublishButton({ topicId, run, readyCount, uploading, disabled, onPublish }: {
  topicId: number;
  run: ProductionRun;
  readyCount: number;
  uploading: boolean;
  disabled: boolean;
  onPublish: () => void;
}) {
  const { provenance, error } = useTopicProvenance(topicId, run.updatedAt);
  const gate = masterPublishState(run, topicId, provenance);
  const blockedReason = gate.publishable ? null : error !== null && provenance === null ? CHECK_FAILED : gate.reason;

  return (
    <button
      type="button"
      disabled={disabled || !gate.publishable}
      aria-busy={uploading}
      title={blockedReason ?? `Upload this master to ${readyCount} connected platform${readyCount === 1 ? '' : 's'}`}
      data-testid={`catalogue-publish-${topicId}`}
      onClick={() => {
        if (gate.publishable) onPublish();
      }}
      className="btn btn-secondary btn-sm"
    >
      {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
      {uploading ? 'Uploading…' : `Publish (${readyCount})`}
    </button>
  );
}
