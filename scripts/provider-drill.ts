import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  evaluateFaultCase, evaluateLiveRetry, FAULT_CASE_IDS, parseProviderCalls, renderDrillReport,
  type FaultCaseId, type FaultObservation, type FaultReportCase, type LiveReportCase,
} from '../server/drillReport';
import { scratchStateDir, startScratch, stopScratch, type ScratchState } from '../server/scratchInstance';
import { startFaultServer, type FaultServer, type FaultStep } from '../server/testSupport/faultServer';

const TOPIC_ID = 13;
const SCRIPT_BODY = {
  topic: { id: TOPIC_ID, title: 'Provider drill topic', learningPearl: 'A drill checks that failures are handled.' },
  pillarName: 'Drill',
  format: 'crosspost-65s',
};

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    label: { type: 'string' },
    'key-env-file': { type: 'string' },
    'routing-snapshot': { type: 'string' },
    out: { type: 'string' },
  },
});

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const label = values.label ?? fail('usage: provider-drill.ts <fault|live|report> --label <l> [--key-env-file <p>] [--routing-snapshot <json>] [--out <md>]');
const stateDir = scratchStateDir(label);
const faultFile = path.join(stateDir, 'drill-fault.json');
const liveFile = path.join(stateDir, 'drill-live.json');

/** Minimal signed-in HTTP client for the scratch studio. Never prints cookies or the password. */
class Client {
  private cookie = '';
  constructor(private readonly base: string) {}

  async login(email: string, password: string): Promise<void> {
    const res = await this.send('POST', '/api/auth/login', { email, password });
    if (res.status !== 200) throw new Error(`Sign-in to the scratch studio failed (${res.status}).`);
    this.cookie = res.setCookies.map((c) => c.split(';')[0]).join('; ');
  }

