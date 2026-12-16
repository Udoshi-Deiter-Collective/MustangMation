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
    throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), { status: response.status });
  }
  return data;
}
