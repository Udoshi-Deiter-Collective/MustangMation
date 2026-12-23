import { useId, useState } from 'react';
import { ChevronDown, Download } from 'lucide-react';
import type { ProductionRun } from '../types/pipeline';
import type { ArtifactKind, ArtifactVersionView } from '../types/provenance';
import { UndoDeleteButton } from './aicanvas/delete-button';
import { builtFromLine, builtFromTitle, deleteBlockedReason, purgedText, versionBadges, type BuiltFromPart } from '../utils/provenanceView';

const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const LEGACY_CAPTION = "Made before provenance was tracked. We don't know which storyboard or voiceover produced it.";

function madeAt(iso: string): string {
  return Number.isNaN(Date.parse(iso)) ? iso : DATE_FORMAT.format(new Date(iso));
}

function Badges({ version }: { version: ArtifactVersionView }) {
  return (
    <div className="flex flex-wrap gap-1">
      {versionBadges(version).map((badge) => (
        <span key={badge.label} className={`ember-badge ember-badge-${badge.tone}`}>{badge.label}</span>
      ))}
    </div>
  );
}

function BuiltFrom({ version }: { version: ArtifactVersionView }) {
  const line = builtFromLine(version);
  if (!line) return <span className="text-xs text-[var(--color-on-surface-variant)]">Unknown</span>;
  const parts: Array<[BuiltFromPart, string | null, string]> = [
    ['storyboard', version.storyboardRevision, 'Storyboard'],
    ['voiceover', version.voiceoverRevision, 'Voiceover'],
    ['captions', version.captionRevision, 'Captions'],
  ];
  const shown = parts.filter(([, revision]) => revision);
  return (
    <span className="font-mono text-xs">
      {shown.map(([part, revision, label], index) => (
        <span key={part} title={builtFromTitle(version, part)}>
          {index > 0 && ' · '}
          {label} {revision?.slice(0, 8)}
        </span>
      ))}
    </span>
  );
}

function Notes({ version }: { version: ArtifactVersionView }) {
  return (
    <>
      {version.legacy && <p className="text-xs text-[var(--color-on-surface-variant)]">{LEGACY_CAPTION}</p>}
      {(version.status === 'purged' || version.purgedAt) && <p className="text-xs text-[var(--color-on-surface-variant)]">{purgedText(version.purgedAt, version.deletedBy)}</p>}
    </>
  );
}

type DeleteVersion = (version: ArtifactVersionView) => Promise<void>;

function Actions({ version, topicPublished, run, onDelete }: { version: ArtifactVersionView; topicPublished: boolean; run?: ProductionRun; onDelete?: DeleteVersion }) {
  const removed = version.status === 'purged' || Boolean(version.purgedAt);
  if (removed) return null;
  const blocked = deleteBlockedReason(version, topicPublished, run);
  return (
    <div className="flex flex-col items-start gap-2">
      {version.downloadUrl && (
        <a className="btn btn-outline btn-sm" href={version.downloadUrl} download>
          <Download size={14} aria-hidden="true" />
          Download
        </a>
      )}
      {onDelete && (blocked
        ? <p className="text-xs text-[var(--color-on-surface-variant)]">{blocked}</p>
        : (
          <UndoDeleteButton
            size="sm"
            label="Delete"
            ariaLabel={`Delete version ${version.version}`}
            doneLabel="Deleted"
            onConfirm={() => onDelete(version)}
          />
        ))}
    </div>
  );
}

export function ArtifactVersions({ versions, kind = 'master', defaultOpen, topicPublished = false, run, onDelete }: {
  versions: ArtifactVersionView[];
  kind?: ArtifactKind;
  defaultOpen?: boolean;
  topicPublished?: boolean;
  /** Its publish history protects the versions that went out. */
  run?: ProductionRun;
  /** Rejects when the version was not deleted, so the button returns to its first state. */
  onDelete?: DeleteVersion;
}) {
  const rows = versions.filter((v) => v.kind === kind).sort((a, b) => b.version - a.version);
  const [open, setOpen] = useState(() => Boolean(defaultOpen) || rows.some((v) => v.legacy));
  const panelId = useId();

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        className="btn btn-ghost w-fit"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <ChevronDown size={14} aria-hidden="true" className={open ? '' : '-rotate-90'} />
        Versions ({rows.length})
      </button>
      <div id={panelId} hidden={!open}>
        {rows.length === 0 ? (
          <div>
            <p className="text-sm font-semibold">No master yet</p>
            <p className="text-sm text-[var(--color-on-surface-variant)]">Render a master to see how it was made.</p>
          </div>
        ) : (
          <>
            <table className="hidden w-full text-left text-sm md:table">
              <thead>
                <tr className="text-xs text-[var(--color-on-surface-variant)]">
                  <th scope="col" className="py-2 pr-3 font-medium">Version</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Made</th>
                  <th scope="col" className="py-2 pr-3 font-medium">By</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Built from</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Status</th>
                  <th scope="col" className="py-2 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id} className="align-top">
                    <td className="py-2 pr-3 tabular-nums">v{v.version}</td>
                    <td className="py-2 pr-3">{madeAt(v.createdAt)}</td>
                    <td className="py-2 pr-3">{v.createdBy}</td>
                    <td className="py-2 pr-3"><BuiltFrom version={v} /><Notes version={v} /></td>
                    <td className="py-2 pr-3"><Badges version={v} /></td>
                    <td className="py-2"><Actions version={v} topicPublished={topicPublished} run={run} onDelete={onDelete} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="flex flex-col gap-3 md:hidden">
              {rows.map((v) => (
                <li key={v.id} className="ember-card flex flex-col gap-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold tabular-nums">v{v.version}</span>
                    <Badges version={v} />
                  </div>
                  <p className="text-xs text-[var(--color-on-surface-variant)]">{madeAt(v.createdAt)} · {v.createdBy}</p>
                  <BuiltFrom version={v} />
                  <Notes version={v} />
                  <Actions version={v} topicPublished={topicPublished} run={run} onDelete={onDelete} />
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-[var(--color-on-surface-variant)]">Superseded versions are removed after 30 days unless published. Failed versions after 7 days. Deleting a version removes its video file for good.</p>
          </>
        )}
      </div>
    </div>
  );
}
