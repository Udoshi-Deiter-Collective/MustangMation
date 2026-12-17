import { studioRequest } from './studioRequest';
import { OIDC_RESULT_CODES } from '../types/auth';
import type {
  LinkAcceptRequest,
  LinkInspection,
  LoginRequest,
  OidcResultCode,
  SessionResponse,
  SessionUser,
} from '../types/auth';

export const SESSION_ENDED_MESSAGE = 'Your session ended. Sign in again to continue. Your unsaved edits in this tab are kept until you do.';
export const ACCOUNT_DISABLED_MESSAGE = 'This account is disabled. Ask a studio admin to re-enable it.';
export const FORBIDDEN_MESSAGE = "You don't have permission to do that. Ask a studio admin.";

export function fetchSession(): Promise<SessionResponse> {
  return studioRequest<SessionResponse>('/api/auth/session');
}

export function signIn(req: LoginRequest): Promise<{ user: SessionUser }> {
  return studioRequest<{ user: SessionUser }>('/api/auth/login', 'POST', req);
}

export async function signOut(): Promise<void> {
  await studioRequest<void>('/api/auth/logout', 'POST');
}

// The token travels in the POST body, never in the API path, so it stays out of access logs.
export function inspectLink(token: string): Promise<LinkInspection> {
  return studioRequest<LinkInspection>('/api/auth/links/inspect', 'POST', { token });
}

export function acceptLink(req: LinkAcceptRequest): Promise<{ user: SessionUser }> {
  return studioRequest<{ user: SessionUser }>('/api/auth/links/accept', 'POST', req);
}

export function oidcStartUrl(purpose: 'signin' | 'reauth', returnTo?: string): string {
  const base = `/api/auth/oidc/start?purpose=${purpose}`;
  if (returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
    return `${base}&returnTo=${encodeURIComponent(returnTo)}`;
  }
  return base;
}

export interface SsoResult {
  code: OidcResultCode;
  email: string | null;
}

// Anyone can craft a sign-in URL, so the email is shown and prefilled only when it is plausibly an address (IN-C05).
const SSO_EMAIL_SHAPE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function plausibleEmail(raw: string | null): string | null {
  if (!raw || raw.length > 254 || !SSO_EMAIL_SHAPE.test(raw)) return null;
  return raw;
}

export function parseSsoResult(search: string): SsoResult | null {
  const params = new URLSearchParams(search);
  const raw = params.get('sso');
  if (raw === null) return null;
  const known = (OIDC_RESULT_CODES as readonly string[]).includes(raw);
  if (!known) return { code: 'failed', email: null };
  return { code: raw as OidcResultCode, email: plausibleEmail(params.get('email')) };
}

export function ssoMessage(result: SsoResult): string {
  switch (result.code) {
    case 'not_invited':
      return `Authentik confirmed your identity, but this studio has no invite for ${result.email ?? 'your email address'}. Ask an admin to invite you, then try again.`;
    case 'email_unverified':
      return "Authentik hasn't verified your email address, so we can't match it to an invite. Verify it in Authentik and try again.";
    case 'disabled':
      return ACCOUNT_DISABLED_MESSAGE;
    case 'failed':
      return "Sign-in with Authentik didn't complete. Try again or use your email and password.";
  }
}

export function rateLimitMessage(retryAfterSeconds?: number): string {
  if (retryAfterSeconds === undefined || !Number.isFinite(retryAfterSeconds)) {
    return 'Too many sign-in attempts. Wait a few minutes and try again.';
  }
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many sign-in attempts. Wait ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} and try again.`;
}
