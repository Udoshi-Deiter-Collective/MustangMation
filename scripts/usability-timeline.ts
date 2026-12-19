// Read-only: prints one participant's audit/job/run timeline for a short session window.
// USABILITY_DATABASE_URL=postgres://... npx tsx scripts/usability-timeline.ts --email <participant> --from <ISO> --to <ISO> [--out <md path>]
import { chmod, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { buildTimeline, renderTimelineMarkdown, type AuditRow, type JobRow, type RunRow } from '../server/usabilityTimeline';

const MAX_WINDOW_MS = 4 * 60 * 60 * 1000; // four hours: sessions are short, and this keeps production scans narrow

const USAGE = `Usage: USABILITY_DATABASE_URL=<url> npx tsx scripts/usability-timeline.ts --email <participant> --from <ISO> --to <ISO> [--out <md path>]
Read-only. The window may not exceed 4 hours.`;

interface AuditDb { occurred_at: Date; action: string; target_label: string | null; details: Record<string, unknown> | null }
interface JobDb { kind: string; state: string; topic_code: string | null; created_at: Date; finished_at: Date | null }
interface RunDb { topic_id: number | string; s2: string | null; s3: string | null; s5: string | null; s5p: string | null }

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      email: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      out: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const url = process.env.USABILITY_DATABASE_URL?.trim();
  if (!url || !values.email || !values.from || !values.to) {
    console.error(USAGE);
    return 2;
  }
  const fromMs = Date.parse(values.from);
  const toMs = Date.parse(values.to);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) {
    console.error('--from and --to must be ISO timestamps with from < to.');
    return 2;
  }
  if (toMs - fromMs > MAX_WINDOW_MS) {
    console.error('Refusing a window longer than 4 hours.');
    return 2;
  }
  const from = new Date(fromMs);
  const to = new Date(toMs);
  const email = values.email.trim().toLowerCase();

  const sql = postgres(url, {
    max: 1,
    onnotice: () => {},
    connection: { default_transaction_read_only: true, statement_timeout: 15000 },
  });
  try {
    const result = await sql.begin(async (tx) => {
      await tx`set transaction read only`;
      const [user] = await tx<{ id: string }[]>`select id from studio.users where lower(email) = ${email}`;
      if (!user) return null;
      const audit = await tx<AuditDb[]>`select occurred_at, action, target_label, details from studio.audit_events
        where actor_user_id = ${user.id} and occurred_at >= ${from} and occurred_at <= ${to} order by occurred_at`;
      const jobs = await tx<JobDb[]>`select kind, state, topic_code, created_at, finished_at from studio.jobs
        where created_by = ${user.id} and created_at >= ${from} and created_at <= ${to} order by created_at`;
      const runs = await tx<RunDb[]>`select r.topic_id,
          r.value->'stage2'->>'generatedAt' as s2, r.value->'stage3'->>'generatedAt' as s3,
          r.value->'stage5'->>'generatedAt' as s5, r.value->'stage5'->>'publishedAt' as s5p
        from studio.runs r join studio.account_workspaces aw on aw.workspace_id = r.workspace_id
        where aw.user_id = ${user.id} and r.updated_at >= ${from} and r.updated_at <= ${to}`;
      return { audit, jobs, runs };
    });
    if (!result) {
      console.error('No such participant account.');
      return 1;
    }
    const auditRows: AuditRow[] = result.audit.map((r) => ({
      occurredAt: r.occurred_at.toISOString(), action: r.action, targetLabel: r.target_label, details: r.details,
    }));
    const jobRows: JobRow[] = result.jobs.map((r) => ({
      kind: r.kind, state: r.state, topicCode: r.topic_code, createdAt: r.created_at.toISOString(), finishedAt: r.finished_at?.toISOString() ?? null,
    }));
    const runRows: RunRow[] = result.runs.map((r) => ({
      topicId: r.topic_id, stage2GeneratedAt: r.s2, stage3GeneratedAt: r.s3, stage5GeneratedAt: r.s5, stage5PublishedAt: r.s5p,
    }));
    const events = buildTimeline({ audit: auditRows, jobs: jobRows, runs: runRows, window: { from: from.toISOString(), to: to.toISOString() } });
    const markdown = renderTimelineMarkdown(events);
    if (values.out) {
      // Per-participant activity: owner-only, including when the file already existed with a looser mode.
      await writeFile(values.out, markdown, { encoding: 'utf8', mode: 0o600 });
      await chmod(values.out, 0o600);
    }
    else process.stdout.write(markdown);
    console.error(`${events.length} event(s)`);
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : 'Unexpected failure.');
    process.exit(1);
  },
);
