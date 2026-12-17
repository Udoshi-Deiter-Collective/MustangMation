import {
  AUDIT_ACTIONS,
  AUDIT_ACTION_GROUPS,
  type AuditActorOption,
  type AuditActorRole,
  type AuditAction,
  type AuditEvent,
  type AuditGroupId,
  type AuditMethod,
  type AuditOutcome,
  type AuditPage,
  type Role,
} from '../../src/types/auth';
import { toStorageError } from '../db/errors';
import { getSql, type Sql, type TxSql } from '../db/pool';
import { logSwallowedError } from '../logger';
import { getCorrelationId } from '../requestContext';
import type { Principal } from './context';

export type AuditActor =
  | { kind: 'user'; userId: string; displayName: string; role: Role }
  | { kind: 'service' }
  | { kind: 'operator' }
  | { kind: 'anonymous'; label?: string };

export interface AuditInput {
  action: AuditAction;
  outcome: AuditOutcome;
  actor: AuditActor;
  target?: { type: string; id?: string | null; label?: string | null };
  method?: AuditMethod | null;
  clientAddress?: string | null;
  correlationId?: string | null;
  details?: Record<string, string | number | boolean | null>;
}

export function principalToActor(p: Principal | null): AuditActor {
  if (!p) return { kind: 'anonymous' };
  if (p.kind === 'service') return { kind: 'service' };
  return { kind: 'user', userId: p.userId, displayName: p.displayName, role: p.role };
}

const SECRET_KEY_RE = /(value|secret|password|token|ciphertext|cookie|hash)/i;
const MAX_DETAIL_LENGTH = 200;
const clip = (v: string | null | undefined, n: number) => (v == null ? null : v.slice(0, n));

function resolveActor(actor: AuditActor): { userId: string | null; label: string; role: AuditActorRole | null } {
  switch (actor.kind) {
    case 'user':
      return { userId: actor.userId, label: actor.displayName.slice(0, 120) || 'Unknown', role: actor.role };
    case 'service':
      return { userId: null, label: 'Service', role: 'service' };
    case 'operator':
      return { userId: null, label: 'Operator CLI', role: 'operator' };
    default:
      return { userId: null, label: (actor.label ?? '').slice(0, 120) || 'Unknown', role: null };
  }
}

/** Append-only insert. Throws so security-critical callers fail closed. */
export async function recordAudit(sql: Sql | TxSql, input: AuditInput): Promise<void> {
  if (!(AUDIT_ACTIONS as readonly string[]).includes(input.action)) throw new Error(`Unknown audit action: ${input.action}`);
  const details = input.details ?? {};
  for (const [key, value] of Object.entries(details)) {
    if (SECRET_KEY_RE.test(key) || (typeof value === 'string' && value.length > MAX_DETAIL_LENGTH)) {
      throw new Error('Audit details must never carry secret values.');
    }
  }
  const q = sql as Sql;
  const actor = resolveActor(input.actor);
  await q`
    insert into studio.audit_events (actor_user_id, actor_label, actor_role, action, target_type, target_id, target_label,
      outcome, method, client_address, correlation_id, details)
    values (${actor.userId}, ${actor.label}, ${actor.role}, ${input.action}, ${clip(input.target?.type, 40)},
      ${clip(input.target?.id, 120)}, ${clip(input.target?.label, 254)}, ${input.outcome}, ${input.method ?? null},
      ${clip(input.clientAddress, 64)}, ${clip(input.correlationId ?? getCorrelationId() ?? null, 64)}, ${q.json(details)})`;
}

/**
 * Logs instead of throwing. Never call inside an open transaction: a failed statement would poison it
 * (SQLSTATE 25P02); this opens its own pool connection.
 */
export async function recordAuditBestEffort(input: AuditInput): Promise<void> {
  try {
    await recordAudit(getSql(), input);
  } catch (err) {
    logSwallowedError(toStorageError(err), 'audit write failed', { action: input.action });
  }
}

export interface AuditFilter {
  group?: AuditGroupId;
  userId?: string;
  from?: string;
  to?: string;
  outcome?: 'success' | 'failure';
  before?: string;
  after?: string;
  limit?: number;
}

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const CURSOR_RE = /^\d{1,19}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BIGINT_MAX = 9223372036854775807n;

