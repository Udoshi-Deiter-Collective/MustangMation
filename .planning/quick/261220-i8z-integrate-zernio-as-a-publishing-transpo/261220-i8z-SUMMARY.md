# Quick Task 261220-i8z: Zernio publishing transport Summary

Zernio added as an alternative publishing transport (one API key for YouTube, TikTok, Instagram, Facebook) via REST with an injected fetch; direct adapters untouched.

## Commits
- b425554 feat: transport setting, Zernio credential, readiness, provider label, .env.example
- 48e9593 feat: Zernio adapter (zernioClient.ts, zernio.ts) and routing in publishers/index.ts
- 486d200 feat: connectivity check, AdminZernioTransportCard, AdminPanel wiring, HANDOFF.md

## Key behaviour
- Default transport is `zernio` only when ZERNIO_API_KEY is in the environment and none is saved; saved value wins; legacy and tampered saved settings load safely.
- One presign + unauthenticated PUT per publishEpisodeToAll call (session memo), one POST /posts per platform with a sha256 Idempotency-Key, bounded poll.
- Host pinning, `redirect: 'error'`, timeouts, path-only API helper, key redaction in errors/logs.
- Instagram draft is rejected (400); TikTok direct_private goes to drafts with an explanatory message.

## Verification
- `npm run lint` clean; `npm test` 1138 pass / 0 fail; `npm run build` succeeds; no diff in youtube.ts, tiktok.ts, meta.ts, types.ts; no VITE_*ZERNIO.
- 15 new tests in server/publishersZernio.test.ts, fake fetch only. No live Zernio call was made. No live publish verified (0 accounts connected).

## Deviations
None. Tests were written together with the implementation rather than as separate RED commits.

## Self-Check: PASSED
