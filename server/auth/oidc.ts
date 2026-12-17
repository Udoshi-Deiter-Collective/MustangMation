import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

export type OidcEnvState = 'off' | 'on' | 'partial';
export type OidcPurpose = 'signin' | 'reauth';

const TIMEOUT_MS = 10_000;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

const env = (name: string): string => (process.env[name] ?? '').trim();

export function redirectUri(): string {
  const explicit = env('OIDC_REDIRECT_URI');
  if (explicit) return explicit;
  const origin = env('STUDIO_ORIGIN').replace(/\/+$/, '');
  return origin ? `${origin}/api/auth/oidc/callback` : '';
}

/** none set -> off (D-02 additive); all three plus a redirect URI -> on; anything between -> partial so startup can refuse. */
export function oidcEnvState(): OidcEnvState {
  const set = [env('OIDC_DISCOVERY_URL'), env('OIDC_CLIENT_ID'), env('OIDC_CLIENT_SECRET')].filter(Boolean).length;
  if (set === 0) return 'off';
  if (set === 3 && redirectUri()) return 'on';
  return 'partial';
}

export function oidcPublicInfo(): { enabled: boolean; label: string } {
  return { enabled: oidcEnvState() === 'on', label: env('OIDC_LABEL') || 'Authentik' };
}

const discoverySchema = z.object({
  issuer: z.string().min(1),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  jwks_uri: z.string().url(),
});
export type OidcDiscovery = z.infer<typeof discoverySchema>;

interface OidcConfig {
  doc: OidcDiscovery;
  jwks: JWTVerifyGetKey;
  fetchedAt: number;
  cacheKey: string;
}
let cached: OidcConfig | null = null;

export function resetOidcCacheForTests(): void {
  cached = null;
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function assertTransport(urlString: string): void {
  const url = new URL(urlString);
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:' && !isLoopback(url.hostname)) {
    throw new Error('OIDC endpoints must use https in production.');
  }
}

export async function getOidcConfig(): Promise<OidcConfig> {
  const discoveryUrl = env('OIDC_DISCOVERY_URL');
  if (cached && cached.cacheKey === discoveryUrl && Date.now() - cached.fetchedAt < DISCOVERY_TTL_MS) return cached;
  assertTransport(discoveryUrl);
  const res = await fetch(discoveryUrl, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status}).`);
  const doc = discoverySchema.parse(await res.json());
  for (const u of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri]) assertTransport(u);
  cached = { doc, jwks: createRemoteJWKSet(new URL(doc.jwks_uri), { timeoutDuration: TIMEOUT_MS }), fetchedAt: Date.now(), cacheKey: discoveryUrl };
  return cached;
}

export const newOidcState = (): string => randomBytes(32).toString('base64url');
export const newNonce = (): string => randomBytes(32).toString('base64url');

export function newPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function buildAuthorizationUrl(input: { state: string; nonce: string; codeChallenge: string; purpose: OidcPurpose }): Promise<string> {
  const { doc } = await getOidcConfig();
  const url = new URL(doc.authorization_endpoint);
  const p = url.searchParams;
  p.set('response_type', 'code');
  p.set('client_id', env('OIDC_CLIENT_ID'));
  p.set('redirect_uri', redirectUri());
  p.set('scope', env('OIDC_SCOPES') || 'openid email profile');
  p.set('state', input.state);
  p.set('nonce', input.nonce);
  p.set('code_challenge', input.codeChallenge);
  p.set('code_challenge_method', 'S256');
  // D-19: step-up must prove a fresh interactive login, not reuse the IdP's SSO session.
  if (input.purpose === 'reauth') {
    p.set('prompt', 'login');
    p.set('max_age', '0');
  }
  return url.toString();
}

/** Errors never carry the response body or the client secret. Access/refresh tokens are discarded. */
export async function exchangeCode(code: string, verifier: string): Promise<{ idToken: string }> {
  const { doc } = await getOidcConfig();
  const basic = Buffer.from(`${encodeURIComponent(env('OIDC_CLIENT_ID'))}:${encodeURIComponent(env('OIDC_CLIENT_SECRET'))}`).toString('base64');
  const res = await fetch(doc.token_endpoint, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: verifier }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`OIDC token exchange failed (${res.status}).`);
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!body || typeof body.id_token !== 'string' || !body.id_token) throw new Error('OIDC token response had no id_token.');
  return { idToken: body.id_token };
}

export interface IdTokenClaims {
  iss: string;
  sub: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  authTime: number | null;
}

export async function verifyIdToken(idToken: string, expectedNonce: string, opts: { minAuthTimeSec?: number } = {}): Promise<IdTokenClaims> {
  const { doc, jwks } = await getOidcConfig();
  const clientId = env('OIDC_CLIENT_ID');
  const { payload } = await jwtVerify(idToken, jwks, {
    issuer: doc.issuer,
    audience: clientId,
    maxTokenAge: '15m',
    clockTolerance: 30,
    algorithms: ['RS256', 'ES256', 'PS256', 'EdDSA'],
  });
  if (payload.nonce !== expectedNonce) throw new Error('OIDC nonce mismatch.');
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId) throw new Error('OIDC azp mismatch.');
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('OIDC token has no subject.');
  const authTime = typeof payload.auth_time === 'number' ? payload.auth_time : null;
  if (opts.minAuthTimeSec !== undefined && (authTime === null || authTime < opts.minAuthTimeSec - 5)) {
    throw new Error('OIDC login is not fresh.');
  }
  const rawEmail = typeof payload.email === 'string' ? payload.email.normalize('NFKC').trim().toLowerCase() : null;
  return {
    iss: doc.issuer,
    sub: payload.sub,
    email: rawEmail || null,
    // Strictly boolean true: the string "true" from a sloppy IdP must not count (D-03).
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === 'string' ? payload.name : null,
    authTime,
  };
}
