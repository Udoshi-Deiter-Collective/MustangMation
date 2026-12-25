import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_SCHEDULING_CONFIG, type PublicationScheduleSlot, type SchedulingConfig } from '../types/calendar';
import type { ContentPillar, TopicItem } from '../types/pipeline';
import {
  classifyScheduleSlot,
  computeTimelinessReport,
  findBlackoutMatch,
  formatVariance,
  suggestNextPreferredSlots,
} from './timelinessMetrics';

function makeSlot(overrides: Partial<PublicationScheduleSlot> = {}): PublicationScheduleSlot {
  return {
    id: overrides.id ?? 'slot-1',
    topicId: overrides.topicId ?? 13,
    platformId: overrides.platformId ?? null,
    estimatedPublishAt: overrides.estimatedPublishAt ?? '2026-12-22T17:00:00.000Z',
    actualPublishedAt: overrides.actualPublishedAt ?? null,
    actualSource: overrides.actualSource ?? null,
    actualNote: overrides.actualNote ?? null,
    status: overrides.status ?? 'scheduled',
    autoPublish: overrides.autoPublish ?? false,
    publishMode: overrides.publishMode ?? 'default',
    autoPublishError: overrides.autoPublishError ?? null,
    autoPublishAttemptedAt: overrides.autoPublishAttemptedAt ?? null,
    receiptId: overrides.receiptId ?? null,
    timezone: overrides.timezone ?? 'America/New_York',
    notes: overrides.notes ?? '',
    reminderMinutes: overrides.reminderMinutes ?? [1440, 30],
    createdAt: overrides.createdAt ?? '2026-12-20T12:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-12-20T12:00:00.000Z',
    calendarLinks: overrides.calendarLinks ?? [],
  };
}

test('classifyScheduleSlot handles early, on_time, late, overdue, upcoming in minutes mode', () => {
  const cfg: SchedulingConfig = {
    ...DEFAULT_SCHEDULING_CONFIG,
    onTimeMode: 'minutes',
    onTimeEarlyGraceMinutes: 60,
    onTimeLateGraceMinutes: 30,
  };
  const now = new Date('2026-12-22T18:00:00.000Z');

  // 20m late <= 30m grace => on_time
  assert.deepEqual(
    classifyScheduleSlot(
      makeSlot({ estimatedPublishAt: '2026-12-22T17:00:00.000Z', actualPublishedAt: '2026-12-22T17:20:00.000Z', status: 'published' }),
      cfg,
      now,
    ),
    { classification: 'on_time', varianceMinutes: 20 },
  );

  // 90m early (< -60m) => early
  assert.deepEqual(
    classifyScheduleSlot(
      makeSlot({ estimatedPublishAt: '2026-12-22T17:00:00.000Z', actualPublishedAt: '2026-12-22T15:30:00.000Z', status: 'published' }),
      cfg,
      now,
    ),
    { classification: 'early', varianceMinutes: -90 },
  );

  // 45m late (> 30m) => late
  assert.deepEqual(
    classifyScheduleSlot(
      makeSlot({ estimatedPublishAt: '2026-12-22T17:00:00.000Z', actualPublishedAt: '2026-12-22T17:45:00.000Z', status: 'published' }),
      cfg,
      now,
    ),
    { classification: 'late', varianceMinutes: 45 },
  );

  // Unpub past est + 30m => overdue
  assert.deepEqual(
    classifyScheduleSlot(makeSlot({ estimatedPublishAt: '2026-12-22T17:00:00.000Z' }), cfg, now),
    { classification: 'overdue', varianceMinutes: null },
  );

  // Unpub future => upcoming
  assert.deepEqual(
    classifyScheduleSlot(makeSlot({ estimatedPublishAt: '2026-12-22T20:00:00.000Z' }), cfg, now),
    { classification: 'upcoming', varianceMinutes: null },
  );
});

