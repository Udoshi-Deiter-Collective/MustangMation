import { studioUserHeaders } from './studioRequest';
export interface StyleMedia {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';
  data: string;
}
export interface ScriptReferences { notes: string; media: StyleMedia[] }
export interface ReferenceDraft { notes: string; files: File[] }
export const referenceTypes = ['text/plain', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'] as const;
export const referenceBytes = 20 * 1024 * 1024;
export const referenceCount = 16;
export interface UploadedReferences { notes: string; uploads: string[] }

export async function prepareReferences(draft?: ReferenceDraft): Promise<UploadedReferences | undefined> {
  if (!draft || (!draft.notes && !draft.files.length)) return undefined;
  const uploads: string[] = [];
  const url = '/api/pipeline/script-reference';
  const headers = { ...studioUserHeaders(url), 'X-Studio-Request': '1', 'Content-Type': 'application/octet-stream' };
  for (const file of draft.files) {
    const mime = /\.txt$/i.test(file.name) ? 'text/plain' : file.type;
    const response = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Reference-Type': mime }, body: file });
    if (!response.ok) throw new Error('Could not upload ' + file.name + ' (HTTP ' + response.status + ').');
    uploads.push((await response.json()).id);
  }
  return { notes: draft.notes, uploads };
}
