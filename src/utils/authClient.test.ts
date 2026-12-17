import test from 'node:test';
import assert from 'node:assert/strict';
import { lengthStatus, localPasswordError, passwordLength } from './passwordHints';
import { oidcStartUrl, parseSsoResult, rateLimitMessage, ssoMessage } from './authApi';
import { onSessionEnded, emitSessionEnded } from './sessionEvents';

test('passwordLength counts code points', () => {
  assert.equal(passwordLength('🔐🔐🔐'), 3);
});

test('lengthStatus and localPasswordError', () => {
  assert.equal(lengthStatus('abc'), '12 characters minimum: 3 of 12');
  assert.equal(localPasswordError('short', 'short'), 'Use at least 12 characters.');
  assert.equal(localPasswordError('aaaaaaaaaaaa', 'aaaaaaaaaaab'), "The two passwords don't match.");
  assert.equal(localPasswordError('aaaaaaaaaaaa', 'aaaaaaaaaaaa'), null);
});

test('oidcStartUrl encodes same-origin returnTo only', () => {
  assert.equal(oidcStartUrl('signin'), '/api/auth/oidc/start?purpose=signin');
  assert.equal(
    oidcStartUrl('reauth', '/admin?section=ai-media&credential=gemini'),
    `/api/auth/oidc/start?purpose=reauth&returnTo=${encodeURIComponent('/admin?section=ai-media&credential=gemini')}`,
  );
  assert.equal(oidcStartUrl('signin', '//evil.example'), '/api/auth/oidc/start?purpose=signin');
  assert.equal(oidcStartUrl('signin', 'https://evil.example'), '/api/auth/oidc/start?purpose=signin');
});

test('parseSsoResult whitelists codes and accepts only a plausible email', () => {
  assert.deepEqual(parseSsoResult('?sso=not_invited&email=a%40b.c'), { code: 'not_invited', email: 'a@b.c' });
  assert.deepEqual(parseSsoResult('?sso=bogus&email=a%40b.c'), { code: 'failed', email: null });
  assert.equal(parseSsoResult('?x=1'), null);
  // Over-long, free text and markup are dropped rather than shown in trusted copy.
  assert.equal(parseSsoResult(`?sso=not_invited&email=${'a'.repeat(250)}%40b.co`)?.email, null);
  assert.equal(parseSsoResult('?sso=not_invited&email=call%20us%20at%20555')?.email, null);
  assert.equal(parseSsoResult('?sso=not_invited&email=%3Cb%3Ex%40y.z')?.email, null);
});

test('ssoMessage copy', () => {
  assert.match(ssoMessage({ code: 'not_invited', email: 'a@b.c' }), /this studio has no invite for a@b\.c\./);
  assert.match(ssoMessage({ code: 'not_invited', email: null }), /for your email address/);
  assert.equal(ssoMessage({ code: 'disabled', email: null }), 'This account is disabled. Ask a studio admin to re-enable it.');
});

test('rateLimitMessage rounds up to minutes', () => {
  assert.equal(rateLimitMessage(120), 'Too many sign-in attempts. Wait 2 minutes and try again.');
  assert.match(rateLimitMessage(5), /Wait 1 minute and/);
  assert.equal(rateLimitMessage(), 'Too many sign-in attempts. Wait a few minutes and try again.');
});

test('onSessionEnded unsubscribes', () => {
  const seen: string[] = [];
  const off = onSessionEnded((r) => seen.push(r));
  emitSessionEnded('SESSION_ENDED');
  off();
  emitSessionEnded('SESSION_ENDED');
  assert.deepEqual(seen, ['SESSION_ENDED']);
});
