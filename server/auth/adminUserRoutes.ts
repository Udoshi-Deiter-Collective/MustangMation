import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { ROLES, type AuditGroupId, type UserLinkResponse, type UserListResponse, type UserSummary } from '../../src/types/auth';
import { getSql, type Sql, type TxSql } from '../db/pool';
import { listAudit, listAuditActors, principalToActor, recordAudit, type AuditFilter } from './audit';
import { limiterClientKey } from './clientKey';
import { requireUserPrincipal } from './context';
import { normalizeEmail } from './email';
import { ACCOUNT_MESSAGES, AccountError } from './errors';
import { revokeUserMcpTokens } from './mcpTokens';
import { buildLinkUrl, issueLink, revokePendingLinks } from './oneTimeLinks';
import { revokeUserSessions, sessionLifetimes } from './sessions';
import {
  countActiveAdmins,
  createUser,
  disableUser,
  enableUser,
  findUserById,
  listUsers,
  setUserRole,
  toUserSummary,
  type UserFilter,
  type UserRow,
} from './users';

const USER_FILTERS = ['all', 'active', 'invited', 'disabled'] as const;

/**
 * Base URL for links handed to admins. Production deployments set STUDIO_ORIGIN; otherwise the Host header is used,
 * which server.ts host-checks before any route runs.
 */
export function requestOrigin(req: Request): string {
  const configured = process.env.STUDIO_ORIGIN?.trim().replace(/\/+$/, '');
  return configured ? configured : `${req.protocol}://${req.get('host')}`;
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });
const userNotFound = () => Object.assign(new Error('User not found.'), { statusCode: 404 });

const inviteBody = z
  .object({ displayName: z.string().trim().min(1).max(80), email: z.string().max(320), role: z.enum(ROLES) })
  .strict();
const roleBody = z.object({ role: z.enum(ROLES) }).strict();
// IN-A09: a reset after a suspected compromise can also end the person's personal MCP tokens.
const resetBody = z.object({ revokeMcpTokens: z.boolean().optional() }).strict();

async function summaryFor(sql: Sql | TxSql, user: UserRow): Promise<UserSummary> {
  const rows = await listUsers(sql, { query: user.email, filter: 'all', ...sessionLifetimes() });
  const row = rows.find((r) => r.id === user.id);
  if (!row) throw userNotFound();
  return toUserSummary(row);
}

async function loadTarget(req: Request): Promise<UserRow> {
  const user = await findUserById(getSql(), String(req.params.userId));
  if (!user) throw userNotFound();
  return user;
}

function auditBase(req: Request, res: Response) {
  const principal = requireUserPrincipal(res);
  return {
    principal,
    common: {
      outcome: 'success' as const,
      actor: principalToActor(principal),
      method: 'session' as const,
      clientAddress: limiterClientKey(req.ip),
    },
  };
}

const targetOf = (user: UserRow) => ({ type: 'user', id: user.id, label: user.displayName });

function linkResponse(req: Request, purpose: 'invite' | 'reset', issued: { token: string; expiresAt: Date }, user: UserSummary): UserLinkResponse {
  return {
    user,
    link: { purpose, url: buildLinkUrl(requestOrigin(req), purpose, issued.token), expiresAt: issued.expiresAt.toISOString() },
  };
}

function sendLink(res: Response, status: number, body: UserLinkResponse): void {
  res.set('Cache-Control', 'no-store');
  res.status(status).json(body);
}

