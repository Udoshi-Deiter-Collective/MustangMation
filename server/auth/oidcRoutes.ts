import { timingSafeEqual } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { CREDENTIALS } from '../../src/types/admin';
import { getSql } from '../db/pool';
import { logSwallowedError, getLogger } from '../logger';
import { recordAuditBestEffort } from './audit';
import { limiterClientKey } from './clientKey';
import { createLoginLimiter } from './loginLimiter';
import {
  buildAuthorizationUrl, exchangeCode, newNonce, newOidcState, newPkcePair, oidcEnvState, verifyIdToken, type OidcPurpose,
} from './oidc';
import { createSession, markReauthenticated, readSessionToken, resolveSessionToken, setSessionCookie } from './sessions';
import { hashToken } from './tokens';
import { findUserByEmail, findUserByOidc, linkOidcIdentity } from './users';

export const OIDC_STATE_COOKIE = 'mm_oidc_state';
const STATE_COOKIE_PATH = '/api/auth/oidc';
const HANDSHAKE_TTL_MS = 10 * 60 * 1000;
const ADMIN_SECTIONS = new Set(['overview', 'pillars-topics', 'ai-media', 'publishing', 'calendar', 'studio']);
const NOT_CONFIGURED = 'Single sign-on is not configured.';
// Every start writes a handshake row, so starts are counted per client like failures (IN-A04). Generous for people,
// small for a script.
export const OIDC_STARTS_PER_CLIENT = 30;
const startLimiter = createLoginLimiter({ perClient: OIDC_STARTS_PER_CLIENT, perAccount: 0 });

export function resetOidcLimitsForTests(): void {
  startLimiter.reset();
}

type FailReason = 'not_invited' | 'email_unverified' | 'disabled' | 'failed';
interface ReturnTo { section?: string; credential?: string }

/** Only allowlisted section/credential ids survive; anything else (absolute URLs, other paths) is dropped: no open redirect. */
function parseReturnTo(raw: unknown): ReturnTo {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.length > 300) return {};
  let url: URL;
  try {
    url = new URL(raw, 'http://placeholder.invalid');
  } catch {
    return {};
  }
  if (url.origin !== 'http://placeholder.invalid' || url.pathname !== '/') return {};
  const out: ReturnTo = {};
  const section = url.searchParams.get('section');
  const credential = url.searchParams.get('credential');
  if (section && ADMIN_SECTIONS.has(section)) out.section = section;
  if (credential && Object.prototype.hasOwnProperty.call(CREDENTIALS, credential)) out.credential = credential;
  return out;
}

function returnQuery(rt: ReturnTo): string {
  const p = new URLSearchParams();
  if (rt.section) p.set('section', rt.section);
  if (rt.credential) p.set('credential', rt.credential);
  const s = p.toString();
  return s ? `&${s}` : '';
}

// The state cookie is SameSite=Lax because the IdP returns via a cross-site top-level redirect, which a
// Strict cookie would not accompany. mm_session stays Strict, so the reauth callback cannot read it: the
// handshake row carries session_id and the callback binds to that session instead.
function stateCookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: process.env.STUDIO_SECURE_COOKIES === 'true', path: STATE_COOKIE_PATH };
}

