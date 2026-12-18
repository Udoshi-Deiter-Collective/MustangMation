import type { MediaProbeReport, QaCheck } from '../types/media';

export type QaResult = 'pass' | 'fail' | 'not_measured' | 'not_assessed';

/** Effective verdict of one check; legacy checks without a status fall back to `passed`. */
export function checkResult(check: QaCheck): QaResult {
  if (check.status) return check.status;
  return check.passed ? 'pass' : 'fail';
}

export function resultLabel(check: QaCheck): string {
  switch (checkResult(check)) {
    case 'pass': return 'Passed';
    case 'fail': return 'Failed';
    case 'not_measured': return 'Not measured';
    case 'not_assessed': return 'Not assessed';
  }
}

/** A check counts as failed unless it passed or was legitimately not assessable (uploaded file). */
export function checkFailed(check: QaCheck): boolean {
  const result = checkResult(check);
  return result === 'fail' || result === 'not_measured';
}

export function groupChecks(report: Pick<MediaProbeReport, 'qaChecks'>): { measured: QaCheck[]; format: QaCheck[] } {
  const measured: QaCheck[] = [];
  const format: QaCheck[] = [];
  for (const check of report.qaChecks) (check.group === 'measured' ? measured : format).push(check);
  return { measured, format };
}

export function qaSummary(report: Pick<MediaProbeReport, 'qaChecks'>): { passed: number; total: number; allPassed: boolean } {
  const total = report.qaChecks.length;
  const passed = report.qaChecks.filter((check) => !checkFailed(check)).length;
  return { passed, total, allPassed: passed === total };
}

export function qaAnnouncement(report: Pick<MediaProbeReport, 'qaChecks'>): { status: string; alert: string } {
  const { passed, total, allPassed } = qaSummary(report);
  if (allPassed) return { status: `File QA finished: ${passed} of ${total} checks passed.`, alert: '' };
  const names = report.qaChecks.filter(checkFailed).map((check) => check.label).join(', ');
  return { status: '', alert: `File QA failed: ${names}.` };
}

/** True for pre-measured-QA masters and for reports where a measurement could not run (D-17, D-18). */
export function needsRequalify(report: Pick<MediaProbeReport, 'qaChecks' | 'qaSchema'>): boolean {
  return report.qaSchema === undefined || report.qaChecks.some((check) => check.status === 'not_measured');
}
