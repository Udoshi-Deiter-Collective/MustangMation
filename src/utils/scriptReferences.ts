export interface StyleMedia {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'video/mp4' | 'video/webm';
  data: string;
}
export interface ScriptReferences { notes: string; media: StyleMedia[] }
export interface ReferenceDraft { notes: string; files: File[] }
export const referenceTypes = ['text/plain', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'] as const;
export const referenceBytes = 5 * 1024 * 1024;

export async function prepareReferences(draft?: ReferenceDraft): Promise<ScriptReferences | undefined> {
  if (!draft) return undefined;
  const text = [draft.notes];
  const media: StyleMedia[] = [];
  for (const file of draft.files) {
    if (file.type === 'text/plain' || /\.txt$/i.test(file.name)) {
      text.push(await file.text());
    } else {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Could not read the selected sample.'));
        reader.readAsDataURL(file);
      });
      media.push({ mime: file.type as StyleMedia['mime'], data });
    }
  }
  const notes = text.filter(Boolean).join('\n\n');
  if (notes.length > 32000) throw new Error('Keep tuning notes and sample scripts under 32,000 characters combined.');
  return notes || media.length ? { notes, media } : undefined;
}
