import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, Loader2, Minus } from 'lucide-react';
import type { MediaProbeReport, QaCheck, RequalifyResult } from '../types/media';
import { requalifyMaster } from '../utils/mediaQaApi';
import { pushErrorToast } from '../utils/toast';
import { checkFailed, checkResult, editAdvice, groupChecks, needsRequalify, qaAnnouncement, qaEvidence, qaSummary, resultLabel } from '../utils/fileQaView';
import { Gauge } from './aicanvas/andromeda/components/Gauge';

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
      data-status={result}
      data-passed={result === 'not_assessed' ? undefined : String(result === 'pass')}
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
        <span className="studio-qa-label" aria-hidden="true">Measured</span>
        {measured}
        {check.secondary && (
          <span className="block text-xs text-[var(--color-on-surface-variant)]">{check.secondary}</span>
        )}
      </td>
      <td className="py-3 px-4 align-top text-sm tabular-nums text-[var(--color-on-surface-variant)]">
        <span className="studio-qa-label" aria-hidden="true">Target</span>
        {check.requirement}
      </td>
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
  const { allPassed } = qaSummary(report);
  const summary = qaEvidence(report.qaChecks);
  const requalify = needsRequalify(report);
  const { passed:measuredPassed, total:measuredTotal, percent:measuredPct } = qaEvidence(measured);
  const { passed:formatPassed, total:formatTotal, percent:formatPct } = qaEvidence(format);
  const overallPct = summary.percent;
  const advice = summary.manual.length ? editAdvice(report.qaChecks) : [];

  return (
    <section className="studio-qa ember-card p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]">File QA</h2>
          <p className="text-sm text-[var(--color-on-surface-variant)]">{report.qaChecks.length} checks on the finished video.</p>
        </div>
        <span className={`ember-badge ${allPassed ? 'ember-badge-success' : 'ember-badge-error'}`}>
          {summary.label}
        </span>
      </div>

      {advice.length > 0 && (
        <div data-testid="qa-edit-advice" className="rounded-xl border border-[var(--color-outline-variant)] p-3 text-sm">
          <strong>How to fix this edit</strong>
          <ul className="list-disc pl-5 mt-1 space-y-1">{advice.map(text=><li key={text}>{text}</li>)}</ul>
        </div>
      )}
      {summary.manual.length>0 && <div data-testid="qa-manual-review" className="rounded-xl border border-[var(--color-outline-variant)] p-3 text-sm space-y-1">
        <strong>Check these in the video</strong>
        <p>{summary.manual.map(check=>check.label).join(' · ')}</p>
        <p className="text-xs text-[var(--color-on-surface-variant)]">Verio Forge can’t verify these details from this file. Watch the full edit and check captions and required wording before publishing.</p>
      </div>}
      <div className="studio-qa-totals grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-[var(--radius-md)] border border-[var(--color-outline-variant)] bg-[var(--color-surface-container-low)] p-3">
        <div className="flex items-center gap-3">
          <Gauge
            value={overallPct}
            max={100}
            size="sm"
            variant={allPassed ? 'accent' : 'fault'}
            style={allPassed ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
            unit="%"
            label="ALL"
            ariaLabel={`Assessed file checks ${summary.passed} of ${summary.total} checks passed (${overallPct}%)`}
          />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--color-on-surface)]">Assessed</p>
            <p className="text-xs ember-data text-[var(--color-on-surface-variant)]">
              {summary.passed}/{summary.total} passed
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Gauge
            value={measuredPct}
            max={100}
            size="sm"
            variant={measuredPassed === measuredTotal ? 'accent' : 'warning'}
            style={measuredPassed === measuredTotal ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
            unit="%"
            label="MEAS"
            ariaLabel={`Measured QA ${measuredPassed} of ${measuredTotal} checks passed (${measuredPct}%)`}
          />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--color-on-surface)]">Measurements</p>
            <p className="text-xs ember-data text-[var(--color-on-surface-variant)]">
              {measuredPassed}/{measuredTotal} passed
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Gauge
            value={formatPct}
            max={100}
            size="sm"
            variant={formatPassed === formatTotal ? 'accent' : 'fault'}
            style={formatPassed === formatTotal ? ({ '--andromeda-accent-300': 'var(--color-success)' } as React.CSSProperties) : undefined}
            unit="%"
            label="FMT"
            ariaLabel={`Format QA ${formatPassed} of ${formatTotal} checks passed (${formatPct}%)`}
          />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--color-on-surface)]">Format</p>
            <p className="text-xs ember-data text-[var(--color-on-surface-variant)]">
              {formatPassed}/{formatTotal} container specs
            </p>
          </div>
        </div>
      </div>

      {/* Open while something failed; a clean result needs no reading. */}
      <details open={!allPassed}>
        <summary className="cursor-pointer text-sm font-semibold text-[var(--color-primary-strong)]">Show every file check</summary>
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
      </details>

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
