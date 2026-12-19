// Pure timeline assembly for the A11Y-03 usability run: no I/O, so the read-only CLI stays a thin query layer.

export interface AuditRow {
  occurredAt: string;
  action: string;
  targetLabel: string | null;
  details: Record<string, unknown> | null;
}

export interface JobRow {
  kind: string;
  state: string;
  topicCode: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface RunRow {
  topicId: number | string;
  stage2GeneratedAt: string | null;
  stage3GeneratedAt: string | null;
  stage5GeneratedAt: string | null;
  stage5PublishedAt: string | null;
}

export interface TimelineEvent {
  at: string;
  source: 'audit' | 'job' | 'run';
  event: string;
  detail: string;
}

export interface TimelineWindow {
  from: string;
  to: string;
}

export interface TimelineInput {
  audit: AuditRow[];
  jobs: JobRow[];
  runs: RunRow[];
  window?: TimelineWindow;
}

function toMs(value: string): number {
  return Date.parse(value);
}

function normalise(value: string): string | null {
  const ms = toMs(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

function auditDetail(row: AuditRow): string {
  const parts: string[] = [];
  if (row.targetLabel) parts.push(row.targetLabel);
  const stage = row.details?.stage;
  if (typeof stage === 'string' && stage) parts.push(`stage ${stage}`);
  return parts.join(' · ');
}

export function buildTimeline(input: TimelineInput): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const push = (at: string | null, source: TimelineEvent['source'], event: string, detail: string): void => {
    const iso = at ? normalise(at) : null;
    if (iso) events.push({ at: iso, source, event, detail });
  };

  for (const row of input.audit) push(row.occurredAt, 'audit', row.action, auditDetail(row));
  for (const job of input.jobs) {
    const detail = job.topicCode ?? '';
    push(job.createdAt, 'job', `job.${job.kind}.created`, detail);
    if (job.finishedAt) push(job.finishedAt, 'job', `job.${job.kind}.${job.state}`, detail);
  }
  for (const run of input.runs) {
    const detail = `topic ${run.topicId}`;
    push(run.stage2GeneratedAt, 'run', 'run.stage2.generated', detail);
    push(run.stage3GeneratedAt, 'run', 'run.stage3.generated', detail);
    push(run.stage5GeneratedAt, 'run', 'run.stage5.generated', detail);
    push(run.stage5PublishedAt, 'run', 'run.stage5.published', detail);
  }

  const from = input.window ? toMs(input.window.from) : -Infinity;
  const to = input.window ? toMs(input.window.to) : Infinity;
  return events
    .filter((e) => {
      const ms = toMs(e.at);
      return ms >= from && ms <= to;
    })
    .sort((a, b) => toMs(a.at) - toMs(b.at));
}

export type EventMatcher = string | RegExp | ((event: TimelineEvent) => boolean);

function matches(event: TimelineEvent, matcher: EventMatcher): boolean {
  if (typeof matcher === 'string') return event.event === matcher;
  if (matcher instanceof RegExp) return matcher.test(event.event);
  return matcher(event);
}

/** Seconds from the first start match to the first end match at or after it; null when either is missing. */
export function taskDuration(events: TimelineEvent[], start: EventMatcher, end: EventMatcher): number | null {
  const ordered = [...events].sort((a, b) => toMs(a.at) - toMs(b.at));
  const startIndex = ordered.findIndex((e) => matches(e, start));
  if (startIndex < 0) return null;
  const endEvent = ordered.slice(startIndex + 1).find((e) => matches(e, end));
  if (!endEvent) return null;
  return Math.round((toMs(endEvent.at) - toMs(ordered[startIndex].at)) / 1000);
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
}

export function renderTimelineMarkdown(events: TimelineEvent[]): string {
  const lines = ['| Time (UTC) | Source | Event | Detail |', '| --- | --- | --- | --- |'];
  for (const e of events) lines.push(`| ${cell(e.at)} | ${e.source} | ${cell(e.event)} | ${cell(e.detail)} |`);
  return lines.join('\n') + '\n';
}
