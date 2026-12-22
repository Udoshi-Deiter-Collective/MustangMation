import { studioRequest, type StudioRequestOptions } from './studioRequest';
import type {
  AccountPreferences,
  AccountSession,
  McpTokenCreated,
  McpTokenSummary,
  SessionUser,
  SignInMethods,
  ZernioConnectionStatus,
} from '../types/auth';

export interface AccountResponse {
  user: SessionUser;
  preferences: AccountPreferences;
}

export function fetchAccount(): Promise<AccountResponse> {
  return studioRequest<AccountResponse>('/api/account');
}

export function changePassword(currentPassword: string, newPassword: string): Promise<{ revokedSessions: number }> {
  return studioRequest<{ revokedSessions: number }>('/api/account/password', 'POST', { currentPassword, newPassword });
}

export function listSessions(): Promise<AccountSession[]> {
  return studioRequest<AccountSession[]>('/api/account/sessions');
}

export function revokeSession(id: string): Promise<void> {
  return studioRequest<void>(`/api/account/sessions/${encodeURIComponent(id)}`, 'DELETE');
}

export function revokeOtherSessions(): Promise<{ revoked: number }> {
  return studioRequest<{ revoked: number }>('/api/account/sessions/revoke-others', 'POST');
}

export function listTokens(): Promise<McpTokenSummary[]> {
  return studioRequest<McpTokenSummary[]>('/api/account/tokens');
}

/**
 * Request tuple for creating a token. Sent exactly once, with no idempotency key: the server does not replay token
 * creation (a stored replay would keep the secret at rest), and a key would turn on studioRequest's network retries,
 * so a lost response could mint a second token whose secret the user never sees (WR-C02).
 */
export function createTokenRequest(name: string): [string, string, { name: string }, StudioRequestOptions] {
  return ['/api/account/tokens', 'POST', { name }, { networkRetries: 0 }];
}

export async function createToken(name: string): Promise<McpTokenCreated> {
  const [url, method, body, options] = createTokenRequest(name);
  return studioRequest<McpTokenCreated>(url, method, body, options);
}

export function revokeToken(id: string): Promise<void> {
  return studioRequest<void>(`/api/account/tokens/${encodeURIComponent(id)}`, 'DELETE');
}

export function fetchZernioStatus(): Promise<ZernioConnectionStatus> {
  return studioRequest<ZernioConnectionStatus>('/api/account/zernio');
}

export function saveZernioKey(apiKey: string): Promise<ZernioConnectionStatus> {
  return studioRequest<ZernioConnectionStatus>('/api/account/zernio/key', 'PUT', { apiKey });
}

export function refreshZernioAccounts(): Promise<ZernioConnectionStatus> {
  return studioRequest<ZernioConnectionStatus>('/api/account/zernio/refresh', 'POST');
}

export function saveZernioAccountChoices(accountIds: ZernioConnectionStatus['accountIds']): Promise<ZernioConnectionStatus> {
  return studioRequest<ZernioConnectionStatus>('/api/account/zernio/accounts', 'PUT', { accountIds });
}

export function removeZernioConnection(): Promise<void> {
  return studioRequest<void>('/api/account/zernio', 'DELETE');
}

export function savePreferences(preferences: AccountPreferences): Promise<void> {
  return studioRequest<void>('/api/account/preferences', 'PUT', preferences);
}

export function signInMethodLabel(methods: SignInMethods, oidcLabel = 'Authentik'): string {
  if (methods.password && methods.oidc) return `Password and ${oidcLabel}`;
  if (methods.oidc) return oidcLabel;
  return 'Password';
}

export function relativeTime(iso: string, now: Date = new Date()): string {
  const seconds = Math.floor((now.getTime() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds) || seconds < 60) return 'just now';
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

export function sortSessions(sessions: readonly AccountSession[]): AccountSession[] {
  return [...sessions].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime();
  });
}

export function tokenPrefixLabel(prefix: string): string {
  return prefix;
}
