/** Pure logic for the EPIS-05 provider failure drill: log parsing, expectations per fault case, and the markdown report. */

export type FaultCaseId = 'text-503' | 'text-429' | 'text-timeout' | 'tts-503' | 'tts-429' | 'tts-timeout';
export const FAULT_CASE_IDS: readonly FaultCaseId[] = ['text-503', 'text-429', 'text-timeout', 'tts-503', 'tts-429', 'tts-timeout'];

export interface ProviderCallLine {
  time: string | number | null;
  provider: string;
  operation: string;
  model: string | null;
  category: string;
  attempt: number | null;
}

/** Only `provider call` JSON lines count; anything else in the server log is skipped. */
export function parseProviderCalls(logText: string): ProviderCallLine[] {
  const calls: ProviderCallLine[] = [];
  for (const raw of logText.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('{')) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (parsed.msg !== 'provider call') continue;
    calls.push({
      time: typeof parsed.time === 'string' || typeof parsed.time === 'number' ? parsed.time : null,
      provider: String(parsed.provider ?? ''),
      operation: String(parsed.operation ?? ''),
      model: typeof parsed.model === 'string' ? parsed.model : null,
      category: String(parsed.category ?? ''),
      attempt: typeof parsed.attempt === 'number' ? parsed.attempt : null,
    });
  }
  return calls;
}

export interface FaultObservation {
  /** Text cases: the HTTP status. TTS cases: null (the job outcome is in jobState). */
  httpStatus: number | null;
  category: string | null;
  retryable: boolean | null;
  faultRequests: number;
  elapsedMs: number;
  /** Provider-call log lines for this case's operation. */
  providerCalls: ProviderCallLine[];
  jobState?: string;
  jobErrorCode?: string | null;
  attempts?: number;
  spent?: boolean;
}

export interface FaultExpectation {
  httpStatus: number | null;
  category: string | null;
  retryable: boolean;
  faultRequests: number;
  minElapsedMs?: number;
  jobState?: 'failed';
  jobErrorCode?: string;
  attempts?: number;
  spent?: boolean;
  operation: string;
  callCategory: string;
  /** Expected number of provider-call log lines. */
  callCount: number;
}

/** Retry budgets the drill expects from the default configuration; the drill runs with those defaults. */
export const GEMINI_ATTEMPTS = 3;
export const JOB_ATTEMPTS = 3;

export function expectedFor(id: FaultCaseId): FaultExpectation {
  switch (id) {
    case 'text-503':
      return { httpStatus: 503, category: 'overloaded', retryable: true, faultRequests: GEMINI_ATTEMPTS, operation: 'interactions.create:script', callCategory: 'overloaded', callCount: 1 };
    case 'text-429':
      return { httpStatus: 429, category: 'rate_limited', retryable: true, faultRequests: 1, operation: 'interactions.create:script', callCategory: 'rate_limited', callCount: 1 };
    case 'text-timeout':
      return { httpStatus: 504, category: 'timed_out', retryable: true, faultRequests: 1, minElapsedMs: 85_000, operation: 'interactions.create:script', callCategory: 'timed_out', callCount: 1 };
    case 'tts-503':
      return { httpStatus: null, category: 'overloaded', retryable: true, faultRequests: JOB_ATTEMPTS, jobState: 'failed', jobErrorCode: 'PROVIDER_FAILED', attempts: JOB_ATTEMPTS, spent: false, operation: 'interactions.create:tts', callCategory: 'overloaded', callCount: JOB_ATTEMPTS };
    case 'tts-429':
      return { httpStatus: null, category: 'rate_limited', retryable: true, faultRequests: JOB_ATTEMPTS, jobState: 'failed', jobErrorCode: 'PROVIDER_FAILED', attempts: JOB_ATTEMPTS, spent: false, operation: 'interactions.create:tts', callCategory: 'rate_limited', callCount: JOB_ATTEMPTS };
    case 'tts-timeout':
      return { httpStatus: null, category: 'timed_out', retryable: false, faultRequests: 1, jobState: 'failed', attempts: 1, operation: 'interactions.create:tts', callCategory: 'timed_out', callCount: 1 };
  }
}

export function evaluateFaultCase(id: FaultCaseId, observed: FaultObservation): { pass: boolean; problems: string[] } {
  const want = expectedFor(id);
  const problems: string[] = [];
  const check = (label: string, got: unknown, expected: unknown): void => {
    if (got !== expected) problems.push(`${label}: expected ${String(expected)}, observed ${String(got)}`);
  };
  if (want.httpStatus !== null) check('HTTP status', observed.httpStatus, want.httpStatus);
  check('category', observed.category, want.category);
  check('retryable', observed.retryable, want.retryable);
  check('requests reaching fault endpoint', observed.faultRequests, want.faultRequests);
  if (want.minElapsedMs !== undefined && observed.elapsedMs < want.minElapsedMs) {
    problems.push(`elapsed: expected >= ${want.minElapsedMs} ms, observed ${Math.round(observed.elapsedMs)} ms`);
  }
  if (want.jobState) check('job state', observed.jobState, want.jobState);
  if (want.jobErrorCode) check('job error code', observed.jobErrorCode, want.jobErrorCode);
  if (want.attempts !== undefined) check('job attempts', observed.attempts, want.attempts);
  if (want.spent !== undefined) check('spent', observed.spent, want.spent);
  const calls = observed.providerCalls.filter((c) => c.operation === want.operation);
  check(`provider-call lines for ${want.operation}`, calls.length, want.callCount);
  for (const call of calls) {
    if (call.category !== want.callCategory) problems.push(`provider-call category: expected ${want.callCategory}, observed ${call.category}`);
  }
  return { pass: problems.length === 0, problems };
}

