import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { FetchLike } from '../publishers/types';
import { listZernioAccounts } from '../publishers/zernioClient';
import {
  deleteZernioConnection, getZernioStatus, refreshZernioConnection, saveZernioConnection, setZernioAccountIds,
} from '../userZernio';
import { principalToActor, recordAudit } from './audit';
import { limiterClientKey } from './clientKey';
import { requireUserPrincipal, type Principal } from './context';

const CHECK_LIMIT = 20;
const CHECK_WINDOW_MS = 15 * 60 * 1000;
const checks = new Map<string, { count: number; expires: number }>();

export function resetZernioRouteLimitsForTests(): void {
  checks.clear();
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Each check is a live Zernio request, so one user cannot use the studio to try keys in bulk. */
function countCheck(userId: string): void {
  const now = Date.now();
  const entry = checks.get(userId);
  if (!entry || entry.expires <= now) {
    checks.set(userId, { count: 1, expires: now + CHECK_WINDOW_MS });
    return;
  }
  if (entry.count >= CHECK_LIMIT) throw httpError(429, 'Too many Zernio checks. Wait a few minutes and try again.');
  checks.set(userId, { ...entry, count: entry.count + 1 });
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };

const keyBody = z.object({ apiKey: z.string().trim().regex(/^[!-~]{8,4096}$/) }).strict();
const accountId = z.string().regex(/^[0-9a-f]{24}$/).optional();
const accountsBody = z.object({
  accountIds: z.object({ youtube: accountId, tiktok: accountId, instagram: accountId, facebook: accountId }).strict(),
}).strict();

/** Every route acts on the signed-in user only; no user id is ever taken from the request. */
export function registerZernioAccountRoutes(app: Express, deps: { fetchFn?: FetchLike } = {}): void {
  const fetchFn = deps.fetchFn ?? fetch;

  const auditFields = (req: Request, principal: Extract<Principal, { kind: 'user' }>) => ({
    outcome: 'success' as const,
    actor: principalToActor(principal),
    method: 'session' as const,
    target: { type: 'zernio_connection', id: principal.userId, label: 'Personal Zernio connection' },
    clientAddress: limiterClientKey(req.ip),
  });

  app.get('/api/account/zernio', wrap(async (_req, res) => {
    res.json(await getZernioStatus(requireUserPrincipal(res).userId));
  }));

  app.put('/api/account/zernio/key', wrap(async (req, res) => {
    const principal = requireUserPrincipal(res);
    const body = keyBody.safeParse(req.body);
    if (!body.success) throw httpError(400, 'Enter a valid Zernio API key.');
    countCheck(principal.userId);
    // Prove the key first, so a typo never replaces a working connection.
    const accounts = await listZernioAccounts(fetchFn, body.data.apiKey);
    await saveZernioConnection(principal.userId, body.data.apiKey, accounts, (tx) =>
      recordAudit(tx, { action: 'credential.saved', ...auditFields(req, principal) }));
    res.json(await getZernioStatus(principal.userId));
  }));

  app.post('/api/account/zernio/refresh', wrap(async (_req, res) => {
    const { userId } = requireUserPrincipal(res);
    countCheck(userId);
    await refreshZernioConnection(userId, fetchFn);
    res.json(await getZernioStatus(userId));
  }));

  app.put('/api/account/zernio/accounts', wrap(async (req, res) => {
    const { userId } = requireUserPrincipal(res);
    const body = accountsBody.safeParse(req.body);
    if (!body.success || !(await setZernioAccountIds(userId, body.data.accountIds))) {
      throw httpError(400, 'Choose from the accounts connected to your own Zernio key.');
    }
    res.json(await getZernioStatus(userId));
  }));

  app.delete('/api/account/zernio', wrap(async (req, res) => {
    const principal = requireUserPrincipal(res);
    await deleteZernioConnection(principal.userId, (tx) =>
      recordAudit(tx, { action: 'credential.removed', ...auditFields(req, principal) }));
    res.status(204).end();
  }));
}