  async send(method: string, url: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = 150_000): Promise<{ status: number; json: Record<string, unknown>; setCookies: string[] }> {
    const res = await fetch(`${this.base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json', 'X-Studio-Request': '1', Origin: this.base, ...(this.cookie ? { Cookie: this.cookie } : {}), ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    let json: Record<string, unknown> = {};
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { status: res.status, json, setCookies: res.headers.getSetCookie() };
  }
}

async function signedIn(state: ScratchState): Promise<Client> {
  const password = fs.readFileSync(path.join(stateDir, 'admin-password.txt'), 'utf8').trim();
  const client = new Client(`http://127.0.0.1:${state.port}`);
  await client.login(state.adminEmail, password);
  return client;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const logSize = (state: ScratchState) => (fs.existsSync(state.logFile) ? fs.statSync(state.logFile).size : 0);
function logSince(state: ScratchState, offset: number): string {
  const buf = fs.readFileSync(state.logFile);
  return buf.subarray(offset).toString('utf8');
}

interface TerminalJob { state: string; attempt: number; errorCode: string | null; retryable: boolean | null; category: string | null; accepted: boolean }

async function pollJob(client: Client, jobId: string, timeoutMs = 150_000): Promise<TerminalJob> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await client.send('GET', `/api/jobs/${jobId}`);
    const job = (res.json.job ?? {}) as { state?: string; attempt?: number; providerAccepted?: boolean; error?: { code?: string; retryable?: boolean } | null };
    if (job.state && ['failed', 'succeeded', 'cancelled', 'interrupted'].includes(job.state)) {
      return {
        state: job.state, attempt: job.attempt ?? 0, errorCode: job.error?.code ?? null, retryable: job.error?.retryable ?? null,
        category: null, accepted: job.providerAccepted ?? false,
      };
    }
    if (Date.now() > deadline) {
      // A job still running well past the 90 s provider timeout is itself a finding; release it and record the state.
      await client.send('POST', `/api/jobs/${jobId}/cancel`, {});
      return { state: job.state ?? 'unknown', attempt: job.attempt ?? 0, errorCode: null, retryable: null, category: null, accepted: job.providerAccepted ?? false };
    }
    await sleep(1000);
  }
}

interface FaultCaseRecord extends FaultReportCase { jobId?: string; idempotencyKey?: string }

const STEPS: Record<FaultCaseId, FaultStep[]> = {
  'text-503': [{ kind: 'status', status: 503 }],
  'text-429': [{ kind: 'status', status: 429, retryAfterSec: 1 }],
  'text-timeout': [{ kind: 'hang' }],
  'tts-503': [{ kind: 'status', status: 503 }],
  'tts-429': [{ kind: 'status', status: 429, retryAfterSec: 1 }],
  'tts-timeout': [{ kind: 'hang' }],
};

async function runCase(id: FaultCaseId, fault: FaultServer, client: Client, state: ScratchState, stamp: string): Promise<FaultCaseRecord> {
  fault.setSteps(STEPS[id], !id.endsWith('timeout'));
  const requestsBefore = fault.requests.length;
  const offset = logSize(state);
  const started = Date.now();
  let observed: Partial<FaultObservation> = {};
  let jobId: string | undefined;
  let idempotencyKey: string | undefined;
  if (id.startsWith('text')) {
    idempotencyKey = `drill-${id}-${stamp}`;
    const res = await client.send('POST', '/api/pipeline/script', SCRIPT_BODY, { 'Idempotency-Key': idempotencyKey });
    observed = { httpStatus: res.status, category: (res.json.category as string) ?? null, retryable: typeof res.json.retryable === 'boolean' ? res.json.retryable : null };
  } else {
    const submit = await client.send('POST', '/api/jobs', { kind: 'tts', topicId: TOPIC_ID }, { 'Idempotency-Key': `drill-${id}-${stamp}` });
    jobId = (submit.json.job as { id?: string } | undefined)?.id;
    if (!jobId) throw new Error(`${id}: job submit answered ${submit.status} without a job.`);
    const done = await pollJob(client, jobId);
    observed = { jobState: done.state, jobErrorCode: done.errorCode, attempts: done.attempt, spent: done.accepted, category: done.category, retryable: done.retryable, httpStatus: null };
  }
  const elapsedMs = Date.now() - started;
  await sleep(500);
  const providerCalls = parseProviderCalls(logSince(state, offset));
  const full: FaultObservation = {
    httpStatus: null, category: null, retryable: null, ...observed,
    faultRequests: fault.requests.length - requestsBefore,
    elapsedMs,
    providerCalls,
  };
  // The job view carries no category; the provider-call log's last line for this operation is the observed category.
  if (jobId) full.category = providerCalls.filter((c) => c.operation === 'interactions.create:tts').at(-1)?.category ?? null;
  const verdict = evaluateFaultCase(id, full);
  process.stdout.write(`${verdict.pass ? 'PASS' : 'FAIL'} ${id} (${Math.round(elapsedMs / 1000)} s, ${full.faultRequests} fault requests)${verdict.problems.map((p) => `\n     ${p}`).join('')}\n`);
  return { id, observed: full, pass: verdict.pass, problems: verdict.problems, jobId, idempotencyKey };
}

async function faultLeg(): Promise<void> {
  const fault = await startFaultServer({ steps: [{ kind: 'status', status: 503 }], repeatLast: true });
  let state: ScratchState | null = null;
  try {
    state = await startScratch({ label, mode: 'development', geminiBaseUrl: fault.url, routing: 'gemini' });
    const client = await signedIn(state);
    const stamp = String(Date.now());
    const startedAt = new Date().toISOString();
    const cases: FaultCaseRecord[] = [];
    for (const id of FAULT_CASE_IDS) cases.push(await runCase(id, fault, client, state, stamp));
    const keyed = fault.requests.some((r) => !r.hadApiKey);
    if (keyed) process.stdout.write('NOTE: some fault requests carried no API key header.\n');
    fs.writeFileSync(faultFile, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), cases }, null, 2), { mode: 0o600 });
    if (cases.some((c) => !c.pass)) fail('Fault leg finished with mismatches. See drill-fault.json.');
    process.stdout.write('Fault leg passed: 6 of 6 cases.\n');
  } finally {
    await fault.close();
  }
}

async function liveLeg(): Promise<void> {
  const keyFile = values['key-env-file'] ?? fail('live requires --key-env-file <path>.');
  if (!fs.existsSync(faultFile)) fail('Run the fault leg first (drill-fault.json is missing).');
  const faultResult = JSON.parse(fs.readFileSync(faultFile, 'utf8')) as { cases: FaultCaseRecord[] };
  if (faultResult.cases.length !== 6 || faultResult.cases.some((c) => !c.pass)) fail('Refusing the live leg: every fault case must have passed.');
  const text503 = faultResult.cases.find((c) => c.id === 'text-503');
  const tts503 = faultResult.cases.find((c) => c.id === 'tts-503');
  if (!text503?.idempotencyKey || !tts503?.jobId) fail('drill-fault.json lacks the text-503 key or tts-503 job id.');

  await stopScratch(label, { keepData: true });
  const state = await startScratch({ label, reuse: true, mode: 'production', keyEnvFile: keyFile });
  // The instance holds the real key in its environment: always stop it (keeping data and evidence files), also on failure.
  // Failures after this point throw instead of calling fail(), because process.exit would skip this cleanup.
  try {
    await liveCases(state, text503.idempotencyKey!, tts503.jobId!);
  } finally {
    await stopScratch(label, { keepData: true }).catch(() => process.stderr.write(`WARNING: could not stop the live scratch instance; stop it with: scratch-instance.ts stop --label ${label}\n`));
  }
}