// Malformed filters must be a 400, never a cast error from PostgreSQL that surfaces as a 500 (IN-A02).
const validCursor = (v: string): boolean => CURSOR_RE.test(v) && BigInt(v) <= BIGINT_MAX;
function validDate(v: string): boolean {
  if (!DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

interface AuditDbRow {
  id_text: string;
  occurred_at: Date;
  actor_user_id: string | null;
  actor_label: string;
  actor_role: AuditActorRole | null;
  action: AuditAction;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  outcome: AuditOutcome;
  method: AuditMethod | null;
  client_address: string | null;
  correlation_id: string | null;
}

function mapEvent(r: AuditDbRow): AuditEvent {
  return {
    id: r.id_text,
    occurredAt: r.occurred_at.toISOString(),
    actorUserId: r.actor_user_id,
    actorLabel: r.actor_label,
    actorRole: r.actor_role,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    targetLabel: r.target_label,
    outcome: r.outcome,
    method: r.method,
    clientAddress: r.client_address,
    correlationId: r.correlation_id,
  };
}

export async function listAudit(sql: Sql | TxSql, filter: AuditFilter = {}): Promise<AuditPage> {
  const q = sql as Sql;
  const limit = Math.min(100, Math.max(1, Math.floor(filter.limit ?? 50)));
  if (filter.before !== undefined && !validCursor(filter.before)) throw badRequest('Invalid cursor.');
  if (filter.after !== undefined && !validCursor(filter.after)) throw badRequest('Invalid cursor.');
  if (filter.from !== undefined && !validDate(filter.from)) throw badRequest('Invalid date.');
  if (filter.to !== undefined && !validDate(filter.to)) throw badRequest('Invalid date.');
  if (filter.userId !== undefined && !(UUID_RE.test(filter.userId) || filter.userId === 'operator' || filter.userId === 'service')) {
    throw badRequest('Invalid user filter.');
  }
  const group = filter.group === undefined || !Object.hasOwn(AUDIT_ACTION_GROUPS, filter.group) ? null : AUDIT_ACTION_GROUPS[filter.group];
  if (filter.group !== undefined && !group) throw badRequest('Invalid group filter.');
  if (filter.outcome !== undefined && filter.outcome !== 'success' && filter.outcome !== 'failure') throw badRequest('Invalid outcome filter.');

  const groupOutcome = group?.outcome;
  const outcomeFilter =
    groupOutcome === 'failure' ? q`and outcome in ('failure', 'denied')`
    : groupOutcome === 'success' ? q`and outcome = 'success'`
    : filter.outcome === 'failure' ? q`and outcome in ('failure', 'denied')`
    : filter.outcome === 'success' ? q`and outcome = 'success'`
    : q``;
  const actorFilter =
    filter.userId === undefined ? q``
    : filter.userId === 'operator' || filter.userId === 'service' ? q`and actor_role = ${filter.userId}`
    : q`and actor_user_id = ${filter.userId}`;
  const paging = filter.after !== undefined;
  const rows = await q<AuditDbRow[]>`
    select id::text as id_text, occurred_at, actor_user_id, actor_label, actor_role, action, target_type, target_id,
      target_label, outcome, method, client_address, correlation_id
    from studio.audit_events
    where true
      ${group ? q`and action in ${q(group.actions as string[])}` : q``}
      ${outcomeFilter}
      ${actorFilter}
      ${filter.from ? q`and occurred_at >= ${filter.from}::date` : q``}
      ${filter.to ? q`and occurred_at < (${filter.to}::date + 1)` : q``}
      ${filter.before ? q`and id < ${filter.before}::bigint` : q``}
      ${paging ? q`and id > ${filter.after as string}::bigint` : q``}
    order by studio.audit_events.id ${paging ? q`asc` : q`desc`}
    limit ${limit + 1}`;
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (paging) page.reverse(); // ascending fetch of the next-newer rows; present newest first
  const events = page.map(mapEvent);
  const newest = events[0]?.id ?? null;
  const oldest = events[events.length - 1]?.id ?? null;
  if (paging) {
    return { events, newerCursor: hasMore ? newest : null, olderCursor: oldest };
  }
  return {
    events,
    newerCursor: filter.before !== undefined ? newest : null,
    olderCursor: hasMore ? oldest : null,
  };
}

export async function listAuditActors(sql: Sql | TxSql): Promise<AuditActorOption[]> {
  const rows = await (sql as Sql)<{ id: string; display_name: string }[]>`
    select id, display_name from studio.users order by display_name, email`;
  return [
    ...rows.map((r) => ({ id: r.id, label: r.display_name })),
    { id: 'operator', label: 'Operator CLI' },
    { id: 'service', label: 'Service' },
  ];
}
