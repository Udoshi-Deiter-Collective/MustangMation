import type { NextFunction, Request, Response } from 'express';
import { formatApiError } from './pipelineService';

// Last-resort Express error middleware so thrown or forwarded errors never fall back to the HTML error page.
export function apiErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const { status, ...body } = formatApiError(err);
  res.status(status).json(body);
}