test('classifyScheduleSlot handles same_day mode respecting configured timezone', () => {
  const cfg: SchedulingConfig = {
    ...DEFAULT_SCHEDULING_CONFIG,
    defaultTimezone: 'America/New_York', // UTC-5 in December
    onTimeMode: 'same_day',
  };
  // 2026-12-22 10:00 EST (15:00Z) scheduled, published 2026-12-22 23:30 EST (2026-12-23 04:30Z) -> still Dec 22 in NY!
  const result = classifyScheduleSlot(
    makeSlot({
      estimatedPublishAt: '2026-12-22T15:00:00.000Z',
      actualPublishedAt: '2026-12-23T04:30:00.000Z',
      status: 'published',
    }),
    cfg,
    new Date('2026-12-23T05:00:00.000Z'),
  );
  assert.equal(result.classification, 'on_time');
  assert.equal(result.varianceMinutes, 810);
});

test('findBlackoutMatch and suggestNextPreferredSlots skip blocked blackout dates', () => {
  const cfg: SchedulingConfig = {
    ...DEFAULT_SCHEDULING_CONFIG,
    defaultTimezone: 'America/New_York',
    blackoutDates: [
      { id: 'b1', date: '2026-12-24', endDate: '2026-12-25', reason: 'Holiday freeze', mode: 'block' },
    ],
  };
  const hit = findBlackoutMatch('2026-12-25T17:00:00.000Z', cfg);
  assert.equal(hit?.reason, 'Holiday freeze');
  assert.equal(findBlackoutMatch('2026-12-26T17:00:00.000Z', cfg), null);

  const suggestions = suggestNextPreferredSlots(cfg, new Date('2026-12-23T23:30:00.000Z'), 3);
  assert.equal(suggestions.length, 3);
  for (const s of suggestions) {
    assert.equal(findBlackoutMatch(s.iso, cfg), null);
  }
});

test('computeTimelinessReport calculates KPIs, streaks, cadence, platform & pillar breakdowns', () => {
  const topics: TopicItem[] = [
    { id: 1, topicCode: '001', pillarId: 1, title: 'Why Ice Floats', learningPearl: '', status: 'published', priority: 1 },
    { id: 2, topicCode: '002', pillarId: 2, title: 'HYSA Math', learningPearl: '', status: 'producing', priority: 2 },
  ];
  const pillars: ContentPillar[] = [
    { id: 1, code: 'P1', name: 'Everyday Science', topicRange: '001-015', weight: 1 },
    { id: 2, code: 'P2', name: 'Water & Weather', topicRange: '016-030', weight: 1 },
  ];
  const now = new Date('2026-12-22T20:00:00.000Z');
  const slots: PublicationScheduleSlot[] = [
    makeSlot({
      id: 's1', topicId: 1, platformId: 'youtube', status: 'published',
      estimatedPublishAt: '2026-12-18T17:00:00.000Z', actualPublishedAt: '2026-12-18T17:10:00.000Z',
    }),
    makeSlot({
      id: 's2', topicId: 1, platformId: 'tiktok', status: 'published',
      estimatedPublishAt: '2026-12-19T17:00:00.000Z', actualPublishedAt: '2026-12-19T19:00:00.000Z',
    }),
    makeSlot({
      id: 's3', topicId: 2, platformId: 'youtube', status: 'published',
      estimatedPublishAt: '2026-12-21T17:00:00.000Z', actualPublishedAt: '2026-12-21T15:00:00.000Z',
    }),
    makeSlot({
      id: 's4', topicId: 2, platformId: 'instagram', status: 'scheduled',
      estimatedPublishAt: '2026-12-22T15:00:00.000Z', // overdue
    }),
  ];

  const report = computeTimelinessReport(slots, DEFAULT_SCHEDULING_CONFIG, topics, pillars, { now });
  assert.equal(report.totalScheduled, 4);
  assert.equal(report.totalPublished, 3);
  assert.equal(report.earlyCount, 1);
  assert.equal(report.onTimeCount, 1);
  assert.equal(report.lateCount, 1);
  assert.equal(report.overdueCount, 1);
  assert.equal(report.onTimeRatePct, 66.7);
  assert.equal(report.currentOnTimeStreak, 1);
  assert.equal(report.longestOnTimeStreak, 1);
  assert.equal(report.byPlatform.find((p) => p.key === 'youtube')?.onTimeRatePct, 100);
  assert.equal(report.byPillar.find((p) => p.pillarId === 1)?.published, 2);
  assert.equal(formatVariance(-90), '1h 30m early');
  assert.equal(formatVariance(0), 'Exact');
});
