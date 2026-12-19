import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClaimFlagView, ClaimsReview, LinkCheckVerdict } from '../types/claims';
import {
  acknowledgementError, claimsReviewWait, flagBadge, linkStatusText, linkSummary, safeHref, signOffHelper, uniqueLinkCount,
} from './claimsView';

test('linkStatusText maps verdicts to editor copy', () => {
  assert.equal(linkStatusText({ verdict: 'http_error', status: 404 }), 'Dead link · 404');
  assert.equal(linkStatusText({ verdict: 'http_error', status: 503 }), 'Dead link · server error');
  const cases: [LinkCheckVerdict, string][] = [
    ['timeout', 'Dead link · timed out'],
    ['dns', 'Dead link · address not found'],
    ['blocked', 'Dead link · blocked address'],
    ['tls', 'Dead link · secure connection failed'],
    ['too_many_redirects', 'Dead link · too many redirects'],
    ['invalid', 'Dead link · not a web address'],
    ['ok', 'Reachable'],
    ['not_checked', 'Not checked'],
  ];
  for (const [verdict, text] of cases) assert.equal(linkStatusText({ verdict, status: null }), text);
});

test('linkSummary counts results and reports checking', () => {
  const r = (verdict: LinkCheckVerdict) => ({ url: 'https://x.org', verdict, status: null, checkedAt: null });
  assert.equal(linkSummary([r('ok'), r('ok'), r('dns'), r('not_checked')], false), '2 reachable, 1 dead, 1 not checked.');
  assert.equal(linkSummary([], true, 3), 'Checking 3 links…');
  assert.equal(linkSummary([], true, 1), 'Checking 1 link…');
});

test('uniqueLinkCount counts distinct URLs, matching the link-check results map', () => {
  const c = (url: string) => ({ url, title: 't', date: '2026-12-18', dateKind: 'accessed' as const, origin: 'editor' as const });
  assert.equal(uniqueLinkCount([{ citations: [c('https://a.org/'), c('https://a.org/')] }, { citations: [c('https://a.org/'), c('https://b.org/')] }]), 2);
  assert.equal(uniqueLinkCount([]), 0);
});

test('claimsReviewWait holds the review until local edits reach the server', () => {
  assert.equal(claimsReviewWait({ status: 'ready', pendingCount: 0 }), null);
  assert.equal(claimsReviewWait({ status: 'saving', pendingCount: 1 }), 'Saving your latest edits… Claims can be reviewed once they are saved.');
  // A batch in flight with nothing else queued still has not been confirmed.
  assert.ok(claimsReviewWait({ status: 'saving', pendingCount: 0 }));
  assert.match(claimsReviewWait({ status: 'offline', pendingCount: 2 }) ?? '', /not saved yet/);
  assert.equal(claimsReviewWait({ status: 'offline', pendingCount: 0 }), null);
});

test('flagBadge labels each state', () => {
  const f = (state: ClaimFlagView['state']) => ({ state }) as ClaimFlagView;
  assert.deepEqual(flagBadge(f('open')), { label: 'Needs decision', tone: 'warning' });
  assert.deepEqual(flagBadge(f('fixed')), { label: 'Fixed', tone: 'success' });
  assert.deepEqual(flagBadge(f('acknowledged')), { label: 'Acknowledged', tone: 'neutral' });
});

test('signOffHelper explains why sign-off is disabled', () => {
  const base = { hasContent: true, openFlagCount: 0 };
  assert.equal(signOffHelper(base as ClaimsReview), null);
  assert.equal(signOffHelper({ ...base, openFlagCount: 1 } as ClaimsReview), 'Resolve 1 claim flag before signing off.');
  assert.equal(signOffHelper({ ...base, openFlagCount: 3 } as ClaimsReview), 'Resolve 3 claim flags before signing off.');
  assert.equal(signOffHelper({ ...base, hasContent: false } as ClaimsReview), 'Nothing to sign off yet');
});

test('safeHref only returns absolute http(s) URLs', () => {
  assert.equal(safeHref('https://x.org/a'), 'https://x.org/a');
  assert.equal(safeHref('http://x.org'), 'http://x.org');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:x'), null);
  assert.equal(safeHref('//x.org'), null);
  assert.equal(safeHref('not a url'), null);
});

test('acknowledgementError enforces 10-300 characters', () => {
  assert.equal(acknowledgementError('short'), 'Write at least 10 characters.');
  assert.equal(acknowledgementError('x'.repeat(301)), 'Keep it to 300 characters.');
  assert.equal(acknowledgementError('This wording is acceptable.'), null);
  assert.equal(acknowledgementError('   short   '), 'Write at least 10 characters.');
});
