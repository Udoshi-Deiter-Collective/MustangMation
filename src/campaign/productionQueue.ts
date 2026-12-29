import type { ProductionRun, TopicItem } from '../types/pipeline';
import type { TopicProvenance } from '../types/provenance';
import type { ReferenceDraft } from '../utils/scriptReferences';
import { finishedStages } from '../utils/stageActions';
import { canRecordPublication, isExternalRun, masterPublishState } from '../utils/productionRun';

/** A new workspace requires an addressable topic. It isn't an assignment until it is used. */
export function productionQueue(
  topics: TopicItem[],
  runs: Record<number, ProductionRun>,
  references: Record<number, ReferenceDraft>,
  scheduled: readonly { topicId: number }[],
) {
  const draft = references[1];
  if (runs[1] || draft?.notes || draft?.files.length || draft?.links?.length || scheduled.some((s) => s.topicId === 1))
    return topics;
  return topics.filter(
    (t) =>
      !(
        t.id === 1 &&
        t.topicCode === '001' &&
        t.pillarId === 1 &&
        !t.archived &&
        !t.bumpedReason &&
        t.status === 'queued' &&
        t.title === 'Untitled brief' &&
        t.learningPearl === ''
      ),
  );
}

/** A saved voice configuration or caption draft can exist well before a master is ready. */
export function productionProgress(
  topic: TopicItem,
  run: ProductionRun | undefined,
  banList: string[],
  provenance?: TopicProvenance | null,
) {
  const ledger = provenance?.topicId === topic.id ? provenance : null;
  const uploaded = isExternalRun(run);
  const published = topic.status === 'published';
  const hasScript = Boolean(run?.stage2);
  const storyboardApproved =
    run?.stage3?.verificationStatus === 'approved' &&
    (!ledger || ledger.chain.find((node) => node.stage === 'storyboard')?.state === 'approved');
  const videoReady = masterPublishState(run, topic.id, ledger).publishable && canRecordPublication(run, banList);
  const ready = finishedStages({ hasScript, storyboardApproved, videoReady, published });
  const stage: 2 | 3 | 4 | 5 =
    published || videoReady ? 5 : uploaded ? 4 : !hasScript ? 2 : !storyboardApproved ? 3 : 4;
  return { ready, stage, count: Object.values(ready).filter(Boolean).length };
}

/** Search has the approval record for the open production only. An imported
 * "approved" flag can survive a copy without its approval. Resolve other
 * productions on demand, with their review screen as the offline fallback. */
export function briefSearchTarget(
  topic: TopicItem,
  run: ProductionRun | undefined,
  banList: string[],
  provenance?: TopicProvenance | null,
) {
  const stage = productionProgress(topic, run, banList, provenance).stage;
  if (stage !== 4 || !run || provenance?.topicId === topic.id || (isExternalRun(run) && !run.stage4?.masterRender)) {
    return { topic, stage };
  }
  const review = isExternalRun(run) ? (4 as const) : (3 as const);
  return {
    topic,
    stage: review,
    verify: {
      key: String(topic.id) + '/' + run.updatedAt,
      stageFor: (ledger: TopicProvenance | null) =>
        ledger?.topicId === topic.id ? productionProgress(topic, run, banList, ledger).stage : review,
    },
  };
}