export interface LiveObservation {
  operation: string;
  succeeded: boolean;
  /** Provider-call lines written after the restart. */
  callsSinceRestart: ProviderCallLine[];
  /** Voiceover artifact versions created by the retry (TTS only). */
  newVoiceoverVersions?: number;
  httpStatus?: number | null;
  jobState?: string;
  confirmPaidRequired?: boolean;
}

export function evaluateLiveRetry(observed: LiveObservation): { pass: boolean; problems: string[]; paidCalls: number } {
  const problems: string[] = [];
  if (!observed.succeeded) problems.push('the retried operation did not succeed');
  const forOperation = observed.callsSinceRestart.filter((c) => c.operation === observed.operation);
  const okCalls = forOperation.filter((c) => c.category === 'ok');
  if (okCalls.length !== 1) problems.push(`expected exactly one ok provider call for ${observed.operation}, observed ${okCalls.length}`);
  if (forOperation.length !== okCalls.length) problems.push(`unexpected failed provider calls for ${observed.operation}: ${forOperation.length - okCalls.length}`);
  if (observed.operation.endsWith(':tts') && observed.newVoiceoverVersions !== 1) {
    problems.push(`expected exactly one new voiceover version, observed ${observed.newVoiceoverVersions ?? 0}`);
  }
  return { pass: problems.length === 0, problems, paidCalls: forOperation.length };
}

export interface FaultReportCase {
  id: FaultCaseId;
  observed: FaultObservation;
  pass: boolean;
  problems: string[];
}

export interface LiveReportCase { adapter: string; observation: LiveObservation; pass: boolean; problems: string[]; paidCalls: number }

export interface DrillReportInput {
  generatedAt: string;
  routingSnapshot: Record<string, string>;
  fault: { startedAt: string; finishedAt: string; cases: FaultReportCase[] } | null;
  live: { cases: LiveReportCase[] } | null;
}

const ADAPTER: Record<FaultCaseId, { adapter: string; fault: string }> = {
  'text-503': { adapter: 'Gemini text (script)', fault: '503 overloaded, every request' },
  'text-429': { adapter: 'Gemini text (script)', fault: '429 rate limited, Retry-After 1' },
  'text-timeout': { adapter: 'Gemini text (script)', fault: 'no answer (90 s SDK timeout)' },
  'tts-503': { adapter: 'Gemini TTS (voiceover job)', fault: '503 overloaded, every request' },
  'tts-429': { adapter: 'Gemini TTS (voiceover job)', fault: '429 rate limited, Retry-After 1' },
  'tts-timeout': { adapter: 'Gemini TTS (voiceover job)', fault: 'no answer (90 s SDK timeout)' },
};

const cell = (value: unknown): string => String(value ?? '-').replace(/\|/g, '/');

export function renderDrillReport(input: DrillReportInput): string {
  const lines: string[] = ['# Provider failure drill (EPIS-05)', '', `Generated ${input.generatedAt}.`, '', '## Routing snapshot', ''];
  lines.push('| Route | Provider |', '| --- | --- |');
  for (const [route, provider] of Object.entries(input.routingSnapshot)) lines.push(`| ${cell(route)} | ${cell(provider)} |`);
  lines.push('', '## Adapter results', '');
  lines.push('| Adapter | Fault | HTTP/job outcome | Category | Retryable | Requests reaching fault endpoint | Attempts | Spent | Live retry | Paid calls on success |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const live = input.live?.cases ?? [];
  for (const c of input.fault?.cases ?? []) {
    const meta = ADAPTER[c.id];
    const liveCase = live.find((l) => (c.id.startsWith('text') ? l.observation.operation.endsWith(':script') : l.observation.operation.endsWith(':tts')));
    const showLive = liveCase && (c.id === 'text-503' || c.id === 'tts-503');
    const outcome = c.observed.httpStatus !== null ? `HTTP ${c.observed.httpStatus}` : `job ${cell(c.observed.jobState)} (${cell(c.observed.jobErrorCode)})`;
    lines.push([
      meta.adapter, `${meta.fault} (${c.id})`, `${outcome}${c.pass ? '' : ' MISMATCH'}`, c.observed.category, c.observed.retryable,
      c.observed.faultRequests, c.observed.attempts ?? c.observed.providerCalls.length, c.observed.spent === undefined ? 'n/a' : c.observed.spent ? 'yes' : 'no',
      showLive ? (liveCase.pass ? 'succeeded' : 'FAILED') : '-', showLive ? liveCase.paidCalls : '-',
    ].map(cell).join(' | ').replace(/^/, '| ').replace(/$/, ' |'));
  }
  const problems = (input.fault?.cases ?? []).filter((c) => !c.pass);
  const liveProblems = live.filter((l) => !l.pass);
  if (problems.length || liveProblems.length) {
    lines.push('', '## Findings', '');
    for (const c of problems) for (const p of c.problems) lines.push(`- ${c.id}: ${p}`);
    for (const l of liveProblems) for (const p of l.problems) lines.push(`- live ${l.adapter}: ${p}`);
  }
  lines.push(
    '', '## Not exercised', '',
    '- OpenAI: not routed in production; no credential configured for the drill.',
    '- ElevenLabs: not routed in production (voiceover routes to Gemini); no paid test spent.',
    '- Deepgram: not routed in production (captions use the local studio engine).',
    '- Runway/Veo: scene clips are routed to Runway in production, but each attempt is a paid video render; not exercised to avoid spend.',
    '- captions=studio: local FFmpeg/flite engine, no network provider to fail.',
    '',
  );
  return lines.join('\n');
}
