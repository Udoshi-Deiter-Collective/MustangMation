/**
 * The optional claims check: the AI critic's warnings about over-certain wording, and who reviewed or skipped them.
 *
 * It never blocks anything. publishGate.ts does not read it, and nothing here is stored except the decision row in the
 * approvals ledger; whether that decision still holds is recomputed from the run each time.
 */
import type { ClaimFlag, ProductionRun } from '../../src/types/pipeline';
import type { ClaimsCheckView, ClaimWarningView } from '../../src/types/provenance';
import { claimLocationLabel, quotePresent, segmentText } from '../../src/utils/claimLint';
import type { ApprovalRecord } from './approvals';
import { sha256Canonical } from './revisions';

interface LiveWarning {
  flag: ClaimFlag;
  text: string;
}

function liveWarnings(run: ProductionRun): LiveWarning[] {
  const byKey = new Map<string, LiveWarning>();
  for (const flag of [...(run.stage3?.claimFlags ?? []), ...(run.stage5?.claimFlags ?? [])]) {
    const text = segmentText(run, flag.location);
    // Once the wording is gone the warning is dealt with.
    if (text !== null && quotePresent(text, flag.quote)) byKey.set(flag.key, { flag, text });
  }
  return [...byKey.values()];
}

export function claimWarnings(run: ProductionRun): ClaimWarningView[] {
  return liveWarnings(run).map(({ flag }) => ({
    key: flag.key, locationLabel: claimLocationLabel(flag.location), quote: flag.quote, issue: flag.issue,
    suggestion: flag.suggestion ?? null,
  }));
}

/** One hash per current warning, over the warning and the text it is about. */
export function coveredWarnings(run: ProductionRun): string[] {
  return liveWarnings(run).map(({ flag, text }) => sha256Canonical({ key: flag.key, text })).sort();
}

/** Identifies exactly the warnings an editor was shown; null when there are none. */
export function claimsWarningsRevision(run: ProductionRun): string | null {
  const covered = coveredWarnings(run);
  return covered.length > 0 ? sha256Canonical({ v: 'claims-check-1', covered }) : null;
}

/** Holds while every current warning was among those decided on, so edits elsewhere do not reopen it. */
export function claimsDecisionHolds(run: ProductionRun, details: Record<string, unknown>): boolean {
  if (!Array.isArray(details.warnings)) return false;
  const decided = new Set<unknown>(details.warnings);
  return coveredWarnings(run).every((hash) => decided.has(hash));
}

export function claimsCheckView(run: ProductionRun, latest: ApprovalRecord | null): ClaimsCheckView {
  return {
    revision: claimsWarningsRevision(run),
    warnings: claimWarnings(run),
    decision: latest && claimsDecisionHolds(run, latest.details)
      ? { kind: latest.details.skipped === true ? 'skipped' : 'reviewed', byLabel: latest.approvedByLabel, at: latest.approvedAt.toISOString() }
      : null,
  };
}
