import type { ArtifactVersionView } from '../types/provenance';
import type { ProductionRun } from '../types/pipeline';

/** Every time this topic went out: platform receipts that did not fail, and "Mark published". */
function publishTimes(run: ProductionRun | null | undefined): number[] {
  const receipts = (run?.stage5?.receipts ?? []).filter((r) => r.status !== 'failed').map((r) => r.publishedAt);
  return [...receipts, run?.stage5?.publishedAt ?? ''].map((at) => Date.parse(at)).filter(Number.isFinite);
}

/**
 * Whether this version was the topic's current master at a time the topic was published. Publications recorded by hand,
 * or before versions were marked, name no version, so the version that was current at that moment is the one that went out.
 */
export function wasCurrentWhenPublished(
  version: Pick<ArtifactVersionView, 'status' | 'createdAt' | 'supersededAt'>, run: ProductionRun | null | undefined,
  /** Publish times recorded elsewhere (the calendar), as epoch milliseconds. */
  otherTimes: readonly number[] = [],
): boolean {
  if (version.status !== 'active' && version.status !== 'superseded') return false;
  const from = Date.parse(version.createdAt);
  const until = version.supersededAt ? Date.parse(version.supersededAt) : Infinity;
  return [...publishTimes(run), ...otherTimes].some((at) => at >= from && at < until);
}

/**
 * A topic marked published with no live receipt: nothing says which file went out, so the current one is protected.
 * With a live receipt the version that was posted is known, and a newer render that was never posted can be deleted.
 */
export function postedVersionUnknown(topicPublished: boolean, run: ProductionRun | null | undefined): boolean {
  return topicPublished && !(run?.stage5?.receipts ?? []).some((r) => r.status === 'published');
}
