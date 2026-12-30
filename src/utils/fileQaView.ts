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

/**
 * The QA gate allows missing studio-only metadata on flattened footage.
 * Only an actual pass belongs in the measured success count.
 */
export function qaEvidence(checks: readonly QaCheck[]) {
  const manual = checks.filter(check=>checkResult(check)==='not_assessed');
  const passed = checks.filter(check=>checkResult(check)==='pass').length;
  const total = checks.length-manual.length;
  const percent = total ? Math.round(100*passed/total) : 0;
  const label = manual.length
    ? [passed+' passed', total>passed ? (total-passed)+(total-passed===1?' needs attention':' need attention') : '',manual.length+' not assessed'].filter(Boolean).join(' · ')
    : passed+' of '+total+' checks passed';
  return {manual,passed,total,percent,label};
}

export function qaAnnouncement(report: Pick<MediaProbeReport, 'qaChecks'>): { status: string; alert: string } {
  const { allPassed } = qaSummary(report);
  const {label,manual} = qaEvidence(report.qaChecks);
  if (allPassed && manual.length) return {status: 'File QA finished. '+label+'. Check '+manual.map(c=>c.label).join(', ')+' manually.',alert:''};
  if (allPassed) return { status: 'File QA finished: '+label+'.', alert: '' };
  const names = report.qaChecks.filter(checkFailed).map((check) => check.label).join(', ');
  return { status: '', alert: `File QA failed: ${names}.` };
}

/** True for pre-measured-QA masters and for reports where a measurement could not run (D-17, D-18). */
export function needsRequalify(report: Pick<MediaProbeReport, 'qaChecks' | 'qaSchema'>): boolean {
  return report.qaSchema === undefined || report.qaChecks.some((check) => check.status === 'not_measured');
}


/** A level or format adjustment cannot repair timing or missing sound.
 * Suggest only remedies for the actual failures on an uploaded master. */
export function editAdvice(checks: readonly QaCheck[]) {
  const failed = new Set(checks.filter(c => checkResult(c) === 'fail').map(c => c.id));
  const advice: string[] = [];
  if (failed.has('bin-duration'))
    advice.push('Adjust the cut in your editor to match the duration shown below.');
  if (failed.has('bin-speech-start') || failed.has('bin-silence'))
    advice.push('Review the start and each cut for missing sound or long pauses. Adjust the mix in your editor before exporting again.');
  if (failed.has('bin-resolution'))
    advice.push('Export a 1080 × 1920 portrait frame, or choose Normalize when replacing the video. Check the crop afterward.');
  else if (failed.has('bin-codec') || failed.has('bin-fps'))
    advice.push('Export an MP4 with H.264 video at 30 fps and AAC audio, or choose Normalize when replacing the video.');
  if (failed.has('bin-bitrate') || failed.has('bin-loudness'))
    advice.push('Export from the original project at 7 Mbps and −14 LUFS. For a 1080 × 1920 MP4 or WebM with audio up to 192 MiB, choose Replace video and select Optimize volume and bitrate to prepare a copy.');
  return advice;
}
