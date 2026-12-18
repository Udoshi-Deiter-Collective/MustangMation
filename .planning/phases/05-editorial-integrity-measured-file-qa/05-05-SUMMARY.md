---
phase: 05-editorial-integrity-measured-file-qa
plan: 05
subsystem: editorial-integrity
tags: [ssrf, link-check, grounding, citations]
requires: []
provides:
  - server/linkCheck.ts (createLinkChecker, DEFAULT_BLOCK_LIST, isPublicHttpUrl, resolveGroundingRedirect, linkChecker)
  - server/groundingMap.ts (extractGrounding, statByteRanges, mapAnnotationsToStats)
affects: [05-09]
tech-stack:
  added: []
  patterns: [pinned validated DNS lookup, byte-span annotation mapping]
key-files:
  created:
    - server/linkCheck.ts
    - server/linkCheck.test.ts
    - server/groundingMap.ts
    - server/groundingMap.test.ts
    - server/testSupport/fixtures/grounding/interaction-json.json
    - server/testSupport/fixtures/grounding/README.md
  modified: []
key-decisions:
  - "LinkVerdict declared locally (plus 'not_checked'); 05-09 switches to src/types/claims.ts"
  - "Literal blocked IPs yield 'blocked' (not 'invalid'); malformed/oversized/bad-scheme/port URLs yield 'invalid'"
  - "Connection refused/reset maps to 'dns' (unreachable) since the verdict set has no network category"
requirements-completed: [EDIT-01]
duration: 20min
completed: 2026-12-18
---

# Phase 5 Plan 05: Link Checker and Grounding Mapper Summary

SSRF-safe, bounded citation link checker (pinned validated DNS, re-validated manual redirects) plus a multibyte-safe mapper from Gemini url_citation annotations onto research stats.

## Tasks
1. Link checker and grounding redirect resolver: commit 447c856
2. Grounding annotation to stat mapping with synthetic fixture: commit fa09ae0

## Deviations from Plan
None in behavior. Notes:
- The grounding fixture is synthetic (shaped from SDK typings), per plan; README says so.
- `check()` returns one result per distinct URL (input order); URLs beyond the first 20 distinct get `not_checked`.
- Redirect-resolver tests use `http://vertexaisearch.cloud.google.com:<port>` via injected lookup; production use is https:443.

## Verification
`npm run lint` clean, `npm test` 914 pass / 0 fail, `npm run build` green. Tests bind 127.0.0.1 only; no external network.

## Known Stubs
None.

## Self-Check: PASSED
