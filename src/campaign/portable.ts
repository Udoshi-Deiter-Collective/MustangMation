import { detectMediaType } from './mediaType';
import { z } from 'zod';
import { fileName } from './batch';
import { type CampaignClient, audioAccept, fetchFile, visualAccept } from './client';
import {
  ART,
  PACKSHOT_SAMPLE,
  assetUsesValid,
  campaignSchema,
  projectAssets,
  type Asset,
  type Campaign,
} from './model';

// A .verio file is a bounded UTF-8 JSON header and the original media bytes,
// in header order. No executable templates, remote URLs or archive extraction.
const version = 'VERIO/1\n';
const text = new TextEncoder();
const prefix = text.encode(version);
const maxHeader = 320 * 1024;
const maxProject = 256 * 1024 * 1024;
const mimeTypes = new Set((visualAccept + ',' + audioAccept).split(','));
const mediaSchema = z
  .object({
    id: z.uuid(),
    name: z
      .string()
      .min(1)
      .max(180)
      .regex(/^[^/\\\u0000-\u001f]+$/),
    mime: z.string().refine((m) => mimeTypes.has(m)),
    bytes: z
      .number()
      .int()
      .positive()
      .max(64 * 1024 * 1024),
  })
  .strict();
const manifest = z.object({ campaign: campaignSchema, media: z.array(mediaSchema).max(1327) }).strict();
type Manifest = z.infer<typeof manifest>;
export interface EditableFile {
  campaign: Campaign;
  files: Map<string, File>;
  size: number;
}
const clean = (c: Campaign): Campaign => ({ ...c, stageTopic: null, notes: '', results: [] });
const invalid = () => new Error('Choose an intact Verio Forge campaign file (.verio).');
const tooLarge = () =>
  new Error('A campaign file can contain up to 256 MiB. Remove large media or export a finished ad.');

export async function packageCampaign(c: Campaign, assets: Asset[], client: CampaignClient, signal?: AbortSignal) {
  const campaign = campaignSchema.parse(clean(c));
  const ids = projectAssets(campaign);
  const media: Manifest['media'] = [];
  const parts: Blob[] = [];
  let size = 0;
  for (const id of ids) {
    signal?.throwIfAborted();
    const a = assets.find((asset) => asset.id === id);
    if (!a) throw new Error('Replace missing media before downloading this campaign.');
    if (size + a.bytes > maxProject) throw tooLarge();
    const file = await fetchFile(a, client.source(id), signal);
    if (file.size !== a.bytes) throw new Error('Media changed during the download. Refresh and try again.');
    const name =
      a.name
        .replace(/[\\/\u0000-\u001f]/g, '')
        .trim()
        .slice(0, 180) || 'asset';
    media.push({ id, name, mime: a.mime, bytes: file.size });
    parts.push(file);
    size += file.size;
  }
  if (!assetUsesValid(campaign, media)) throw invalid();
  const header = text.encode(JSON.stringify(manifest.parse({ campaign, media })));
  if (header.length > maxHeader || size + header.length + prefix.length + 4 > maxProject) throw tooLarge();
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length);
  return new File([prefix, length, header, ...parts], fileName(c.title) + '.verio', {
    type: 'application/octet-stream',
  });
}

export async function readCampaign(file: Blob): Promise<EditableFile> {
  if (file.size > maxProject) throw tooLarge();
  if (file.size <= prefix.length + 4) throw invalid();
  const bytes = new Uint8Array(await file.slice(0, prefix.length + 4).arrayBuffer());
  if (!prefix.every((b, i) => b === bytes[i])) throw invalid();
  const length = new DataView(bytes.buffer).getUint32(prefix.length);
  if (!length || length > maxHeader || length + bytes.length > file.size) throw invalid();
  let data: Manifest;
  try {
    data = manifest.parse(JSON.parse(await file.slice(bytes.length, bytes.length + length).text()));
  } catch {
    throw invalid();
  }
  const campaign = clean(data.campaign);
  const ids = new Set(projectAssets(campaign));
  if (ids.size !== data.media.length || !assetUsesValid(campaign, data.media)) throw invalid();
  const files = new Map<string, File>();
  let pos = bytes.length + length;
  for (const entry of data.media) {
    if (!ids.delete(entry.id) || pos + entry.bytes > file.size) throw invalid();
    const part = file.slice(pos, pos + entry.bytes, entry.mime);
    const detected = detectMediaType(new Uint8Array(await part.slice(0, 12).arrayBuffer()), entry.mime);
    if (detected !== (entry.mime === 'audio/x-wav' ? 'audio/wav' : entry.mime)) throw invalid();
    files.set(entry.id, new File([part], entry.name, { type: entry.mime }));
    pos += entry.bytes;
  }
  if (pos !== file.size) throw invalid();
  return { campaign, files, size: file.size };
}

// Restoring is a new draft, including when the copy comes from this account.
// Never reuse external asset IDs, approvals, metrics or production links.
export async function restoreCampaign(
  draft: EditableFile,
  client: CampaignClient,
  report: (n: number) => void = () => {},
) {
  const files = new Map<string, Asset>();
  const c = draft.campaign;
  const resolve = (id: string) => {
    if (id === PACKSHOT_SAMPLE || ART.some((builtIn) => id === builtIn)) return id;
    const asset = files.get(id);
    if (!asset) throw invalid();
    return asset.id;
  };
  try {
    for (const [id, file] of draft.files) {
      files.set(id, await client.upload(file));
      report(files.size);
    }
    const next = clean({
      ...c,
      brand: { ...c.brand, logo: c.brand.logo && resolve(c.brand.logo) },
      shots: c.shots.map((s) => ({
        ...s,
        media: resolve(s.media),
        ...(s.productLayer && { productLayer: { ...s.productLayer, asset: resolve(s.productLayer.asset) } }),
      })),
      variants: c.variants.map((v) => ({
        ...v,
        ...(v.media && { media: resolve(v.media) }),
        ...(v.sequence && {
          sequence: {
            ...v.sequence,
            ...(v.sequence.productImage && { productImage: resolve(v.sequence.productImage) }),
            ...(v.sequence.scenes && {
              scenes: v.sequence.scenes.map((s) => (s.media ? { ...s, media: resolve(s.media) } : s)),
            }),
          },
        }),
      })),
      voice: c.voice && { ...c.voice, id: resolve(c.voice.id) },
      soundtrack: c.soundtrack && { ...c.soundtrack, id: resolve(c.soundtrack.id) },
    });
    const assets = Array.from(files.values());
    if (!assetUsesValid(next, assets)) throw invalid();
    const saved = await client.save(crypto.randomUUID(), campaignSchema.parse(next), 0);
    return { saved, assets };
  } catch (err) {
    // Only remove new uploads from this import. The library protects referenced
    // files if the final save committed but the response did not arrive.
    const cleanup = await Promise.allSettled([...files.values()].map((a) => client.removeAsset(a.id)));
    if (cleanup.some((r) => r.status === 'rejected'))
      throw new Error('The import was interrupted. Reload to check campaigns and media before retrying.');
    throw err;
  }
}
