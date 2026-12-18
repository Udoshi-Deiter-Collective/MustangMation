import type { JobErrorCode } from '../../src/types/jobs';

/**
 * Carries statusCode/code/details so formatApiError returns `{ error, code, details, correlationId }` with this status.
 */
export class JobServiceError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'JobServiceError';
  }
}

export function jobError(
  statusCode: number,
  code: JobErrorCode | 'APPROVAL_STALE' | 'APPROVAL_BLOCKED',
  message: string,
  details?: Record<string, unknown>,
): JobServiceError {
  return new JobServiceError(statusCode, code, message, details);
}
