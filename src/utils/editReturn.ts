import { z } from 'zod';
import { AD_BRIEF_PREFIX, REQUIRED_LINE } from '../campaign/direction';

/** An external edit always becomes a fresh upload. Only these visible text
 * fields can travel back from a manifest. Never accept paths, topic IDs,
 * destinations, approval or QA from an editing package. */
export const EDIT_FORMAT = 'verio-edit';
const plain = (limit: number) =>
  z
    .string()
    .max(limit)
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u);
const editSchema = z.object({
  format: z.literal(EDIT_FORMAT),
  version: z.literal(1),
  title: plain(200).trim().min(1),
  publicCopy: plain(3200),
  requiredWording: plain(220),
});

export type EditReturn = z.infer<typeof editSchema>;

export function publicEdit(title: string, publicCopy: string, requiredWording: string): EditReturn {
  return editSchema.parse({
    format: EDIT_FORMAT,
    version: 1,
    title: title.trim() || 'Untitled edit',
    publicCopy,
    requiredWording,
  });
}

export function parseEditReturn(text: string): EditReturn {
  try {
    return editSchema.parse(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch {
    throw new Error('Select the original manifest.json from a Verio Forge editing kit.');
  }
}

export async function readEditReturn(file: File) {
  if (!/\.json$/i.test(file.name) || file.size > 512 * 1024)
    throw new Error('Choose manifest.json under 512 KB from the extracted editing kit.');
  return parseEditReturn(await file.text());
}

/** Existing post and schedule checks take the required line from the brief.
 * Never treat an uploaded manifest as a verified campaign revision. */
export function editedBrief(title: string, requiredWording: string) {
  return [
    AD_BRIEF_PREFIX + title.trim().replace(/[\r\n]+/g, ' '),
    REQUIRED_LINE + JSON.stringify(requiredWording),
  ].join('\n');
}
