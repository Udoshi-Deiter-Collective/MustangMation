import type { JobView } from '../types/jobs';

/** Test fixture builder shared by job unit tests. */
export function makeJob(overrides: Partial<JobView> = {}): JobView {
  return {
    id: 'job-1',
    kind: 'render',
    topicId: 13,
    topicCode: '013',
    sceneNumber: null,
    state: 'queued',
    step: 'queued',
    steps: ['queued', 'narration', 'captions', 'encoding', 'qa_checks'],
    progressPct: null,
    queuePosition: null,
    attempt: 1,
    maxAttempts: 3,
    provider: null,
    paid: false,
    providerAccepted: false,
    forced: false,
    dependsOn: null,
    resumedAfterRestart: false,
    cancelRequested: false,
    canCancel: true,
    createdBy: { userId: 'u1', label: 'Sam' },
    cancelledBy: null,
    createdVia: 'ui',
    createdAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    params: {},
    result: null,
    error: null,
    artifactVersionId: null,
    ...overrides,
  };
}
