import assert from 'node:assert/strict';
import test from 'node:test';
import type { PublicationScheduleSlot } from '../../src/types/calendar';
import {
  assertPublicIcalUrl,
  fetchInboundIcalFeed,
  foldIcsLine,
  isPrivateOrReservedIp,
  parseIcsEvents,
  serializeScheduleIcs,
} from './ical';

function sampleSlot(overrides: Partial<PublicationScheduleSlot> = {}): PublicationScheduleSlot {
  return {
    id: overrides.id ?? '11111111-1111-4111-8111-111111111111',
    topicId: overrides.topicId ?? 13,
    platformId: overrides.platformId ?? 'youtube',
    estimatedPublishAt: overrides.estimatedPublishAt ?? '2026-12-24T17:30:00.000Z',
    actualPublishedAt: overrides.actualPublishedAt ?? null,
    actualSource: overrides.actualSource ?? null,
    actualNote: overrides.actualNote ?? null,
    status: overrides.status ?? 'scheduled',
    autoPublish: overrides.autoPublish ?? true,
    publishMode: overrides.publishMode ?? 'unlisted',
    autoPublishError: null,
    autoPublishAttemptedAt: null,
    receiptId: null,
    timezone: 'America/New_York',
    notes: 'Verify hook, check caption; safe zone\nLine 2',
    reminderMinutes: [1440, 30],
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    calendarLinks: [],
  };
}

test('serializeScheduleIcs produces valid folded RFC 5545 output that round-trips through parseIcsEvents', () => {
  const slot = sampleSlot();
  const ics = serializeScheduleIcs(
    [{
      slot,
      topicCode: '013',
      topicTitle: 'The Hidden BNPL Late Fee Trap, Explained; Clearly',
      pillarName: 'Credit & Debt',
      studioUrl: 'https://studio.example.test',
    }],
    { calendarName: 'MustangMation Editorial', timezone: 'America/New_York', now: new Date('2026-12-22T12:00:00.000Z') },
  );

  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT1440M'));
  assert.ok(ics.includes('TRIGGER:-PT30M'));

  // Every folded line must be <= 75 UTF-8 octets
  for (const line of ics.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `Line exceeded 75 octets: ${line}`);
  }

  const parsed = parseIcsEvents(ics);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].uid, `mm-schedule-${slot.id}@mustangmation.studio`);
  assert.equal(parsed[0].startsAt, '2026-12-24T17:30:00.000Z');
  assert.equal(parsed[0].endsAt, '2026-12-24T18:00:00.000Z');
  assert.equal(parsed[0].allDay, false);
  assert.match(parsed[0].title, /The Hidden BNPL Late Fee Trap, Explained; Clearly/);
});

test('parseIcsEvents parses all-day VALUE=DATE, TZID timestamps, and DURATION', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:holiday-1',
    'DTSTART;VALUE=DATE:20261225',
    'SUMMARY:Christmas Day',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:meeting-2',
    'DTSTART;TZID=America/New_York:20261222T140000',
    'DURATION:PT45M',
    'SUMMARY:Editorial Standup',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const events = parseIcsEvents(raw);
  assert.equal(events.length, 2);
  assert.equal(events[0].allDay, true);
  assert.equal(events[0].startsAt, '2026-12-25T00:00:00.000Z');
  assert.equal(events[1].allDay, false);
  assert.equal(events[1].startsAt, '2026-12-22T19:00:00.000Z'); // 14:00 EST = 19:00 UTC
  assert.equal(events[1].endsAt, '2026-12-22T19:45:00.000Z');
});

test('SSRF guards block loopback, RFC1918, metadata, IPv6 ULA, and bad schemes', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  await assert.rejects(assertPublicIcalUrl('http://calendar.example.com/feed.ics'), /https/i);
  await assert.rejects(assertPublicIcalUrl('https://localhost/feed.ics'), /local|private/i);
  await assert.rejects(assertPublicIcalUrl('https://user:pass@calendar.example.com/feed.ics'), /credentials/i);
  await assert.rejects(
    assertPublicIcalUrl('https://evil.example.com/feed.ics', async () => [{ address: '169.254.169.254', family: 4 }]),
    /private|reserved/i,
  );

  // webcal:// normalizes to https:// and succeeds for public IP
  const ok = await assertPublicIcalUrl('webcal://calendar.example.com/public.ics', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  assert.equal(ok.href, 'https://calendar.example.com/public.ics');
});

test('fetchInboundIcalFeed rejects redirects to private targets and parses valid public feeds', async () => {
  const publicLookup = async (host: string) =>
    host === 'internal.evil' ? [{ address: '10.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }];

  await assert.rejects(
    fetchInboundIcalFeed('https://public.example.com/cal.ics', {
      lookupFn: publicLookup,
      fetchFn: async () => new Response(null, { status: 302, headers: { Location: 'https://internal.evil/secret' } }),
    }),
    /private|reserved/i,
  );

  const validIcs = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:e1\r\nDTSTART:20261224T120000Z\r\nSUMMARY:Launch\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const fetched = await fetchInboundIcalFeed('webcal://public.example.com/cal.ics', {
    lookupFn: publicLookup,
    fetchFn: async () => new Response(validIcs, { status: 200, headers: { 'Content-Type': 'text/calendar', ETag: '"v1"' } }),
  });
  assert.equal(fetched.events.length, 1);
  assert.equal(fetched.events[0].title, 'Launch');
  assert.equal(fetched.etag, '"v1"');
  assert.ok(foldIcsLine('A'.repeat(100)).includes('\r\n '));
});
