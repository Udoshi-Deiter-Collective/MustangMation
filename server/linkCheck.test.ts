import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { DEFAULT_BLOCK_LIST, createLinkChecker, isPublicHttpUrl } from './linkCheck';

function blocked(ip: string): boolean {
  return DEFAULT_BLOCK_LIST.check(ip, net.isIP(ip) === 4 ? 'ipv4' : 'ipv6');
}

test('DEFAULT_BLOCK_LIST blocks internal ranges and allows public addresses', () => {
  for (const ip of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1',
  ]) {
    assert.equal(blocked(ip), true, ip);
  }
  assert.equal(blocked('93.184.216.34'), false);
  assert.equal(blocked('2606:4700::1111'), false);
});

// WR-07: one address per range that is special-purpose or can embed an internal IPv4 address.
const EXTRA_BLOCKED: Array<[string, string]> = [
  ['NAT64 64:ff9b::/96 (embeds 169.254.169.254)', '64:ff9b::a9fe:a9fe'],
  ['local-use NAT64 64:ff9b:1::/48', '64:ff9b:1::a00:1'],
  ['6to4 2002::/16 (embeds 127.0.0.1)', '2002:7f00:1::1'],
  ['Teredo 2001::/32', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
  ['IPv4-compatible ::/96 (127.0.0.1)', '::7f00:1'],
  ['site-local fec0::/10', 'fec0::1'],
  ['discard-only 100::/64', '100::1'],
  ['IPv6 documentation 2001:db8::/32', '2001:db8::1'],
  ['IPv6 documentation 3fff::/20', '3fff::1'],
  ['TEST-NET-1 192.0.2.0/24', '192.0.2.10'],
  ['TEST-NET-2 198.51.100.0/24', '198.51.100.10'],
  ['TEST-NET-3 203.0.113.0/24', '203.0.113.10'],
  ['6to4 relay anycast 192.88.99.0/24', '192.88.99.1'],
  ['shared address space 100.64.0.0/10', '100.127.255.254'],
  ['benchmarking 198.18.0.0/15', '198.19.0.1'],
  ['IETF protocol assignments 192.0.0.0/24', '192.0.0.8'],
  ['reserved 240.0.0.0/4', '240.0.0.1'],
];

test('DEFAULT_BLOCK_LIST blocks special-purpose and IPv4-embedding ranges (WR-07)', () => {
  for (const [name, ip] of EXTRA_BLOCKED) assert.equal(blocked(ip), true, `${name}: ${ip}`);
  // Neighbours just outside the new ranges stay reachable.
  for (const ip of ['::ffff:93.184.216.34', '2001:4860:4860::8888', '2003::1', '64:ff9c::1', '192.0.3.1', '203.0.114.1', '3fff:1000::1']) {
    assert.equal(blocked(ip), false, ip);
  }
});

test('a host resolving into any WR-07 range is blocked before a socket opens (lookup seam)', async () => {
  for (const [name, address] of EXTRA_BLOCKED) {
    const family = net.isIP(address) as 4 | 6;
    const checker = createLinkChecker({ lookup: async () => [{ address, family }] });
    const [out] = await checker.check(`w-${address}`, ['https://hostile-citation.test/']);
    assert.equal(out.verdict, 'blocked', name);
  }
});

test('isPublicHttpUrl enforces scheme, userinfo, port and length', () => {
  assert.equal(isPublicHttpUrl('ftp://x'), false);
  assert.equal(isPublicHttpUrl('http://user:pw@example.org'), false);
  assert.equal(isPublicHttpUrl('https://example.org:8443/'), false);
  assert.equal(isPublicHttpUrl('javascript:alert(1)'), false);
  assert.equal(isPublicHttpUrl(`https://example.org/${'a'.repeat(2040)}`), false);
  assert.equal(isPublicHttpUrl('https://example.org/a?b=1'), true);
  assert.equal(isPublicHttpUrl('http://169.254.169.254/latest'), false);
});

interface Harness {
  port: number;
  hits: Map<string, number>;
  close: () => Promise<void>;
}

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<Harness> {
  const hits = new Map<string, number>();
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    hits.set(key, (hits.get(key) ?? 0) + 1);
    handler(req, res);
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

function testBlockList(): net.BlockList {
  const list = new net.BlockList();
  list.addSubnet('10.0.0.0', 8, 'ipv4');
  list.addSubnet('169.254.0.0', 16, 'ipv4');
  return list;
}

function testChecker(port: number, extra: Parameters<typeof createLinkChecker>[0] = {}) {
  return createLinkChecker({
    lookup: async (host) => {
      if (host === 'pub.test') return [{ address: '127.0.0.1', family: 4 }];
      if (host === 'internal.test' || host === 'evil.test') return [{ address: '10.0.0.5', family: 4 }];
      if (host === 'vertexaisearch.cloud.google.com') return [{ address: '127.0.0.1', family: 4 }];
      if (host === 'nope.test') {
        throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
      }
      return [{ address: '93.184.216.34', family: 4 }];
    },
    blockList: testBlockList(),
    allowedPorts: [port, 80, 443],
    timeoutMs: 300,
    ...extra,
  });
}

test('default block list: loopback literal and rebinding names are blocked without a socket', async () => {
  const checker = createLinkChecker({
    lookup: async () => [{ address: '10.0.0.5', family: 4 }],
  });
  const out = await checker.check('w1', ['http://127.0.0.1:80/', 'http://evil.test/x']);
  assert.equal(out[0].verdict, 'blocked');
  assert.equal(out[1].verdict, 'blocked');
});

test('verdicts: ok, http_error, HEAD 405 fallback, timeout, dns', async () => {
  const srv = await startServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200); res.end('x'); return; }
    if (req.url === '/missing') { res.writeHead(404); res.end(); return; }
    if (req.url === '/nohead') {
      if (req.method === 'HEAD') { res.writeHead(405); res.end(); return; }
      assert.equal(req.headers.range, 'bytes=0-0');
      res.writeHead(206); res.end('x'); return;
    }
    if (req.url === '/hang') return; // never responds
    res.writeHead(500); res.end();
  });
  try {
    const checker = testChecker(srv.port);
    const base = `http://pub.test:${srv.port}`;
    const out = await checker.check('w1', [`${base}/ok`, `${base}/missing`, `${base}/nohead`, `${base}/hang`, `http://nope.test/`]);
    assert.deepEqual(out.map((o) => o.verdict), ['ok', 'http_error', 'ok', 'timeout', 'dns']);
    assert.equal(out[0].status, 200);
    assert.equal(out[1].status, 404);
    assert.equal(out[2].status, 206);
  } finally {
    await srv.close();
  }
});

