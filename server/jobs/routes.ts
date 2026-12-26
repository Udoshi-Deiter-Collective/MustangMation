/**
 * Job HTTP API (JOB-01, JOB-02, JOB-04). Submissions answer 202 immediately; cancel ownership is enforced in the
 * service (D-12), so these routes only translate HTTP to service calls.
 */
import type { Express, Request, Response } from 'express';
import { getPrincipal } from '../auth/context';
import type { Sql } from '../db/pool';
import { idempotent } from '../idempotency';
import { formatApiError } from '../pipelineService';
import { getCorrelationId } from '../requestContext';
import { jobError } from './errors';
import { jobServiceFor, type JobService } from './service';
import type { JobPrincipal } from './types';
import { principalToJobPrincipal } from './views';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requestJobPrincipal(req: Request, res: Response): JobPrincipal {
  return principalToJobPrincipal(getPrincipal(res), req.get('X-Studio-Request') === '1' ? 'ui' : 'api');
}

function fail(res: Response, err: unknown): void {
  const { status, ...body } = formatApiError(err);
  res.status(status).json(body);
}

function jobIdOf(req: Request): string {
  const id = req.params.jobId ?? '';
  if (!UUID_RE.test(id)) throw jobError(404, 'JOB_NOT_FOUND', 'This job no longer exists.');
  return id;
}

export function registerJobRoutes(app: Express, deps: { sql: Sql; dataDir?: string; service?: JobService }): void {
  const service = (): JobService => deps.service ?? jobServiceFor(deps.sql, deps.dataDir);

  app.get('/api/jobs', async (req, res) => {
    try {
      const before = typeof req.query.before === 'string' ? req.query.before : undefined;
      if (before !== undefined && before.length > 200) throw jobError(400, 'VALIDATION', 'Invalid jobs cursor.');
      const rawTopic = req.query.topicId;
      let topicId: number | undefined;
      if (rawTopic !== undefined) {
        if (typeof rawTopic !== 'string' || !/^\d{1,9}$/.test(rawTopic)) throw jobError(400, 'VALIDATION', 'Choose a valid topic.');
        topicId = Number(rawTopic);
      }
      res.json(await service().list(requestJobPrincipal(req, res), { before, topicId }));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/jobs', idempotent('jobs.submit', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      res.status(202).json(await service().submit(req.body, requestJobPrincipal(req, res), { correlationId: getCorrelationId() ?? null }));
    } catch (err) {
      fail(res, err);
    }
  });

  // Reading only, so it needs no idempotency key; POST because it carries the editor's choices.
  app.post('/api/jobs/generate-video/plan', async (req, res) => {
    try {
      res.json({ plan: await service().planVideo(req.body) });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/jobs/generate-video', idempotent('jobs.generate-video', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      res.status(202).json(await service().generateVideo(req.body, requestJobPrincipal(req, res), { correlationId: getCorrelationId() ?? null }));
    } catch (err) {
      fail(res, err);
    }
  });

  app.get('/api/jobs/:jobId', async (req, res) => {
    try {
      res.json({ job: await service().get(jobIdOf(req), requestJobPrincipal(req, res)) });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/jobs/:jobId/cancel', async (req, res) => {
    try {
      res.json(await service().cancel(jobIdOf(req), requestJobPrincipal(req, res), { correlationId: getCorrelationId() ?? null }));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/jobs/:jobId/retry', idempotent('jobs.retry', { settings: { lockSeconds: 30 } }), async (req, res) => {
    try {
      const confirmPaid = (req.body as { confirmPaid?: unknown } | undefined)?.confirmPaid === true;
      res.status(202).json(await service().retry(jobIdOf(req), requestJobPrincipal(req, res), { confirmPaid }, { correlationId: getCorrelationId() ?? null }));
    } catch (err) {
      fail(res, err);
    }
  });
}
