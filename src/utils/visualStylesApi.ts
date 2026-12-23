import { z } from 'zod';
import type { VisualStyle } from '../types/visualStyle';
import { StudioApiError } from './apiError';
import { studioRequest } from './studioRequest';

const listSchema = z.object({
  styles: z.array(z.object({ id: z.string(), name: z.string(), prompt: z.string(), builtin: z.boolean(), isDefault: z.boolean() })),
});

/** Every call answers with the full list, so the screen always shows what the server holds. */
async function call(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown): Promise<VisualStyle[]> {
  const parsed = listSchema.safeParse(await studioRequest<unknown>(`/api/styles${path}`, method, body));
  if (!parsed.success) throw new StudioApiError('The studio returned an unexpected list of styles.', { status: 502 });
  return parsed.data.styles;
}

export const fetchVisualStyles = () => call('', 'GET');
export const createVisualStyle = (style: { name: string; prompt: string }) => call('', 'POST', style);
export const updateVisualStyle = (id: string, style: { name: string; prompt: string }) => call(`/${encodeURIComponent(id)}`, 'PATCH', style);
export const deleteVisualStyle = (id: string) => call(`/${encodeURIComponent(id)}`, 'DELETE');
export const setDefaultVisualStyle = (styleId: string) => call('/default', 'PUT', { styleId });