test('requests carry only the link-check user agent and no credentials', async () => {
  let seen: http.IncomingHttpHeaders = {};
  const srv = await startServer((req, res) => { seen = req.headers; res.writeHead(200); res.end(); });
  try {
    await testChecker(srv.port).check('w1', [`http://pub.test:${srv.port}/h`]);
    assert.equal(seen['user-agent'], 'MustangMationStudio-LinkCheck/1.0');
    assert.equal(seen.cookie, undefined);
    assert.equal(seen.authorization, undefined);
  } finally {
    await srv.close();
  }
});

test('redirects: more than 3 hops, and a hop into a private host', async () => {
  const srv = await startServer((req, res) => {
    const m = /^\/hop(\d)$/.exec(req.url ?? '');
    if (m) { res.writeHead(302, { Location: `/hop${Number(m[1]) + 1}` }); res.end(); return; }
    if (req.url === '/inward') { res.writeHead(302, { Location: 'http://internal.test/' }); res.end(); return; }
    if (req.url === '/hop-ok') { res.writeHead(302, { Location: '/ok' }); res.end(); return; }
    res.writeHead(200); res.end();
  });
  try {
    const checker = testChecker(srv.port);
    const base = `http://pub.test:${srv.port}`;
    const out = await checker.check('w1', [`${base}/hop1`, `${base}/inward`, `${base}/hop-ok`]);
    assert.deepEqual(out.map((o) => o.verdict), ['too_many_redirects', 'blocked', 'ok']);
  } finally {
    await srv.close();
  }
});

test('results are cached per workspace for 10 minutes', async () => {
  const srv = await startServer((_req, res) => { res.writeHead(200); res.end(); });
  try {
    let clock = 1_000_000;
    const checker = testChecker(srv.port, { now: () => clock });
    const url = `http://pub.test:${srv.port}/c`;
    await checker.check('w1', [url]);
    await checker.check('w1', [url]);
    assert.equal(srv.hits.get('HEAD /c'), 1);
    await checker.check('w2', [url]);
    assert.equal(srv.hits.get('HEAD /c'), 2);
    clock += 10 * 60 * 1000 + 1;
    await checker.check('w1', [url]);
    assert.equal(srv.hits.get('HEAD /c'), 3);
  } finally {
    await srv.close();
  }
});

test('caps at 20 distinct urls and 4 concurrent requests', async () => {
  let inFlight = 0;
  let peak = 0;
  const srv = await startServer((_req, res) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    setTimeout(() => { inFlight -= 1; res.writeHead(200); res.end(); }, 30);
  });
  try {
    const checker = testChecker(srv.port, { timeoutMs: 2000 });
    const urls = Array.from({ length: 25 }, (_, i) => `http://pub.test:${srv.port}/u${i}`);
    const out = await checker.check('w1', [...urls, urls[0]]);
    assert.equal(out.length, 25);
    assert.equal(out.filter((o) => o.verdict === 'ok').length, 20);
    assert.equal(out.filter((o) => o.verdict === 'not_checked').length, 5);
    assert.ok(peak <= 4, `peak ${peak}`);
  } finally {
    await srv.close();
  }
});

test('resolveGroundingRedirect resolves one validated hop, else keeps the original', async () => {
  const srv = await startServer((req, res) => {
    if (req.url === '/grounding-api-redirect/good') { res.writeHead(302, { Location: 'https://publisher.example/article' }); res.end(); return; }
    if (req.url === '/grounding-api-redirect/private') { res.writeHead(302, { Location: 'http://internal.test/' }); res.end(); return; }
    if (req.url === '/grounding-api-redirect/ftp') { res.writeHead(302, { Location: 'ftp://publisher.example/x' }); res.end(); return; }
    if (req.url === '/grounding-api-redirect/none') { res.writeHead(200); res.end(); return; }
    res.writeHead(404); res.end();
  });
  try {
    const checker = testChecker(srv.port);
    const host = `http://vertexaisearch.cloud.google.com:${srv.port}/grounding-api-redirect`;
    assert.equal(await checker.resolveGroundingRedirect(`${host}/good`), 'https://publisher.example/article');
    for (const p of ['private', 'ftp', 'none']) {
      assert.equal(await checker.resolveGroundingRedirect(`${host}/${p}`), `${host}/${p}`);
    }
    const before = [...srv.hits.values()].reduce((a, b) => a + b, 0);
    const other = `http://pub.test:${srv.port}/grounding-api-redirect/good`;
    assert.equal(await checker.resolveGroundingRedirect(other), other);
    const wrongPath = `http://vertexaisearch.cloud.google.com:${srv.port}/other/good`;
    assert.equal(await checker.resolveGroundingRedirect(wrongPath), wrongPath);
    assert.equal([...srv.hits.values()].reduce((a, b) => a + b, 0), before);
  } finally {
    await srv.close();
  }
});
