---
status: partial
phase: 05-editorial-integrity-measured-file-qa
source: [05-VERIFICATION.md]
started: 2026-12-19T01:02:03Z
updated: 2026-12-19T01:02:03Z
---

## Current Test

[awaiting human testing]

## Tests

### 1. Run a real grounded Stage 2 research call (operator spike) with STAGE2_GROUNDING_ENABLED
expected: Each stat gets real grounding-derived http(s) citations with title and date; the parser (server/groundingMap.ts) maps the live response shape, not only the synthetic fixture
result: [pending]

### 2. On a host with flite installed, run the caption alignment integration test and a studio render, then open the word-timing editor
expected: Source reports flite alignment (not estimated), word start/end within tolerance, nudge edits save and make the master stale
result: [pending]

### 3. Render a real master on the deploy host and inspect Stage 4 QA, then publish
expected: Measured LUFS within -14 +/-1, speech onset <=0.33 s, proof <5.0 s, safe-zone and caption checks show measured values; Re-run QA clears a pre-Phase-5 master; publish buttons enabled only after claims sign-off
result: [pending]

### 4. Open the app in a browser and confirm rendered text uses JetBrains Mono, Bricolage Grotesque and DM Sans, with no external font requests
expected: Fonts load from /fonts/*.woff2; CSP-compliant
result: [pending]

### 5. Speech-onset thresholds on a real paid-voice master (ElevenLabs) with the studio music bed
expected: A master whose narration starts at <=0.33 s measures within about 0.05 s of the true onset and passes; one starting at 1.5 s fails; a quiet or breathy voice is not reported 'Not measured'
result: [pending]

### 6. After deploy, open an existing topic that was previously signed off on claims
expected: Claims show 'needs re-sign-off' once for every topic (CLAIMS_REVISION_TAG claims-1 to claims-2); an editor re-signs and publish unlocks. Where only flags changed, the chain node reads 'Claim content changed' with empty parts, with the blockedReason naming the open flags
result: [pending]

### 7. Edit caption word timings on a topic whose voiceover has not been saved (regenerable paid take)
expected: PUT returns 409 TIMINGS_NOT_REPRODUCIBLE with 'Save a voiceover first...'; the editor sees a readable message
result: [pending]

### 8. Trust-boundary and client-state walkthrough: flip run.origin to external on a studio topic via sync, then attempt publish; edit citations concurrently; sign off while the sync queue is draining
expected: Publish still requires current master and measured QA; citation edits bind to identity; sign-off is disabled until the sync queue drains
result: [pending]

## Summary

total: 8
passed: 0
issues: 0
pending: 8
skipped: 0
blocked: 0

## Gaps