export function registerAdminUserRoutes(app: Express): void {
  app.get(
    '/api/admin/users',
    wrap(async (req, res) => {
      requireUserPrincipal(res);
      const filter = req.query.filter === undefined ? 'all' : String(req.query.filter);
      if (!(USER_FILTERS as readonly string[]).includes(filter)) throw badRequest('Invalid filter.');
      const query = typeof req.query.query === 'string' ? req.query.query.slice(0, 100) : '';
      const sql = getSql();
      const rows = await listUsers(sql, { query, filter: filter as UserFilter, ...sessionLifetimes() });
      const body: UserListResponse = { users: rows.map(toUserSummary), activeAdminCount: await countActiveAdmins(sql) };
      res.json(body);
    }),
  );

  app.post(
    '/api/admin/invites',
    wrap(async (req, res) => {
      const { principal, common } = auditBase(req, res);
      const body = inviteBody.safeParse(req.body);
      if (!body.success) throw badRequest('Enter a name, a valid email address and a role.');
      const email = normalizeEmail(body.data.email);
      if (!email) throw badRequest('Enter a valid email address.');
      const result = await getSql().begin(async (tx) => {
        const user = await createUser(tx, {
          email,
          displayName: body.data.displayName,
          role: body.data.role,
          status: 'invited',
          createdBy: principal.userId,
        });
        const issued = await issueLink(tx, { userId: user.id, purpose: 'invite', createdBy: principal.userId });
        await recordAudit(tx, { ...common, action: 'user.invited', target: targetOf(user), details: { role: user.role } });
        return { user, issued };
      });
      sendLink(res, 201, linkResponse(req, 'invite', result.issued, await summaryFor(getSql(), result.user)));
    }),
  );

  app.post(
    '/api/admin/users/:userId/invite',
    wrap(async (req, res) => {
      const { principal, common } = auditBase(req, res);
      const target = await loadTarget(req);
      if (target.status !== 'invited') {
        throw Object.assign(new Error('This account is already active. Use Reset password instead.'), { statusCode: 409 });
      }
      const issued = await getSql().begin(async (tx) => {
        const link = await issueLink(tx, { userId: target.id, purpose: 'invite', createdBy: principal.userId });
        await recordAudit(tx, { ...common, action: 'user.invite_reissued', target: targetOf(target) });
        return link;
      });
      sendLink(res, 200, linkResponse(req, 'invite', issued, await summaryFor(getSql(), target)));
    }),
  );

  app.delete(
    '/api/admin/users/:userId/invite',
    wrap(async (req, res) => {
      const { common } = auditBase(req, res);
      const target = await loadTarget(req);
      if (target.status !== 'invited') {
        throw Object.assign(new Error('This account is already active. Use Reset password instead.'), { statusCode: 409 });
      }
      await getSql().begin(async (tx) => {
        await revokePendingLinks(tx, target.id);
        await recordAudit(tx, { ...common, action: 'user.invite_revoked', target: targetOf(target) });
      });
      res.status(204).end();
    }),
  );

  app.patch(
    '/api/admin/users/:userId/role',
    wrap(async (req, res) => {
      const { common } = auditBase(req, res);
      const body = roleBody.safeParse(req.body);
      if (!body.success) throw badRequest('Choose a valid role.');
      const target = await loadTarget(req);
      const updated = await setUserRole(getSql(), target.id, body.data.role, {
        onCommit: (tx, user) =>
          recordAudit(tx, { ...common, action: 'user.role_changed', target: targetOf(user), details: { from: target.role, to: user.role } }),
      });
      res.json(await summaryFor(getSql(), updated));
    }),
  );

  app.post(
    '/api/admin/users/:userId/disable',
    wrap(async (req, res) => {
      const { principal, common } = auditBase(req, res);
      const target = await loadTarget(req);
      if (target.id === principal.userId) throw new AccountError(409, 'SELF_ACTION', ACCOUNT_MESSAGES.SELF_ACTION);
      const result = await disableUser(getSql(), target.id, {
        onCommit: (tx, user) => recordAudit(tx, { ...common, action: 'user.disabled', target: targetOf(user) }),
      });
      res.json({
        user: await summaryFor(getSql(), result.user),
        sessionsRevoked: result.sessionsRevoked,
        tokensRevoked: result.tokensRevoked,
      });
    }),
  );

  app.post(
    '/api/admin/users/:userId/enable',
    wrap(async (req, res) => {
      const { common } = auditBase(req, res);
      const target = await loadTarget(req);
      const user = await enableUser(getSql(), target.id, {
        onCommit: (tx, updated) => recordAudit(tx, { ...common, action: 'user.enabled', target: targetOf(updated) }),
      });
      res.json(await summaryFor(getSql(), user));
    }),
  );

  app.post(
    '/api/admin/users/:userId/sessions/revoke',
    wrap(async (req, res) => {
      const { common } = auditBase(req, res);
      const target = await loadTarget(req);
      const revoked = await getSql().begin(async (tx) => {
        const n = await revokeUserSessions(tx, target.id, 'admin');
        await recordAudit(tx, { ...common, action: 'session.revoked', target: targetOf(target), details: { scope: 'all', count: n } });
        return n;
      });
      res.json({ revoked });
    }),
  );

  app.post(
    '/api/admin/users/:userId/reset',
    wrap(async (req, res) => {
      const { principal, common } = auditBase(req, res);
      const body = resetBody.safeParse(req.body ?? {});
      if (!body.success) throw badRequest('Invalid reset options.');
      const target = await loadTarget(req);
      // consumeLink refuses disabled accounts, so a link issued now could never work (IN-A10).
      if (target.status === 'disabled') {
        throw Object.assign(new Error('This account is disabled. Re-enable it first, then reset the password.'), { statusCode: 409 });
      }
      const issued = await getSql().begin(async (tx) => {
        await revokeUserSessions(tx, target.id, 'reset');
        const mcpRevoked = body.data.revokeMcpTokens === true ? await revokeUserMcpTokens(tx, target.id, 'admin') : 0;
        const link = await issueLink(tx, { userId: target.id, purpose: 'reset', createdBy: principal.userId });
        await recordAudit(tx, {
          ...common, action: 'user.reset_issued', target: targetOf(target),
          ...(body.data.revokeMcpTokens === true ? { details: { mcpRevoked } } : {}),
        });
        return link;
      });
      sendLink(res, 201, linkResponse(req, 'reset', issued, await summaryFor(getSql(), target)));
    }),
  );

  app.get(
    '/api/admin/audit/actors',
    wrap(async (_req, res) => {
      requireUserPrincipal(res);
      res.json(await listAuditActors(getSql()));
    }),
  );

  app.get(
    '/api/admin/audit',
    wrap(async (req, res) => {
      requireUserPrincipal(res);
      const str = (key: string): string | undefined => (typeof req.query[key] === 'string' && req.query[key] !== '' ? String(req.query[key]) : undefined);
      const filter: AuditFilter = {
        group: str('group') as AuditGroupId | undefined,
        userId: str('userId'),
        from: str('from'),
        to: str('to'),
        outcome: str('outcome') as AuditFilter['outcome'],
        before: str('before'),
        after: str('after'),
      };
      const limit = str('limit');
      if (limit !== undefined) {
        if (!/^\d{1,3}$/.test(limit)) throw badRequest('Invalid limit.');
        filter.limit = Number(limit);
      }
      res.json(await listAudit(getSql(), filter));
    }),
  );
}