async function liveCases(state: ScratchState, text503Key: string, tts503JobId: string): Promise<void> {
  const client = await signedIn(state);
  const probe = await client.send('POST', '/api/admin/connectivity/gemini');
  if (probe.status !== 200 || probe.json.ok !== true) throw new Error('Gemini connectivity probe failed; no paid call was made.');
  const cases: LiveReportCase[] = [];
  const offset = logSize(state);

  const script = await client.send('POST', '/api/pipeline/script', SCRIPT_BODY, { 'Idempotency-Key': text503Key });
  await sleep(500);
  const scriptCalls = parseProviderCalls(logSince(state, offset));
  const scriptVerdict = evaluateLiveRetry({ operation: 'interactions.create:script', succeeded: script.status === 200, callsSinceRestart: scriptCalls, httpStatus: script.status });
  cases.push({ adapter: 'Gemini text (script)', observation: { operation: 'interactions.create:script', succeeded: script.status === 200, callsSinceRestart: scriptCalls, httpStatus: script.status }, ...scriptVerdict });

  const versionsBefore = voiceoverVersionCount(state);
  let retry = await client.send('POST', `/api/jobs/${tts503JobId}/retry`, {}, { 'Idempotency-Key': `drill-live-retry-${Date.now()}` });
  let confirmPaidRequired = false;
  if (retry.status === 409 && retry.json.code === 'JOB_RETRY_CONFIRM_REQUIRED') {
    confirmPaidRequired = true;
    retry = await client.send('POST', `/api/jobs/${tts503JobId}/retry`, { confirmPaid: true }, { 'Idempotency-Key': `drill-live-retry-confirm-${Date.now()}` });
  }
  const newJobId = (retry.json.job as { id?: string } | undefined)?.id;
  const done = newJobId ? await pollJob(client, newJobId) : null;
  await sleep(500);
  const ttsCalls = parseProviderCalls(logSince(state, offset)).filter((c) => c.operation === 'interactions.create:tts');
  const versionsAfter = voiceoverVersionCount(state);
  const ttsObservation = {
    operation: 'interactions.create:tts', succeeded: done?.state === 'succeeded', callsSinceRestart: ttsCalls,
    newVoiceoverVersions: versionsAfter - versionsBefore, jobState: done?.state, confirmPaidRequired,
  };
  cases.push({ adapter: 'Gemini TTS (voiceover job)', observation: ttsObservation, ...evaluateLiveRetry(ttsObservation) });

  fs.writeFileSync(liveFile, JSON.stringify({ finishedAt: new Date().toISOString(), cases }, null, 2), { mode: 0o600 });
  const paid = (op: string) => cases.find((c) => c.observation.operation === op)?.paidCalls ?? 0;
  process.stdout.write(`paid provider calls: text=${paid('interactions.create:script')} tts=${paid('interactions.create:tts')}\n`);
  if (cases.some((c) => !c.pass)) throw new Error('Live leg finished with mismatches. See drill-live.json.');
}

/** Counts saved voiceover takes for the topic by file name; each new take is a new numbered WAV. */
function voiceoverVersionCount(state: ScratchState): number {
  return (fs.readdirSync(state.dataDir, { recursive: true }) as string[]).filter((f) => /VID_013_voiceover_v\d+\.wav$/.test(f)).length;
}

function reportLeg(): void {
  const snapshotFile = values['routing-snapshot'] ?? fail('report requires --routing-snapshot <json file>.');
  const out = values.out ?? fail('report requires --out <md path>.');
  if (!fs.existsSync(faultFile)) fail('drill-fault.json is missing.');
  const fault = JSON.parse(fs.readFileSync(faultFile, 'utf8'));
  const live = fs.existsSync(liveFile) ? JSON.parse(fs.readFileSync(liveFile, 'utf8')) : null;
  const routingSnapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8')) as Record<string, string>;
  fs.writeFileSync(out, renderDrillReport({ generatedAt: new Date().toISOString(), routingSnapshot, fault, live }));
  process.stdout.write(`wrote ${out}\n`);
}

try {
  if (command === 'fault') await faultLeg();
  else if (command === 'live') await liveLeg();
  else if (command === 'report') reportLeg();
  else fail(`Unknown command "${command}".`);
} catch (err) {
  fail(`provider-drill ${command} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
}
process.exit(0);
