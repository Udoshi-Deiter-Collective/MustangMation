import http from 'node:http';
import type net from 'node:net';

export type FaultStep = { kind: 'status'; status: 429 | 500 | 502 | 503 | 504; retryAfterSec?: number } | { kind: 'hang' };

/** Only booleans and the path are kept: never header values, query strings (which can carry `key=`) or bodies. */
export interface FaultRequest { method: string; path: string; at: number; hadApiKey: boolean }

export interface FaultServer {
  url: string;
  requests: FaultRequest[];
  setSteps(steps: FaultStep[], repeatLast?: boolean): void;
  close(): Promise<void>;
}

const BODIES: Record<number, { message: string; status: string }> = {
  429: { message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' },
  500: { message: 'An internal error has occurred.', status: 'INTERNAL' },
  502: { message: 'The server is temporarily unavailable.', status: 'UNAVAILABLE' },
  503: { message: 'The model is overloaded. Please try again later.', status: 'UNAVAILABLE' },
  504: { message: 'The request deadline was exceeded.', status: 'DEADLINE_EXCEEDED' },
};

/** A loopback stand-in for the Gemini API. The drill points the SDK at it with GOOGLE_GEMINI_BASE_URL (never in production). */
export function startFaultServer(opts: { steps: FaultStep[]; repeatLast?: boolean }): Promise<FaultServer> {
  let steps = [...opts.steps];
  let repeatLast = opts.repeatLast ?? false;
  let served = 0;
  const requests: FaultRequest[] = [];
  const sockets = new Set<net.Socket>();

  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    requests.push({
      method: req.method ?? 'GET',
      path: url.split('?')[0],
      at: Date.now(),
      hadApiKey: Boolean(req.headers['x-goog-api-key'] || /[?&]key=/.test(url)),
    });
    req.resume();
    const index = Math.min(served, steps.length - 1);
    const step = served < steps.length || repeatLast ? steps[index] : undefined;
    served += 1;
    if (!step || step.kind === 'hang') return;
    const body = BODIES[step.status];
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (step.retryAfterSec !== undefined) headers['Retry-After'] = String(step.retryAfterSec);
    res.writeHead(step.status, headers);
    res.end(JSON.stringify({ error: { code: step.status, message: body.message, status: body.status } }));
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        setSteps(next, repeat = false) {
          steps = [...next];
          repeatLast = repeat;
          served = 0;
        },
        close: () => new Promise<void>((done) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => done());
        }),
      });
    });
  });
}
