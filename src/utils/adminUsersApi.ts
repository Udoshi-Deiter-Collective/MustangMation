import { studioRequest, type StudioRequestOptions } from './studioRequest';
import type {
  AccessState,
  AuditActorOption,
  AuditGroupId,
  AuditMethod,
  AuditOutcome,
  AuditPage,
  InviteRequest,
  Role,
  UserLinkResponse,
  UserListResponse,
  UserSummary,
} from '../types/auth';

export type UserListFilter = 'all' | 'active' | 'invited' | 'disabled';

export interface ListUsersParams {
  query?: string;
  filter?: UserListFilter;
}

export function listUsers(params: ListUsersParams = {}): Promise<UserListResponse> {
  const qs = new URLSearchParams();
  if (params.query?.trim()) qs.set('query', params.query.trim());
  if (params.filter && params.filter !== 'all') qs.set('filter', params.filter);
  const suffix = qs.toString();
  return studioRequest<UserListResponse>(`/api/admin/users${suffix ? `?${suffix}` : ''}`);
}

// Link-issuing writes are sent exactly once and carry no idempotency key: the server does not replay them (a stored
// replay would keep the link at rest), and a key would enable network retries that could mint a second link or turn a
// committed invite into DUPLICATE_EMAIL (WR-C02).
const SEND_ONCE: StudioRequestOptions = { networkRetries: 0 };

export function createInvite(req: InviteRequest): Promise<UserLinkResponse> {
  return studioRequest<UserLinkResponse>('/api/admin/invites', 'POST', req, SEND_ONCE);
}

export function reissueInvite(userId: string): Promise<UserLinkResponse> {
  return studioRequest<UserLinkResponse>(`/api/admin/users/${encodeURIComponent(userId)}/invite`, 'POST', undefined, SEND_ONCE);
}

export async function revokeInvite(userId: string): Promise<void> {
  await studioRequest<void>(`/api/admin/users/${encodeURIComponent(userId)}/invite`, 'DELETE');
}

export function changeRole(userId: string, role: Role): Promise<UserSummary> {
  return studioRequest<UserSummary>(`/api/admin/users/${encodeURIComponent(userId)}/role`, 'PATCH', { role });
}

export interface DisableResult {
  user: UserSummary;
  sessionsRevoked: number;
  tokensRevoked: number;
}

export function disableUser(userId: string): Promise<DisableResult> {
  return studioRequest<DisableResult>(`/api/admin/users/${encodeURIComponent(userId)}/disable`, 'POST');
}

export function enableUser(userId: string): Promise<UserSummary> {
  return studioRequest<UserSummary>(`/api/admin/users/${encodeURIComponent(userId)}/enable`, 'POST');
}

export function revokeUserSessions(userId: string): Promise<{ revoked: number }> {
  return studioRequest<{ revoked: number }>(`/api/admin/users/${encodeURIComponent(userId)}/sessions/revoke`, 'POST');
}

export function createResetLink(userId: string): Promise<UserLinkResponse> {
  return studioRequest<UserLinkResponse>(`/api/admin/users/${encodeURIComponent(userId)}/reset`, 'POST', undefined, SEND_ONCE);
}

export interface AuditQuery {
  group?: AuditGroupId | '';
  userId?: string;
  from?: string;
  to?: string;
  outcome?: 'success' | 'failure' | '';
  before?: string;
  after?: string;
}

const AUDIT_QUERY_ORDER = ['group', 'userId', 'from', 'to', 'outcome', 'before', 'after'] as const;

export function auditQueryString(query: AuditQuery): string {
  const qs = new URLSearchParams();
  for (const key of AUDIT_QUERY_ORDER) {
    const value = query[key];
    if (value) qs.set(key, value);
  }
  const out = qs.toString();
  return out ? `?${out}` : '';
}

export function listAudit(query: AuditQuery = {}): Promise<AuditPage> {
  return studioRequest<AuditPage>(`/api/admin/audit${auditQueryString(query)}`);
}

export function listAuditActors(): Promise<AuditActorOption[]> {
  return studioRequest<AuditActorOption[]>('/api/admin/audit/actors');
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.round(hours / 24), 'day');
}

export function accessStateLabel(
  user: { accessState: AccessState; inviteExpiresAt: string | null },
  now: Date = new Date(),
): string {
  switch (user.accessState) {
    case 'active':
      return 'Active';
    case 'disabled':
      return 'Disabled';
    case 'invited': {
      if (!user.inviteExpiresAt) return 'Invited';
      const remaining = new Date(user.inviteExpiresAt).getTime() - now.getTime();
      return remaining > 0 ? `Invited · expires in ${span(remaining)}` : 'Invited · expires soon';
    }
    case 'invite_expired': {
      if (!user.inviteExpiresAt) return 'Expired invite';
      const ago = now.getTime() - new Date(user.inviteExpiresAt).getTime();
      return `Expired ${span(Math.max(ago, 0))} ago`;
    }
  }
}

export function activeAdminCountOf(users: readonly UserSummary[]): number {
  return users.filter((u) => u.role === 'admin' && u.status === 'active').length;
}

/** Mirrors the server's SELF_ACTION / LAST_ADMIN guards; the server stays authoritative. */
export function canDisable(user: Pick<UserSummary, 'id' | 'role' | 'status'>, selfId: string, activeAdminCount: number): boolean {
  if (user.id === selfId) return false;
  return !isLastActiveAdmin(user, activeAdminCount);
}

export function canDemote(user: Pick<UserSummary, 'role' | 'status'>, activeAdminCount: number): boolean {
  return !isLastActiveAdmin(user, activeAdminCount);
}

export function isLastActiveAdmin(user: Pick<UserSummary, 'role' | 'status'>, activeAdminCount: number): boolean {
  return user.role === 'admin' && user.status === 'active' && activeAdminCount <= 1;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatAuditTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${hh}:${mm}`;
}

export const AUDIT_METHOD_LABELS: Record<AuditMethod, string> = {
  password: 'Password',
  oidc: 'Authentik',
  mcp_token: 'MCP token',
  service: 'Service',
  cli: 'Operator CLI',
  session: 'Session',
};

export const AUDIT_OUTCOME_META: Record<AuditOutcome, { label: string; badge: string }> = {
  success: { label: 'Success', badge: 'ember-badge-success' },
  failure: { label: 'Failure', badge: 'ember-badge-error' },
  denied: { label: 'Denied', badge: 'ember-badge-error' },
  info: { label: 'Info', badge: 'ember-badge-neutral' },
};