function readStateCookie(req: Request): string | null {
  const part = req.get('cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith(`${OIDC_STATE_COOKIE}=`));
  return part ? part.slice(OIDC_STATE_COOKIE.length + 1) : null;
}

function safeEqualStr(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

interface HandshakeRow {
  purpose: OidcPurpose;
  nonce: string;
  code_verifier: string;
  session_id: string | null;
  return_to: ReturnTo;
  created_at: Date;
}

function failSignIn(res: Response, reason: FailReason, extra = ''): void {
  getLogger().warn({ reason }, 'oidc sign-in refused');
  void recordAuditBestEffort({
    action: 'auth.sign_in', outcome: 'failure', actor: { kind: 'anonymous' }, method: 'oidc', details: { reason },
    clientAddress: limiterClientKey(res.req.ip),
  });
  res.redirect(302, `/?sso=${reason}${extra}`);
}

function failReauth(res: Response, reason: string): void {
  getLogger().warn({ reason }, 'oidc re-authentication refused');
  void recordAuditBestEffort({
    action: 'auth.sign_in', outcome: 'failure', actor: { kind: 'anonymous' }, method: 'oidc', details: { reason: `reauth_${reason}` },
    clientAddress: limiterClientKey(res.req.ip),
  });
  res.redirect(302, '/?reauth=failed');
}

export function registerOidcRoutes(app: Express): void {
  app.get('/api/auth/oidc/start', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (oidcEnvState() !== 'on') {
      res.status(404).json({ error: NOT_CONFIGURED });
      return;
    }
    const purpose = req.query.purpose;
    if (purpose !== 'signin' && purpose !== 'reauth') {
      res.status(400).json({ error: 'Unknown sign-in purpose.' });
      return;
    }
    const clientKey = limiterClientKey(req.ip);
    if (startLimiter.check(clientKey, null).blocked) {
      getLogger().warn({ reason: 'rate_limited' }, 'oidc start refused');
      res.redirect(302, purpose === 'reauth' ? '/?reauth=failed' : '/?sso=failed');
      return;
    }
    startLimiter.recordFailure(clientKey, null);
    try {
      const sql = getSql();
      let sessionId: string | null = null;
      if (purpose === 'reauth') {
        const resolved = await resolveSessionToken(sql, readSessionToken(req));
        if (!resolved.ok) {
          res.redirect(302, '/?sso=failed');
          return;
        }
        sessionId = resolved.session.id;
      }
      await sql`delete from studio.oidc_handshakes where expires_at < now()`;
      const state = newOidcState();
      const nonce = newNonce();
      const pkce = newPkcePair();
      const url = await buildAuthorizationUrl({ state, nonce, codeChallenge: pkce.challenge, purpose });
      const returnTo = purpose === 'reauth' ? parseReturnTo(req.query.returnTo) : {};
      await sql`
        insert into studio.oidc_handshakes (state_hash, purpose, nonce, code_verifier, session_id, return_to, expires_at)
        values (${hashToken(state)}, ${purpose}, ${nonce}, ${pkce.verifier}, ${sessionId}, ${sql.json(returnTo as Record<string, string>)},
          now() + make_interval(secs => ${HANDSHAKE_TTL_MS / 1000}))`;
      res.cookie(OIDC_STATE_COOKIE, state, { ...stateCookieOptions(), maxAge: HANDSHAKE_TTL_MS });
      res.redirect(302, url);
    } catch (err) {
      logSwallowedError(err, 'oidc start failed');
      res.redirect(302, '/?sso=failed');
    }
  });

  app.get('/api/auth/oidc/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (oidcEnvState() !== 'on') {
      res.status(404).json({ error: NOT_CONFIGURED });
      return;
    }
    const cookieState = readStateCookie(req);
    const queryState = typeof req.query.state === 'string' ? req.query.state : null;
    // A mismatched request must not consume the legitimate handshake, so it is refused before any DB access.
    if (!cookieState || !queryState || !safeEqualStr(cookieState, queryState)) {
      res.clearCookie(OIDC_STATE_COOKIE, stateCookieOptions());
      failSignIn(res, 'failed');
      return;
    }
    res.clearCookie(OIDC_STATE_COOKIE, stateCookieOptions());
    let purpose: OidcPurpose = 'signin';
    try {
      const sql = getSql();
      // Single use: the row is gone after the first callback, replays find nothing.
      const [row] = await sql<HandshakeRow[]>`
        delete from studio.oidc_handshakes where state_hash = ${hashToken(queryState)} and expires_at > now()
        returning purpose, nonce, code_verifier, session_id, return_to, created_at`;
      if (!row) return failSignIn(res, 'failed');
      purpose = row.purpose;
      const fail = (reason: FailReason, extra = '') => (purpose === 'reauth' ? failReauth(res, reason) : failSignIn(res, reason, extra));
      const code = typeof req.query.code === 'string' ? req.query.code : null;
      if (typeof req.query.error === 'string' || !code) return fail('failed');

      const { idToken } = await exchangeCode(code, row.code_verifier);
      const claims = await verifyIdToken(idToken, row.nonce, purpose === 'reauth' ? { minAuthTimeSec: Math.floor(row.created_at.getTime() / 1000) } : {});

      if (purpose === 'reauth') {
        if (!row.session_id) return fail('failed');
        const [s] = await sql<{ oidc_issuer: string | null; oidc_subject: string | null; status: string }[]>`
          select u.oidc_issuer, u.oidc_subject, u.status
          from studio.sessions s join studio.users u on u.id = s.user_id
          where s.id = ${row.session_id} and s.revoked_at is null`;
        if (!s || s.status !== 'active' || s.oidc_issuer !== claims.iss || s.oidc_subject !== claims.sub) return fail('failed');
        await markReauthenticated(sql, row.session_id);
        const rt = row.return_to ?? {};
        res.redirect(302, `/?reauth=ok${returnQuery(rt)}`);
        return;
      }

      let user = await findUserByOidc(sql, claims.iss, claims.sub);
      if (user) {
        if (user.status === 'disabled') return fail('disabled');
        if (user.status !== 'active') return fail('failed');
      } else {
        if (!claims.emailVerified) return fail('email_unverified');
        const candidate = claims.email ? await findUserByEmail(sql, claims.email) : null;
        if (!candidate) return fail('not_invited', claims.email ? `&email=${encodeURIComponent(claims.email)}` : '');
        if (candidate.status === 'disabled') return fail('disabled');
        // Never silently relink an account already bound to a different identity (D-03).
        if (candidate.oidcSubject) return fail('failed');
        const linked = await linkOidcIdentity(sql, candidate.id, claims.iss, claims.sub);
        if (!linked) return fail('failed');
        user = linked;
        await recordAuditBestEffort({
          action: 'user.oidc_linked', outcome: 'success', method: 'oidc',
          actor: { kind: 'user', userId: user.id, displayName: user.displayName, role: user.role },
          target: { type: 'user', id: user.id, label: user.email },
          clientAddress: limiterClientKey(req.ip),
        });
      }
      const { token } = await createSession(sql, { userId: user.id, method: 'oidc', userAgent: req.get('user-agent') });
      setSessionCookie(res, token);
      await recordAuditBestEffort({
        action: 'auth.sign_in', outcome: 'success', method: 'oidc',
        actor: { kind: 'user', userId: user.id, displayName: user.displayName, role: user.role },
        target: { type: 'user', id: user.id, label: user.email },
        clientAddress: limiterClientKey(req.ip),
      });
      res.redirect(302, '/');
    } catch (err) {
      // Log the error class only: provider/library messages must never carry tokens into logs.
      getLogger().warn({ reason: 'failed', errorName: err instanceof Error ? err.name : 'unknown' }, 'oidc callback failed');
      if (purpose === 'reauth') failReauth(res, 'failed');
      else failSignIn(res, 'failed');
    }
  });
}
