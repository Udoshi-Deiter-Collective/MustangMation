import { useEffect, useRef, useState } from 'react';
import { ListChecks } from 'lucide-react';
import { TERMINAL_JOB_STATES } from '../types/jobs';
import { useJobs, useJobTransitions } from '../hooks/useJobs';
import { announce } from '../utils/announce';
import { announcementPoliteness, announcementText, jobStartedText } from '../utils/jobFormat';
import { detectStartedJobs } from '../utils/startedJobs';
import { jobsStore } from '../utils/jobsStore';
import { useOptionalSessionUser } from './SessionUserContext';
import { JobsTray } from './JobsTray';

export function JobsIndicator({ onOpenTopic }: { onOpenTopic: (topicId: number) => void }) {
  const state = useJobs();
  const user = useOptionalSessionUser();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // null until the store has loaded its first snapshot so jobs already running at load are not announced as new.
  const seenRunning = useRef<Set<string> | null>(null);

  useJobTransitions((transition) => {
    if (user === null || transition.job.createdBy.userId !== user.id) return;
    if (!TERMINAL_JOB_STATES.includes(transition.to)) return;
    announce(announcementText(transition.job), announcementPoliteness(transition.job));
  });

  useEffect(() => {
    if (user === null) return;
    const running = state.active.filter((job) => job.state === 'running' && job.createdBy.userId === user.id);
    const result = detectStartedJobs(
      seenRunning.current,
      state.loaded,
      running.map((job) => job.id),
    );
    seenRunning.current = result.seen;
    for (const job of running) {
      if (result.started.includes(job.id)) announce(jobStartedText(job), 'polite');
    }
  }, [state.active, state.loaded, user]);

  const active = state.active.length;
  const attention = state.unseenAttention;
  // The accessible name starts with the visible text ("Jobs" and the count) so voice-control users can say it (WCAG 2.5.3).
  const label = attention > 0 ? `Jobs ${attention} need attention` : active > 0 ? `Jobs ${active} active` : 'Jobs none active';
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
        className="btn btn-outline"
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
            {' '}
            {display}
          </span>
        )}
      </button>
      <JobsTray open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} onOpenTopic={onOpenTopic} />
    </div>
  );
}
