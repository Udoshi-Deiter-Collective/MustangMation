import { apiErrorFromResponse } from './apiError';

export async function studioRequest<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Studio-Request': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) {
    throw apiErrorFromResponse(response.status, data, response.headers.get('X-Correlation-Id'), `Request failed (${response.status}).`);
  }
  return data;
}
