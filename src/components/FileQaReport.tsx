import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, Loader2, Minus } from 'lucide-react';
import type { MediaProbeReport, QaCheck, RequalifyResult } from '../types/media';
import { requalifyMaster } from '../utils/mediaQaApi';
import { pushErrorToast } from '../utils/toast';
import { checkFailed, checkResult, groupChecks, needsRequalify, qaAnnouncement, qaSummary, resultLabel } from '../utils/fileQaView';

interface FileQaReportProps {
  topicId: number;
  report: MediaProbeReport | null;
  versionLabel: string | null;
  onRequalified: (result: RequalifyResult) => void;
}

function ResultBadge({ check }: { check: QaCheck }) {
  const result = checkResult(check);
  const tone = result === 'pass' ? 'ember-badge-success' : result === 'not_assessed' ? 'ember-badge-neutral' : 'ember-badge-error';
  const Icon = result === 'pass' ? CircleCheck : result === 'not_assessed' ? Minus : CircleX;
  return (
    <span className={`ember-badge ${tone} inline-flex items-center gap-1`}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      {resultLabel(check)}
    </span>
  );
}

function CheckRow({ check }: { check: QaCheck }) {
  const failed = checkFailed(check);
  const result = checkResult(check);
  const measured = result === 'not_assessed' && !check.measured ? 'Not assessed (uploaded file)' : check.measured;
  return (
    <tr
      data-testid="file-check"
      data-check-id={check.id}
      data-passed={String(!failed)}
      className={`max-md:flex max-md:flex-col max-md:gap-1 border-t border-[var(--color-outline-variant)] ${
        failed ? 'border-l-2 border-l-[var(--color-error)]' : ''
      }`}
    >
      <th scope="row" className="py-3 px-4 text-left align-top text-sm font-semibold text-[var(--color-on-surface)]">
        {check.label}
        {failed && check.detail && (
          <p className="mt-1 text-sm font-normal text-[var(--color-error)]">{check.detail}</p>
        )}
      </th>
      <td className="py-3 px-4 align-top text-sm tabular-nums min-w-[96px] text-[var(--color-on-surface)]">
        {measured}
        {check.secondary && (
          <span className="block text-xs text-[var(--color-on-surface-variant)]">{check.secondary}</span>
        )}
      </td>
      <td className="py-3 px-4 align-top text-sm tabular-nums text-[var(--color-on-surface-variant)]">{check.requirement}</td>
      <td className="py-3 px-4 align-top"><ResultBadge check={check} /></td>
    </tr>
  );
}

function GroupHeader({ title }: { title: string }) {
  return (
    <tr>
      <td colSpan={4} className="pt-4 pb-1 px-4">
        <span className="ember-overline text-[var(--color-on-surface-variant)]">{title}</span>
      </td>
    </tr>
  );
}

export function FileQaReport({ topicId, report, versionLabel, onRequalified }: FileQaReportProps) {
  const [running, setRunning] = useState(false);
  const [announcement, setAnnouncement] = useState<{ status: string; alert: string }>({ status: '', alert: '' });

  useEffect(() => {
    setAnnouncement(report ? qaAnnouncement(report) : { status: '', alert: '' });
  }, [report]);

  const rerun = async () => {
    if (running) return;
    setRunning(true);
    try {
      onRequalified(await requalifyMaster(topicId));
    } catch (err) {
      pushErrorToast(err, 'Could not re-run QA.');
    } finally {
      setRunning(false);
    }
  };

  if (!report) {
    return (
      <section className="ember-card p-6 space-y-2">
        <h2 className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">File QA</h2>
        <p className="text-sm font-semibold text-[var(--color-on-surface)]">No file QA yet</p>
        <p className="text-sm text-[var(--color-on-surface-variant)]">
          Render a master to measure loudness, speech start, proof timing and safe zones.
        </p>
      </section>
    );
  }

  const { measured, format } = groupChecks(report);
  const summary = qaSummary(report);
  const requalify = needsRequalify(report);

  return (
    <section className="ember-card p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">File QA</h2>
          <p className="text-sm text-[var(--color-on-surface-variant)]">Measured on the rendered file, not on the storyboard.</p>
        </div>
        <span className={`ember-badge ${summary.allPassed ? 'ember-badge-success' : 'ember-badge-error'}`}>
          {summary.passed} of {summary.total} checks passed
        </span>
      </div>

      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="File QA results table">
        <table className="w-full text-left border-collapse">
          <caption className="sr-only">File QA results for version {versionLabel ?? 'unknown'}</caption>
          <thead className="max-md:sr-only">
            <tr className="text-xs text-[var(--color-on-surface-variant)]">
              <th scope="col" className="py-2 px-4 font-semibold">Check</th>
              <th scope="col" className="py-2 px-4 font-semibold">Measured</th>
              <th scope="col" className="py-2 px-4 font-semibold">Target</th>
              <th scope="col" className="py-2 px-4 font-semibold">Result</th>
            </tr>
          </thead>
          <tbody data-testid="file-checks" className="max-md:block">
            {measured.length > 0 && <GroupHeader title="Measured checks" />}
            {measured.map((check) => <CheckRow key={check.id} check={check} />)}
            {format.length > 0 && <GroupHeader title="Format checks" />}
            {format.map((check) => <CheckRow key={check.id} check={check} />)}
          </tbody>
        </table>
      </div>

      {requalify && (
        <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--color-outline-variant)]">
          <p className="text-sm text-[var(--color-on-surface-variant)] flex-1 min-w-[240px]">
            This master was checked before measured QA, or a check could not run. Re-run QA measures the existing file again at no cost.
          </p>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void rerun()} disabled={running} aria-busy={running}>
            {running && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            Re-run QA
          </button>
        </div>
      )}

      <p role="status" className="sr-only">{announcement.status}</p>
      <p role="alert" className="sr-only">{announcement.alert}</p>
    </section>
  );
}
