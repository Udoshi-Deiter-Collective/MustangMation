import { useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { TERMINAL_JOB_STATES } from '../types/jobs';
import { useJobs, useJobTransitions } from '../hooks/useJobs';
import { announcementText } from '../utils/jobFormat';
import { jobsStore } from '../utils/jobsStore';
import { useOptionalSessionUser } from './SessionUserContext';
import { JobsTray } from './JobsTray';

export function JobsIndicator({ onOpenTopic }: { onOpenTopic: (topicId: number) => void }) {
  const state = useJobs();
  const user = useOptionalSessionUser();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  useJobTransitions((transition) => {
    if (user === null || transition.job.createdBy.userId !== user.id) return;
    if (!TERMINAL_JOB_STATES.includes(transition.to)) return;
    setAnnouncement(announcementText(transition.job));
  });

  const active = state.active.length;
  const attention = state.unseenAttention;
  const label = attention > 0 ? `Jobs: ${attention} need attention` : active > 0 ? `Jobs: ${active} active` : 'Jobs: none active';
  const shown = attention > 0 ? attention : active;
  const display = shown > 99 ? '99+' : String(shown);

  const toggle = () => {
    if (!open) jobsStore.markAttentionSeen();
    setOpen((prev) => !prev);
  };

  return (
    <div className="relative">
      <button
        ref={anchorRef}
        type="button"
        className="btn btn-outline px-3 sm:px-4"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <ListChecks className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Jobs</span>
        {shown > 0 && (
          <span className={`ember-badge ${attention > 0 ? 'ember-badge-warning' : 'ember-badge-info'} tabular-nums`} aria-hidden="true">
            {display}
          </span>
        )}
      </button>
      <JobsTray open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} onOpenTopic={onOpenTopic} />
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
    </div>
  );
}
