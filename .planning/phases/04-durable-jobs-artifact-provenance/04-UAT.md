---
status: partial
phase: 04-durable-jobs-artifact-provenance
source: [04-01-SUMMARY.md, 04-02-SUMMARY.md, 04-03-SUMMARY.md, 04-04-SUMMARY.md, 04-05-SUMMARY.md, 04-06-SUMMARY.md, 04-07-SUMMARY.md, 04-08-SUMMARY.md, 04-09-SUMMARY.md, 04-10-SUMMARY.md, 04-11-SUMMARY.md, 04-12-SUMMARY.md, 04-13-SUMMARY.md, 04-14-SUMMARY.md, 04-15-SUMMARY.md, 04-16-SUMMARY.md, 04-17-SUMMARY.md, 04-18-SUMMARY.md, 04-19-SUMMARY.md, 04-20-SUMMARY.md, 04-21-SUMMARY.md, 04-22-SUMMARY.md, 04-REVIEW-FIX.md]
started: 2026-12-18T16:50:48Z
updated: 2026-12-18T18:28:14Z
---

<!--
Test instance: the phase-4 worktree at HEAD daa3e83, served on 127.0.0.1:3410 on kylo-ren.
- Database: scratch mustangmation_e2e_1797612605_d7c65eae.
- Data directory: the session scratchpad.
- Provider keys: none, so only local flite TTS and FFmpeg run, and nothing paid can be called.
Production on :3100 is untouched.
Reach it from a workstation with `ssh -L 3410:127.0.0.1:3410 kylo-ren`, then open http://localhost:3410.
Logins: /tmp/claude-1000/s/205183382266/scratchpad/uat-logins.txt
-->

## Current Test

[testing paused: tests 3-11 deferred to 04-HUMAN-UAT.md at the user's request]

## Tests

### 1. Cold Start Smoke Test
expected: A fresh database, migrated through 0006, boots the server without errors, job recovery runs, the job runtime starts, and /api/health returns 200.
result: pass
evidence: "Claude booted the worktree on a new scratch DB. The log shows 'job recovery finished' and 'job runtime started' with concurrency render 2 / tts 4 / scene_clip 4, and GET /api/health returned 200."

### 2. Voiceover runs as a visible job
expected: Stage 4 voiceover shows an inline job panel with step and progress, the TopBar Jobs indicator counts it, and on success a new numbered voiceover version appears.
result: pass

### 3. Render master and survive a page reload
expected: Starting the master render shows a progress panel. Reloading the page mid-render brings the panel back attached to the same job, still advancing. On completion the master version history lists the new `_master_vN.mp4`.
result: [pending]

### 4. Server restart during a render (CR-01)
expected: Start a render and tell Claude "restart". Claude SIGKILLs the test server and starts it again straight away. The render must not stay stuck in "running". Within about 45 s it is released, either requeued and finished or shown as interrupted with a retry, and the Jobs tray agrees after a reload.
result: [pending]

### 5. Cancel from the Jobs tray
expected: Open the Jobs indicator and choose Cancel on a running render. A confirm dialog appears, Tab reaches its confirm button, and Esc closes it. Confirming moves the job to Recent as cancelled, says who cancelled it, and returns focus to the row's "Open topic".
result: [pending]

### 6. Duplicate submit joins the running job
expected: Starting the same render again while one is running (a second click, or a second tab) does not start a new job. The UI says it joined the running job, and the tray shows a single active render.
result: [pending]

### 7. Another editor cannot cancel your job
expected: Sign in as the editor in a second browser profile or private window, while the admin's render is running. The editor sees the job but has no Cancel action, or is refused with a clear message.
result: [pending]

### 8. Approval chain names the approver
expected: Approve the storyboard. Stage 4's approval chain shows Storyboard → Voiceover → Master, with the storyboard step naming you and a time. Nothing displays as approved before the server confirms it.
result: [pending]

### 9. Narration edit marks things stale and offers one-click recovery
expected: Edit one scene's narration. Stage 4 shows the stale-narration alert, the render button is disabled with no override, and the chain says the voiceover and master need redoing. "Regenerate voiceover, then render" runs both jobs in order and clears the alert.
result: [pending]

### 10. Stale master cannot be published
expected: While the master is stale (after test 9's edit, before re-rendering), Stage 5 "Publish to all", the per-platform publish actions and "Mark published" are disabled with a reason. After a fresh render they become available. Platform publishing itself is not expected to succeed, because no platform credentials are set.
result: [pending]

### 11. Jobs UI visual and screen-reader pass against 04-UI-SPEC
expected: The indicator, tray, panels and dialogs match the UI-SPEC: dark theme tokens, 40 px targets, and readable progress copy. With a screen reader, job starts and finishes are announced once each, and the dialogs announce as alert dialogs.
result: [pending]

## Summary

total: 11
passed: 2
issues: 0
pending: 9
skipped: 0
blocked: 0

## Gaps

[none yet]
