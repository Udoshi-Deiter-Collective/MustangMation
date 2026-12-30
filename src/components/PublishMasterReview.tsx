import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Download } from 'lucide-react';
import { MEASURED_QA_SCHEMA, type MasterRenderResult } from '../types/media';

export function PublishMasterReview({ master, simple }: { master: MasterRenderResult; simple: boolean }) {
  const { report } = master;
  const [unplayable, setUnplayable] = useState(false);
  return (
    <div
      className="studio-publish-preview ember-card flex flex-col items-center gap-3 p-4"
      data-testid="publish-preview"
    >
      <div className="w-full flex flex-wrap items-center justify-between gap-2">
        <span className="ember-overline text-[var(--color-on-surface-variant)]">
          {report.campaign ? 'Campaign · v' + report.campaign.revision : 'Master video'}
        </span>
        <a href={master.downloadUrl} download={master.filename} className="btn btn-ghost btn-sm">
          <Download size={14} aria-hidden="true" />
          Download
        </a>
      </div>
      {unplayable ? (
        <p role="alert" className="ember-alert ember-alert-warning">
          Preview unavailable. Download the file to review the picture and sound before posting.
        </p>
      ) : (
        <video
          controls
          playsInline
          preload="metadata"
          className="w-full rounded-xl bg-black"
          aria-label={simple ? 'Uploaded video' : 'Video ready for review'}
          src={master.downloadUrl}
          style={{ aspectRatio: report.width + ' / ' + report.height }}
          onError={() => setUnplayable(true)}
        />
      )}
      <p className="ember-data text-xs text-[var(--color-on-surface-variant)]">
        {report.durationSec.toFixed(1)} s · {report.width} × {report.height} · {report.fps.toFixed(0)} fps
      </p>
      {report.qaSchema === MEASURED_QA_SCHEMA && (
        <span
          className={
            'inline-flex items-center gap-2 text-sm ' +
            (report.passedAllHardChecks ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]')
          }
        >
          {report.passedAllHardChecks ? (
            <CheckCircle2 size={16} aria-hidden="true" />
          ) : (
            <AlertTriangle size={16} aria-hidden="true" />
          )}
          {report.passedAllHardChecks ? 'File checks passed' : 'Review file checks'}
        </span>
      )}
      {report.qaChecks
        .filter((check) => !check.passed)
        .map((check) => (
          <p key={check.id} className="w-full text-xs">
            {check.label} · {check.measured}
          </p>
        ))}
    </div>
  );
}
