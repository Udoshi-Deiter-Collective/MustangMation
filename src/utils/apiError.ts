export type ApiErrorCategory =
  | 'overloaded'
  | 'no_quota'
  | 'rate_limited'
  | 'model_unavailable'
  | 'rejected'
  | 'timed_out'
  | 'failed';

const CATEGORIES: readonly string[] = [
  'overloaded',
  'no_quota',
  'rate_limited',
  'model_unavailable',
  'rejected',
  'timed_out',
  'failed',
];

export interface ErrorNotice {
  message: string;
  correlationId?: string;
}

export interface StudioApiErrorInit {
  status: number;
  category?: ApiErrorCategory;
  retryable?: boolean;
  correlationId?: string;
  code?: string;
  details?: unknown;
}

export class StudioApiError extends Error {
  readonly status: number;
  readonly category?: ApiErrorCategory;
  readonly retryable?: boolean;
  readonly correlationId?: string;
  readonly code?: string;
  readonly details?: unknown;

  constructor(message: string, init: StudioApiErrorInit) {
    super(message);
    this.name = 'StudioApiError';
    this.status = init.status;
    this.category = init.category;
    this.retryable = init.retryable;
    this.correlationId = init.correlationId;
    this.code = init.code;
    this.details = init.details;
  }
}

const CODE_RE = /^[A-Z][A-Z_]{2,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only well-formed UUIDs are trusted so a hostile response can never inject text into the UI.
export function isCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function apiErrorFromResponse(
  status: number,
  body: unknown,
  headerCorrelationId: string | null,
  fallbackMessage: string,
): StudioApiError {
  const record: Record<string, unknown> =
    body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const message = typeof record.error === 'string' && record.error ? record.error : fallbackMessage;
  const category =
    typeof record.category === 'string' && CATEGORIES.includes(record.category)
      ? (record.category as ApiErrorCategory)
      : undefined;
  const retryable = typeof record.retryable === 'boolean' ? record.retryable : undefined;
  const correlationId = isCorrelationId(record.correlationId)
    ? record.correlationId
    : isCorrelationId(headerCorrelationId)
      ? headerCorrelationId
      : undefined;
  const code = typeof record.code === 'string' && CODE_RE.test(record.code) ? record.code : undefined;
  const details = typeof record.details === 'object' && record.details !== null ? record.details : undefined;
  return new StudioApiError(message, { status, category, retryable, correlationId, code, details });
}

export function errorReference(err: unknown): string | undefined {
  if (err instanceof StudioApiError) return isCorrelationId(err.correlationId) ? err.correlationId : undefined;
  if (err && typeof err === 'object' && 'correlationId' in err) {
    const id = (err as { correlationId?: unknown }).correlationId;
    return isCorrelationId(id) ? id : undefined;
  }
  return undefined;
}

export function toErrorNotice(err: unknown, fallbackMessage: string): ErrorNotice {
  const message = err instanceof Error && err.message ? err.message : fallbackMessage;
  const correlationId = errorReference(err);
  return correlationId ? { message, correlationId } : { message };
}

export function shortReference(correlationId: string): string {
  return correlationId.slice(0, 8);
}
