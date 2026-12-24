import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { getLogger } from './logger';

// Structurally identical to LinkCheckVerdict / LinkCheckView in src/types/claims.ts (plan 05-01);
// plan 05-09 switches to that import and pins the two together with `satisfies`.
export type LinkVerdict =
  | 'ok'
  | 'http_error'
  | 'timeout'
  | 'dns'
  | 'blocked'
  | 'tls'
  | 'too_many_redirects'
  | 'invalid'
  | 'not_checked';

export interface LinkCheckView {
  url: string;
  verdict: LinkVerdict;
  status: number | null;
  checkedAt: string | null;
}

export interface ResolvedAddress {
  address: string;
  family: number;
}
export type AddressResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface LinkCheckerOptions {
  /** Test seam: replaces dns.lookup(host, { all: true }). Results are still block-list checked. */
  lookup?: AddressResolver;
  blockList?: net.BlockList;
  allowedPorts?: number[];
  timeoutMs?: number;
  now?: () => number;
  maxUrls?: number;
  concurrency?: number;
}

export interface LinkChecker {
  check(workspaceId: string, urls: string[]): Promise<LinkCheckView[]>;
  resolveGroundingRedirect(url: string): Promise<string>;
}

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 3;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_URLS = 20;
const DEFAULT_CONCURRENCY = 4;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;
const USER_AGENT = 'MustangMationStudio-LinkCheck/1.0';
const GROUNDING_HOST = 'vertexaisearch.cloud.google.com';
const GROUNDING_PATH_PREFIX = '/grounding-api-redirect/';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HEAD_FALLBACK_STATUSES = new Set([403, 405, 501]);

function buildDefaultBlockList(): net.BlockList {
  const list = new net.BlockList();
  const v4: Array<[string, number]> = [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24], // TEST-NET-1
    ['192.88.99.0', 24], // 6to4 relay anycast (deprecated)
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24], // TEST-NET-3
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ];
  for (const [net4, prefix] of v4) list.addSubnet(net4, prefix, 'ipv4');
  // IPv4-mapped ::ffff:0:0/96 needs no entry: BlockList checks it against the IPv4 rules above. The ranges below can
  // embed or translate to an arbitrary IPv4 address (WR-07), which BlockList does NOT map, so they are blocked whole:
  // a hostile citation domain only needs a AAAA record in one of them to reach an internal address.
  const v6: Array<[string, number]> = [
    ['::', 96], // unspecified, loopback-adjacent and deprecated IPv4-compatible ::a.b.c.d
    ['::1', 128],
    ['64:ff9b::', 96], // NAT64 well-known prefix
    ['64:ff9b:1::', 48], // local-use NAT64
    ['100::', 64], // discard-only
    ['2001::', 32], // Teredo
    ['2001:db8::', 32], // documentation
    ['2002::', 16], // 6to4
    ['3fff::', 20], // documentation (RFC 9637)
    ['fc00::', 7], // unique local
    ['fe80::', 10], // link-local
    ['fec0::', 10], // site-local (deprecated)
    ['ff00::', 8], // multicast
  ];
  for (const [net6, prefix] of v6) list.addSubnet(net6, prefix, 'ipv6');
  return list;
}

/** IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is evaluated against the IPv4 rules by Node's BlockList. */
export const DEFAULT_BLOCK_LIST: net.BlockList = buildDefaultBlockList();

