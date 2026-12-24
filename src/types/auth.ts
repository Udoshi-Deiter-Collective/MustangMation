import type { PublishDefaults } from '../utils/publishOutcome';
import type { VideoProviderReadiness } from '../utils/wholeVideo';
import type { ProductionRouting, PublishPlatformId, PublishTransport } from './admin';
import type { ViewState } from './storage';

export const ROLES = ['admin', 'editor'] as const;
export type Role = (typeof ROLES)[number];
export type AccountStatus = 'invited' | 'active' | 'disabled';
/** Derived for the Users table: invited with a live link vs. expired/revoked link. */
export type AccessState = 'active' | 'invited' | 'invite_expired' | 'disabled';
export type SignInMethod = 'password' | 'oidc' | 'link';
export interface SignInMethods {
  password: boolean;
  oidc: boolean;
}
export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  signInMethods: SignInMethods;
  legacyWorkspace: boolean;
}
export interface SessionResponse {
  authenticated: boolean;
  user: SessionUser | null;
  oidc: { enabled: boolean; label: string };
  /** Local development only: the seeded dev admin is using the default password. Always false in production. */
  usesDefaultLogin: boolean;
  devLoginEmail: string | null;
  /** Why a presented session cookie no longer works (null when none was presented or it is valid). */
  endedReason: 'SESSION_ENDED' | 'ACCOUNT_DISABLED' | null;
}
export interface LoginRequest {
  email: string;
  password: string;
}
export type LinkPurpose = 'invite' | 'reset';
export interface LinkInspection {
  purpose: LinkPurpose;
  email: string;
  displayName: string;
  role: Role;
}
export interface LinkAcceptRequest {
  token: string;
  password: string;
}
export interface OneTimeLinkIssued {
  purpose: LinkPurpose;
  url: string;
  expiresAt: string;
}
export interface AccountSession {
  id: string;
  current: boolean;
  device: string;
  method: SignInMethod;
  createdAt: string;
  lastSeenAt: string;
}
export interface McpTokenSummary {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface McpTokenCreated {
  token: McpTokenSummary;
  secret: string;
}
export interface ZernioAccountSummary {
  id: string;
  platform: PublishPlatformId;
  label: string;
}
/** The signed-in user's own Zernio connection. Never carries the key. */
export interface ZernioConnectionStatus {
  connected: boolean;
  /** Whether the studio currently publishes through Zernio. */
  inUse: boolean;
  accounts: ZernioAccountSummary[];
  accountIds: Partial<Record<PublishPlatformId, string>>;
  checkedAt: string | null;
}
export interface AccountPreferences {
  view: ViewState;
}
export interface UserSummary {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  status: AccountStatus;
  accessState: AccessState;
  inviteExpiresAt: string | null;
  lastActiveAt: string | null;
  activeSessions: number;
  signInMethods: SignInMethods;
  createdAt: string;
}
export interface UserListResponse {
  users: UserSummary[];
  activeAdminCount: number;
}
export interface InviteRequest {
  displayName: string;
  email: string;
  role: Role;
}
export interface UserLinkResponse {
  user: UserSummary;
  link: OneTimeLinkIssued;
}
export const AUDIT_ACTIONS = [
  'auth.sign_in',
  'auth.sign_out',
  'credential.saved',
  'credential.removed',
  'credential.revealed',
  'user.created',
  'user.invited',
  'user.invite_reissued',
  'user.invite_revoked',
  'user.activated',
  'user.role_changed',
  'user.disabled',
  'user.enabled',
  'user.reset_issued',
  'user.password_changed',
  'user.oidc_linked',
  'session.revoked',
  'token.created',
  'token.revoked',
  'workspace.imported',
  'workspace.exported',
  'settings.key_rotated',
  'operator.recovery',
  'mcp.tool_called',
  'job.cancelled',
  'job.new_take',
  'job.retried',
  'approval.granted',
  'claims.acknowledged',
  'citations.found',
  'master.requalified',
  'retention.purged',
  'calendar.connected',
  'calendar.disconnected',
  'calendar.feed_created',
  'calendar.feed_revoked',
  'calendar.conflict_resolved',
  'schedule.settings_updated',
  'schedule.auto_published',
  'schedule.auto_publish_blocked',
  'schedule.auto_publish_failed',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditOutcome = 'success' | 'failure' | 'denied' | 'info';
export type AuditMethod = 'password' | 'oidc' | 'mcp_token' | 'service' | 'cli' | 'session';
export type AuditActorRole = Role | 'service' | 'operator';
export interface AuditEvent {
  id: string;
  occurredAt: string;
  actorUserId: string | null;
  actorLabel: string;
  actorRole: AuditActorRole | null;
  action: AuditAction;
  targetType: string | null;
  targetId: string | null;
  targetLabel: string | null;
  outcome: AuditOutcome;
  method: AuditMethod | null;
  clientAddress: string | null;
  correlationId: string | null;
}
export interface AuditPage {
  events: AuditEvent[];
  newerCursor: string | null;
  olderCursor: string | null;
}
export interface AuditActorOption {
  id: string;
  label: string;
}
export type AuditGroupId =
  | 'credential_saved'
  | 'credential_removed'
  | 'credential_revealed'
  | 'sign_in'
  | 'sign_in_failed'
  | 'user_changed'
  | 'invite'
  | 'revoked'
  | 'import'
  | 'key_rotation'
  | 'operator'
  | 'job_cancelled'
  | 'new_take'
  | 'job_retried'
  | 'approval'
  | 'requalify'
  | 'retention_purge'
  | 'calendar_schedule';
export const AUDIT_ACTION_GROUPS: Record<
  AuditGroupId,
  { label: string; actions: readonly AuditAction[]; outcome?: 'success' | 'failure' }
> = {
  credential_saved: { label: 'Credential saved', actions: ['credential.saved'] },
  credential_removed: { label: 'Credential removed', actions: ['credential.removed'] },
  credential_revealed: { label: 'Credential revealed', actions: ['credential.revealed'] },
  sign_in: { label: 'Sign-in', actions: ['auth.sign_in'], outcome: 'success' },
  sign_in_failed: { label: 'Sign-in failed', actions: ['auth.sign_in'], outcome: 'failure' },
  user_changed: {
    label: 'User or role changed',
    actions: [
      'user.created',
      'user.activated',
      'user.role_changed',
      'user.disabled',
      'user.enabled',
      'user.reset_issued',
      'user.password_changed',
      'user.oidc_linked',
    ],
  },
  invite: { label: 'Invite', actions: ['user.invited', 'user.invite_reissued', 'user.invite_revoked'] },
  revoked: { label: 'Session or token revoked', actions: ['session.revoked', 'token.revoked'] },
  import: { label: 'Import', actions: ['workspace.imported'] },
  key_rotation: { label: 'Key rotation', actions: ['settings.key_rotated'] },
  operator: { label: 'Operator recovery', actions: ['operator.recovery'] },
  job_cancelled: { label: 'Job cancelled', actions: ['job.cancelled'] },
  new_take: { label: 'New take', actions: ['job.new_take'] },
  job_retried: { label: 'Paid job retried', actions: ['job.retried'] },
  approval: { label: 'Approval', actions: ['approval.granted', 'claims.acknowledged', 'citations.found'] },
  requalify: { label: 'Re-run QA', actions: ['master.requalified'] },
  retention_purge: { label: 'Retention purge', actions: ['retention.purged'] },
  calendar_schedule: {
    label: 'Calendar & scheduling',
    actions: [
      'calendar.connected',
      'calendar.disconnected',
      'calendar.feed_created',
      'calendar.feed_revoked',
      'calendar.conflict_resolved',
      'schedule.settings_updated',
      'schedule.auto_published',
      'schedule.auto_publish_blocked',
      'schedule.auto_publish_failed',
    ],
  },
};
export type AuthErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_DISABLED'
  | 'RATE_LIMITED'
  | 'SESSION_ENDED'
  | 'SIGN_IN_REQUIRED'
  | 'FORBIDDEN'
  | 'LINK_EXPIRED'
  | 'LINK_USED'
  | 'LINK_INVALID'
  | 'PASSWORD_TOO_SHORT'
  | 'PASSWORD_TOO_LONG'
  | 'PASSWORD_COMMON'
  | 'PASSWORD_CONTAINS_EMAIL'
  | 'WRONG_CURRENT_PASSWORD'
  | 'DUPLICATE_EMAIL'
  | 'LAST_ADMIN'
  | 'SELF_ACTION'
  | 'DUPLICATE_TOKEN_NAME'
  | 'INVALID_TOKEN_NAME'
  | 'TOO_MANY_TOKENS'
  | 'REAUTH_REQUIRED'
  | 'SESSION_USER_CHANGED';
/** Editor-safe projection of Admin settings: provider routing and per-platform readiness only (no credential status). */
export interface SettingsSummary {
  routing: ProductionRouting;
  /** The caller's own readiness when publishing goes through Zernio. */
  platformReadiness: Record<PublishPlatformId, boolean>;
  publishTransport: PublishTransport;
  /** Where YouTube and TikTok uploads land by default. */
  publishDefaults: PublishDefaults;
  /** Which providers the whole-video mode can use. */
  videoProviders: VideoProviderReadiness;
}
export const OIDC_RESULT_CODES = ['not_invited', 'email_unverified', 'disabled', 'failed'] as const;
export type OidcResultCode = (typeof OIDC_RESULT_CODES)[number];
