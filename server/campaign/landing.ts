import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { Parser } from 'htmlparser2';
import { isPublicHttpUrl, resolvesPublicly } from '../linkCheck';
import { issue } from './repository';

export function extractProduct(html: string, url: string) {
  const tags = new Map<string, string>();
  let title = '', inTitle = false;
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag === 'title') inTitle = true;
      if (tag !== 'meta') return;
      const key = (attrs.property || attrs.name || '').toLowerCase();
      if (key && attrs.content && !tags.has(key)) tags.set(key, attrs.content);
    },
    ontext(text) { if (inTitle) title += text; },
    onclosetag(tag) { if (tag === 'title') inTitle = false; },
  }, { decodeEntities: true });
  parser.end(html);
  const clean = (v: string, limit: number) => v.replace(/\s+/g, ' ').replace(/\u0000/g, '').trim().slice(0, limit);
  const rawImage = tags.get('og:image:secure_url') || tags.get('og:image') || tags.get('twitter:image');
  let image: string | null = null;
  if (rawImage) {
    try {
      const candidate = new URL(rawImage, url);
      if (isPublicHttpUrl(candidate.href)) image = candidate.href;
    } catch { /* Ignore malformed metadata. */ }
  }
  return {
    title: clean(tags.get('og:title') || tags.get('twitter:title') || title, 110),
    description: clean(tags.get('og:description') || tags.get('description') || tags.get('twitter:description') || '', 480),
    brand: clean(tags.get('og:site_name') || '', 55),
    url, image,
  };
}

export async function fetchPage(raw: string, image = false) {
  const signal = AbortSignal.timeout(12_000);
  const limit = image ? 8 * 1024 * 1024 : 768 * 1024;
  for (let n = 0; n < 4; n++) {
    if (!isPublicHttpUrl(raw)) issue(400, 'Use a public HTTP or HTTPS product page without login details.');
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await dns.lookup(host, { all: true });
    if (!await resolvesPublicly(host, async () => addresses)) issue(400, 'Choose a publicly accessible page.');
    const first = addresses.find(a => a.family === 4) ?? addresses[0];
    // Pin the request to a checked address. Every redirect gets the same checks.
    const result = await new Promise<{ redirect?: string; body?: Buffer; mime?: string }>((resolve, reject) => {
      const request = url.protocol === 'https:' ? https.request : http.request;
      const req = request(url, {
        method: 'GET', agent: false, signal, family: first.family,
        lookup: (_host, _options, callback) => callback(null, first.address, first.family),
        headers: { 'User-Agent': 'Verio-ProductPreview/1.0', 'Accept-Encoding': 'identity',
          Accept: image ? 'image/jpeg, image/png, image/webp' : 'text/html, application/xhtml+xml' },
      }, res => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) {
          resolve({ redirect: res.headers.location });
          res.destroy();
          return;
        }
        const mime = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        const allow = image ? ['image/jpeg', 'image/png', 'image/webp'] : ['text/html', 'application/xhtml+xml'];
        if (res.statusCode !== 200 || !allow.includes(mime)) {
          reject(new Error('Unsupported response'));
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (part: Buffer) => {
          if (size + part.length > limit) {
            if (image) reject(new Error('Image too large'));
            else resolve({ body: Buffer.concat([...chunks, part.subarray(0, limit - size)]), mime });
            res.destroy();
            return;
          }
          chunks.push(part);
          size += part.length;
        });
        res.on('end', () => resolve({ body: Buffer.concat(chunks), mime }));
      });
      req.on('error', reject);
      req.end();
    });
    if (result.redirect) {
      raw = new URL(result.redirect, url).href;
      continue;
    }
    if (!result.body || !result.mime) break;
    return { body: result.body, mime: result.mime, url: url.href };
  }
  return issue(422, 'This site redirects too often. Use the final product link.');
}