function isAddressBlocked(list: net.BlockList, address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return true; // unparseable address: fail closed
  return list.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

type UrlProblem = 'invalid' | 'blocked';

interface UrlRules {
  blockList: net.BlockList;
  allowedPorts: number[] | null;
}

function validateUrl(raw: string, rules: UrlRules): { url: URL } | { problem: UrlProblem } {
  if (raw.length > MAX_URL_LENGTH) return { problem: 'invalid' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { problem: 'invalid' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { problem: 'invalid' };
  if (url.username || url.password) return { problem: 'invalid' };
  if (rules.allowedPorts) {
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    if (!rules.allowedPorts.includes(port)) return { problem: 'invalid' };
  } else if (url.port && url.port !== '80' && url.port !== '443') {
    return { problem: 'invalid' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return { problem: 'invalid' };
  if (net.isIP(host) !== 0 && isAddressBlocked(rules.blockList, host)) return { problem: 'blocked' };
  return { url };
}

export function isPublicHttpUrl(
  raw: string,
  opts: { blockList?: net.BlockList; allowedPorts?: number[] } = {},
): boolean {
  return 'url' in validateUrl(raw, { blockList: opts.blockList ?? DEFAULT_BLOCK_LIST, allowedPorts: opts.allowedPorts ?? null });
}

const systemResolver: AddressResolver = async (hostname) => {
  const results = await dns.promises.lookup(hostname, { all: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

/** Whether every address a name points at is public. Rejects when the name cannot be looked up. */
export async function resolvesPublicly(hostname: string, lookup: AddressResolver = systemResolver): Promise<boolean> {
  const addresses = await lookup(hostname);
  return addresses.length > 0 && addresses.every(({ address }) => !isAddressBlocked(DEFAULT_BLOCK_LIST, address));
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function errCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return '';
}

function verdictForError(err: unknown, signal: AbortSignal): LinkVerdict {
  const code = errCode(err);
  if (signal.aborted || code === 'AbortError' || code === 'ABORT_ERR' || code === 'ETIMEDOUT' || code === 'TimeoutError') {
    return 'timeout';
  }
  if (code === 'EBLOCKED') return 'blocked';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NODATA') return 'dns';
  if (
    code.startsWith('ERR_TLS') ||
    code.startsWith('ERR_SSL') ||
    code.startsWith('CERT_') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  ) {
    return 'tls';
  }
  return 'dns'; // connection refused/reset etc.: the target is not reachable, reported as unreachable
}

interface HopResult {
  status: number;
  location: string | null;
}

class RedirectLimitError extends Error {}

export function createLinkChecker(opts: LinkCheckerOptions = {}): LinkChecker {
  const blockList = opts.blockList ?? DEFAULT_BLOCK_LIST;
  const resolver = opts.lookup ?? systemResolver;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const maxUrls = opts.maxUrls ?? DEFAULT_MAX_URLS;
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const rules: UrlRules = { blockList, allowedPorts: opts.allowedPorts ?? null };
  const cache = new Map<string, { view: LinkCheckView; expires: number }>();

  // dns.lookup replacement handed to the socket: validates EVERY resolved address and returns only
  // those, so the connection is pinned to what was checked (no rebinding window).
  const pinnedLookup = (
    hostname: string,
    options: dns.LookupOptions,
    callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void,
  ): void => {
    resolver(hostname).then(
      (addrs) => {
        if (addrs.length === 0) {
          callback(coded('ENOTFOUND', `no addresses for ${hostname}`), '', 4);
          return;
        }
        if (addrs.some((a) => isAddressBlocked(blockList, a.address))) {
          callback(coded('EBLOCKED', 'address not allowed'), '', 4);
          return;
        }
        if (options.all) {
          callback(null, addrs.map((a) => ({ address: a.address, family: a.family })));
        } else {
          callback(null, addrs[0].address, addrs[0].family);
        }
      },
      (err: unknown) => callback(err as NodeJS.ErrnoException, '', 4),
    );
  };

  function hop(url: URL, method: 'HEAD' | 'GET', signal: AbortSignal): Promise<HopResult> {
    return new Promise((resolve, reject) => {
      const transport = url.protocol === 'https:' ? https : http;
      const headers: Record<string, string> = { 'User-Agent': USER_AGENT, Accept: '*/*' };
      if (method === 'GET') headers.Range = 'bytes=0-0';
      const req = transport.request(
        url,
        { method, headers, lookup: pinnedLookup as never, signal, timeout: timeoutMs, agent: false },
        (res) => {
          const loc = res.headers.location;
          const result: HopResult = { status: res.statusCode ?? 0, location: typeof loc === 'string' ? loc : null };
          res.resume();
          res.destroy(); // never read the body
          resolve(result);
        },
      );
      req.on('timeout', () => req.destroy(coded('ETIMEDOUT', 'socket timeout')));
      req.on('error', reject);
      req.end();
    });
  }

  async function requestWithFallback(url: URL, signal: AbortSignal): Promise<HopResult> {
    const head = await hop(url, 'HEAD', signal);
    if (!HEAD_FALLBACK_STATUSES.has(head.status)) return head;
    return hop(url, 'GET', signal);
  }

  async function checkOne(raw: string): Promise<LinkCheckView> {
    const stamp = (verdict: LinkVerdict, status: number | null): LinkCheckView => ({
      url: raw,
      verdict,
      status,
      checkedAt: new Date(now()).toISOString(),
    });
    const first = validateUrl(raw, rules);
    if ('problem' in first) return stamp(first.problem, null);
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      let current = first.url;
      for (let redirects = 0; ; redirects += 1) {
        const result = await requestWithFallback(current, signal);
        if (REDIRECT_STATUSES.has(result.status) && result.location) {
          if (redirects >= MAX_REDIRECTS) throw new RedirectLimitError();
          let next: URL;
          try {
            next = new URL(result.location, current);
          } catch {
            return stamp('invalid', null);
          }
          const checked = validateUrl(next.toString(), rules);
          if ('problem' in checked) return stamp('blocked', null);
          current = checked.url;
          continue;
        }
        if (result.status >= 400) return stamp('http_error', result.status);
        return stamp('ok', result.status);
      }
    } catch (err) {
      if (err instanceof RedirectLimitError) return stamp('too_many_redirects', null);
      return stamp(verdictForError(err, signal), null);
    }
  }

  function remember(key: string, view: LinkCheckView): void {
    cache.delete(key);
    cache.set(key, { view, expires: now() + CACHE_TTL_MS });
    while (cache.size > CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  }

  function logUrl(raw: string): string {
    try {
      const u = new URL(raw);
      return u.origin + u.pathname;
    } catch {
      return 'invalid-url';
    }
  }

  async function check(workspaceId: string, urls: string[]): Promise<LinkCheckView[]> {
    const distinct = [...new Set(urls)];
    const results: LinkCheckView[] = new Array<LinkCheckView>(distinct.length);
    const pending: number[] = [];
    distinct.forEach((url, index) => {
      if (index >= maxUrls) {
        results[index] = { url, verdict: 'not_checked', status: null, checkedAt: null };
        return;
      }
      const hit = cache.get(`${workspaceId}|${url}`);
      if (hit && hit.expires > now()) {
        results[index] = hit.view;
        return;
      }
      pending.push(index);
    });
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < pending.length) {
        const index = pending[cursor];
        cursor += 1;
        const view = await checkOne(distinct[index]);
        results[index] = view;
        remember(`${workspaceId}|${distinct[index]}`, view);
        getLogger().debug({ url: logUrl(view.url), verdict: view.verdict, status: view.status }, 'link check');
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
    return results;
  }

  async function resolveGroundingRedirect(raw: string): Promise<string> {
    const parsed = validateUrl(raw, rules);
    if (!('url' in parsed)) return raw;
    if (parsed.url.hostname !== GROUNDING_HOST || !parsed.url.pathname.startsWith(GROUNDING_PATH_PREFIX)) return raw;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const result = await hop(parsed.url, 'GET', signal);
      if (!REDIRECT_STATUSES.has(result.status) || !result.location) return raw;
      const target = validateUrl(new URL(result.location, parsed.url).toString(), rules);
      if (!('url' in target)) return raw;
      // The target is never fetched here, but make sure its name does not point inward.
      const host = target.url.hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(host) === 0) {
        const addrs = await resolver(host);
        if (addrs.length === 0 || addrs.some((a) => isAddressBlocked(blockList, a.address))) return raw;
      }
      return target.url.toString();
    } catch {
      return raw;
    }
  }

  return { check, resolveGroundingRedirect };
}

export const linkChecker: LinkChecker = createLinkChecker();
export const resolveGroundingRedirect = (url: string): Promise<string> => linkChecker.resolveGroundingRedirect(url);
export type { LinkChecker as LinkCheckerApi };
