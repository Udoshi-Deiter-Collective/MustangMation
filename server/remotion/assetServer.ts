/**
 * Gives the render browser its narration and film for the length of one render (D-13). It is a listener of its own, on
 * loopback only and never part of the studio's app, so the reverse proxy cannot reach it.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pipeline } from 'node:stream/promises';

export type AssetName = 'audio.wav' | 'picture.mp4' | `panel-${number}.jpg`;
export type AssetStats = Record<AssetName, { completedGets: number; bytesSent: number }>;

export interface AssetServer {
  urls: { audio: string; picture?: string };
  panels?: string[];
  /** What has been sent so far, by name. */
  stats: () => AssetStats;
  /** Ends open transfers and stops listening. */
  close: () => Promise<void>;
}

interface Asset { path: string; size: number; type: string }

/** The page is served from Remotion's own address, so it may read these answers only with this header. */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
} as const;

function refuse(res: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Length': '0', ...headers });
  res.end();
}

/** One byte range, null to send the whole file (none, several or a malformed one was asked for), or 'unsatisfiable'. */
function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | 'unsatisfiable' {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2])) return null;
  const last = size - 1;
  if (!match[1]) {
    const length = Number(match[2]);
    return length === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - length), end: last };
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), last) : last;
  if (match[2] && Number(match[2]) < start) return null;
  return start > last ? 'unsatisfiable' : { start, end };
}

/** The paths are fixed here, already confined by the caller; only the media names registered for this render are served. */
export async function startAssetServer(files: { audio: string; picture: string | null; panels?: string[] }): Promise<AssetServer> {
  const token = randomBytes(24).toString('hex');
  const expected = Buffer.from(token);
  const assets = new Map<string, Asset>([
    ['audio.wav', { path: files.audio, size: (await stat(files.audio)).size, type: 'audio/wav' }],
    ...(files.picture === null ? [] : [
      ['picture.mp4', { path: files.picture, size: (await stat(files.picture)).size, type: 'video/mp4' }] as const,
    ]),
  ]);
  const stats: AssetStats = { 'audio.wav': { completedGets: 0, bytesSent: 0 }, 'picture.mp4': { completedGets: 0, bytesSent: 0 } };

  const names: string[] = [];
  for (const file of files.panels ?? []) {
    const name = `panel-${names.length}.jpg` as const;
    names.push(name);
    assets.set(name, {path:file,size:(await stat(file)).size,type:'image/jpeg'});
    stats[name] = { completedGets: 0, bytesSent: 0 };
  }

  /** The path is compared as it was sent: a query, an encoded character or an extra segment never matches. */
  const assetFor = (url: string | undefined): [AssetName, Asset] | null => {
    const match = /^\/a\/([^/]+)\/([^/]+)$/.exec(url ?? '');
    if (!match) return null;
    const given = Buffer.from(match[1]!);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const asset = assets.get(match[2]!);
    return asset ? [match[2] as AssetName, asset] : null;
  };

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(res, 405, { Allow: 'GET, HEAD' });
    const found = assetFor(req.url);
    if (!found) return refuse(res, 404);
    const [name, { path, size, type }] = found;
    const range = rangeOf(req.headers.range, size);
    if (range === 'unsatisfiable') return refuse(res, 416, { 'Content-Range': `bytes */${size}` });
    const length = range ? range.end - range.start + 1 : size;
    res.writeHead(range ? 206 : 200, {
      ...CORS, 'Content-Type': type, 'Content-Length': String(length), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
      ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${size}` } : {}),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const body = createReadStream(path, range ?? {});
    body.on('data', (chunk) => { stats[name].bytesSent += chunk.length; });
    // A browser that has read enough drops the connection; that ends the file read and is not an error.
    await pipeline(body, res).then(() => { stats[name].completedGets += 1; }, () => { res.destroy(); });
  };

  const server = createServer((req, res) => { void answer(req, res); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/a/${token}`;
  return {
    ...(names.length ? { panels:names.map(name => base + '/' + name) } : {}),
    urls: { audio: `${base}/audio.wav`, ...(files.picture === null ? {} : { picture: `${base}/picture.mp4` }) },
    stats: () => structuredClone(stats),
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
