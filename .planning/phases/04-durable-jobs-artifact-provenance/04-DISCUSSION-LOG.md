# Phase 4: Durable Jobs & Artifact Provenance - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-17
**Phase:** 04-durable-jobs-artifact-provenance
**Areas discussed:** Job engine & restarts, Duplicates/retries/spend, Job visibility & cancel, Provenance/approvals/retention

---

## Job engine & restarts

**Q:** Where should jobs execute?

| Option | Selected |
|--------|----------|
| In the web process | ✓ |
| Separate worker service |  |
| You decide |  |

**User's choice:** In the web process: worker loop in mustangmation.service claims jobs from a PG table with SKIP LOCKED; structured so a separate worker can be split out later

**Q:** Concurrency on kylo-ren

| Option | Selected |
|--------|----------|
| Per-kind limits, env-tunable | ✓ |
| One job at a time |  |
| You decide |  |

**User's choice:** Per-kind limits, env-tunable (e.g. 2 renders, 4 TTS, 4 clip polls); extra jobs queue with position shown

**Q:** Running job at restart

| Option | Selected |
|--------|----------|
| Resume where safe, else fail | ✓ |
| Always fail cleanly |  |
| Always resume |  |

**User's choice:** Resume where safe, else fail: local work restarts; paid work with a provider task id resumes polling (never resubmits); paid mid-call with no task id fails 'interrupted — retry?'

**Q:** Progress transport

| Option | Selected |
|--------|----------|
| Polling | ✓ |
| Server-Sent Events |  |
| You decide |  |

**User's choice:** Polling (~2 s while a job is active, visible-tab); MCP get_job tool

---

## Duplicates, retries, spend

**Q:** Same job

| Option | Selected |
|--------|----------|
| Input fingerprint | ✓ |
| Client idempotency key only |  |
| Fingerprint + per-topic lock |  |

**User's choice:** Input fingerprint (kind+topic+exact inputs); same fingerprint while queued/running or succeeded with artifact on disk returns that job, across users/tabs/MCP

**Q:** Fresh take

| Option | Selected |
|--------|----------|
| Explicit 'New take' | ✓ |
| Not allowed |  |

**User's choice:** Explicit 'New take' action / MCP force:true bypasses dedup, shows cost warning, audited

**Q:** Paid auto-retry

| Option | Selected |
|--------|----------|
| Only before money is spent | ✓ |
| Never |  |
| Retry all retryable |  |

**User's choice:** Only before money is spent; after provider accepted/charged never auto-resubmit — resume polling or fail actionable

**Q:** Retry bounds

| Option | Selected |
|--------|----------|
| 3 attempts 5s-60s | ✓ |
| 5 attempts up to 5 min |  |
| You decide |  |

**User's choice:** 3 attempts, 5 s→60 s exponential with jitter, ~2 min cap, env-tunable, honour Retry-After; non-retryable stop immediately with classified message

---

## Job visibility & cancel

**Q:** Where

| Option | Selected |
|--------|----------|
| Inline + global tray |  |
| Inline only |  |
| Dedicated Jobs page |  |

**User's choice:** Inline per Stage 4 control + TopBar Jobs indicator/tray listing active and recent jobs across topics (starter, status, elapsed, cancel)

**Q:** Progress detail

| Option | Selected |
|--------|----------|
| Named steps + percent | ✓ |
| Status only |  |

**User's choice:** Named steps + real percent where measurable (FFmpeg frames); provider steps show elapsed only; queued position

**Q:** Cancel paid accepted job

| Option | Selected |
|--------|----------|
| Stop+discard, warn billed |  |
| Keep result if it arrives |  |

**User's choice:** Provider cancel if API supports, stop polling, discard partial/late result, Cancelled; confirm warns provider may still bill

**Q:** Who cancels

| Option | Selected |
|--------|----------|
| Starter or any admin | ✓ |
| Any editor |  |

**User's choice:** Starter or any admin; MCP tokens act as owner; audited

---

## Provenance, approvals, retention

**Q:** Which approvals

| Option | Selected |
|--------|----------|
| Storyboard → voiceover → master chain (Recommended) | ✓ |
| Storyboard approval + staleness flags |  |

**User's choice:** Storyboard → voiceover → master chain (Recommended)

**Q:** Voiceover invalidation grain

| Option | Selected |
|--------|----------|
| Whole voiceover (Recommended) | ✓ |
| Per scene |  |

**User's choice:** Whole voiceover (Recommended)

**Q:** Stale voiceover at render

| Option | Selected |
|--------|----------|
| Refuse with one-click fix (Recommended) | ✓ |
| Auto-regenerate inside the render |  |

**User's choice:** Refuse with one-click fix (Recommended)

**Q:** Artifact versions

| Option | Selected |
|--------|----------|
| Keep versions, prune by policy (Recommended) | ✓ |
| Overwrite, record provenance only |  |

**User's choice:** Keep versions, prune by policy (Recommended)

**Q:** Retention periods

| Option | Selected |
|--------|----------|
| Failed 7 d, superseded 30 d, jobs 90 d (Recommended) | ✓ |
| Shorter: 2 d / 7 d / 30 d |  |
| Longer: 30 d / 90 d / 1 y |  |

**User's choice:** Failed 7 d, superseded 30 d, jobs 90 d (Recommended)

**Q:** Who may approve

| Option | Selected |
|--------|----------|
| Any editor, recorded (Recommended) | ✓ |
| Admin only |  |
| Different editor than the author |  |

**User's choice:** Any editor, recorded (Recommended)

---

## Claude's Discretion

Job schema and lease details, API compatibility shape, legacy artifact adoption, load-test target, fingerprint composition, graceful shutdown, route-policy/MCP role entries (see CONTEXT.md).

## Deferred Ideas

Per-scene TTS, separate worker unit, SSE push, spend caps/cost estimates, four-eyes approvals.
