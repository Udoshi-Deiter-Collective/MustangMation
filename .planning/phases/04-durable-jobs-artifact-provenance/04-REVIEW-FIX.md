---
phase: 04-durable-jobs-artifact-provenance
fixed_at: 2026-12-18
review_path: .planning/phases/04-durable-jobs-artifact-provenance/04-REVIEW.md
fix_scope: critical_warning
iteration: 1
parts:
  - 04-REVIEW-FIX-part1.md
  - 04-REVIEW-FIX-part2.md
  - 04-REVIEW-FIX-part3.md
findings_in_scope: 34
fixed: 34
skipped: 0
status: all_fixed
---

# Phase 4 Code Review Fix Report (combined)

Fix scope was the 34 critical and warning findings: part 1 had 10, part 2 had 11 and part 3 had 13. Each part had its own fixer agent, run one after another on `feature/phase-04-durable-jobs`. The agents worked in sequence because several defects span parts, and every cross-part duplicate was fixed exactly once.

- Range: 30 atomic `fix(04)` commits, f5740e3..HEAD.
- Info findings were out of scope and remain open.

Per-finding detail, with SHAs, is in the three part files.

## Result by part

| Part | In scope | New commits | Already fixed by an earlier part |
|------|----------|-------------|----------------------------------|
| 1 jobs | 10 | 10 | none |
| 2 server | 11 | 8 | WR-04, WR-05, WR-06 (part 1) |
| 3 client | 13 | 11 | CR-01, WR-02 (part 2) |

Part 2 also took P3 CR-02 because it needed a new server-side publish gate. Part 3 then added the client gate for the Catalogue quick publish (2eeae2d).

## Critical defects

- **P1 CR-01, stuck jobs after a fast restart.** Expired-lease recovery now runs every `JOB_RECOVERY_INTERVAL_SECONDS` (default 10 s), not only at boot. The restart test now starts the next process before the old lease expires (d1f80a5).
- **P2/P3 CR-01, fabricated approvals.**
  - Migrated approval rows come only from the one-time boot adoption and admin workspace import.
  - The render gate requires an attributed ledger row for the current revision.
  - The client no longer writes `approved` optimistically (3e15461, 0ca86fd, 7e2cda7).
- **P3 CR-02, stale master can be published.** The server refuses with 409 `MASTER_NOT_CURRENT`. Client publish actions fail closed until provenance loads and the master is current (d2c0f05, 2eeae2d).

## Double-spend warnings

All six double-spend warnings are fixed:
- jobs use the inputs fingerprinted at submit (e2b363d);
- spend is persisted as soon as the call returns (a75df5a);
- any paid retry after spend needs `confirmPaid` and writes an audit row (320b6f1);
- a paid-POST timeout counts as spent and is not retried automatically (ea5671a);
- the compat TTS route keeps the Idempotency-Key on terminal outcomes (0293e1d);
- voiceover submit and New take hold an in-flight lock and are awaited (33fda6b).

## Schema and config

- Migration `0006_job_recovery_count.sql` is additive: one column, default 0.
- New env vars `JOB_RECOVERY_INTERVAL_SECONDS` and `JOB_MAX_RECOVERIES` are documented in `.env.example`.

## Behavior changes needing a human decision

1. **Approvals over MCP.** The shared legacy MCP token can no longer approve storyboards (403 `APPROVER_REQUIRED`) because no named person is behind it. It can still save drafts, but approvals need a personal MCP token.
2. **Paid renders after a crash.** A paid render in flight at a crash is marked `interrupted` and is not rerun, unless its voice provider is free.
3. **Gemini PCM byte order.** Headerless PCM is wrapped as little-endian WAV. Check the first real Gemini voiceover.
4. **WR-01 draft reset.** A scene edit does not reset the storyboard to draft, keeping D-14. Stage 4 now has an "Approve storyboard" action instead.
5. **WR-06 job takeover.** When another editor's job for the same control is first seen, it replaces the remembered job.
6. **WR-11 Download button.** Download keeps the 32 px row-action size given in the UI-SPEC.

## Gates

The orchestrator re-ran lint, unit tests and build on the final HEAD; the render and e2e results are from the part 3 fixer's last run.

| Gate | Result |
|------|--------|
| `npm run lint` | pass |
| `npm test` | 868/868 |
| `npm run build` | pass |
| `npm run test:render` | 15/15 |
| e2e | 35/35 |

No live provider calls were made, and all tests ran on host PostgreSQL 17 scratch databases.
