import assert from 'node:assert/strict';
import test from 'node:test';
import { PRODUCTION_CSP } from './securityHeaders';

test('fonts come only from self', () => {
  assert.ok(PRODUCTION_CSP.includes("font-src 'self';") || PRODUCTION_CSP.includes("font-src 'self'"));
  assert.ok(PRODUCTION_CSP.includes("style-src 'self' 'unsafe-inline';"));
  assert.ok(!/googleapis|gstatic/.test(PRODUCTION_CSP));
});

test('other directives are unchanged', () => {
  for (const directive of [
    "default-src 'self'", "script-src 'self'", "img-src 'self' data: blob:", "media-src 'self' data: blob:",
    'frame-src https://www.youtube-nocookie.com https://www.tiktok.com', "object-src 'none'", "base-uri 'none'",
    "frame-ancestors 'none'", "form-action 'self'",
  ]) assert.ok(PRODUCTION_CSP.split('; ').includes(directive), directive);
});
