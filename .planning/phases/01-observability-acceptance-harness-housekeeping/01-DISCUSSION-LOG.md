# Phase 1: Observability, Acceptance Harness & Housekeeping - Discussion Log

> **Audit trail only.** Do not use as input to planning, research, or execution agents.
> Decisions are captured in CONTEXT.md — this log preserves the alternatives considered.

**Date:** 2026-12-16
**Phase:** 01-observability-acceptance-harness-housekeeping
**Mode:** `--auto`. Claude selected the recommended option for each question. No user answers were collected.
**Areas discussed:** Correlation ID contract, Log pipeline & redaction, Playwright harness & CI, Failure-path test, Request & upload limits, Lockfile & doc drift

---

## Correlation ID contract

| Option | Description | Selected |
|--------|-------------|----------|
| Server always generates; ignore inbound headers | No client-controlled log content or ID collisions | ✓ |
| Accept inbound X-Request-Id if well-formed | Lets a proxy correlate, but trusts client input | |

| Option | Description | Selected |
|--------|-------------|----------|
| Error notices/toasts show short reference + copy; MCP body carries ID | Editor can quote it; operator greps it | ✓ |
| Header only | Invisible to editors | |

## Log pipeline & redaction

| Option | Description | Selected |
|--------|-------------|----------|
| pino, JSON to stdout, built-in redact | Battle-tested, fast, redaction paths | ✓ |
| Hand-rolled JSON logger | Zero dependency, but redaction must be re-implemented | |
| winston | Heavier, slower | |

| Option | Description | Selected |
|--------|-------------|----------|
| One completion line per request/tool call, no bodies | Covers OBS-02 without leaking editorial content | ✓ |
| Log request bodies at debug | Risk of leaking content/credentials | |

## Playwright harness & CI

| Option | Description | Selected |
|--------|-------------|----------|
| @playwright/test + config, migrate visual script | Standard runner, traces, webServer | ✓ |
| Extend existing .mjs script | No test runner features | |

| Option | Description | Selected |
|--------|-------------|----------|
| Separate CI `e2e` job, prod build, FFmpeg+flite, credential-free | Mirrors render job; isolates slow test | ✓ |
| Add to `verify` job | Slower gate, mixes concerns | |

## Failure-path test

| Option | Description | Selected |
|--------|-------------|----------|
| Unapproved storyboard blocks render (fallback: unset unlisted check disables publish) | Deterministic, free, user-visible | ✓ |
| Corrupt workspace file → 503 | Harder to drive from UI | |
| Plus mocked 500 via page.route asserting "Reference" | Ties TEST-03 to OBS-01 without prod fault hooks | ✓ |

## Request & upload limits

| Option | Description | Selected |
|--------|-------------|----------|
| Keep current values, env-configurable, JSON 413 with correlation ID | No behaviour regression, documented | ✓ |
| Tighten standard JSON limit | Risk breaking large workspace saves without measurement | |

## Lockfile & doc drift

| Option | Description | Selected |
|--------|-------------|----------|
| Delete bun.lock + CI guard | npm is the documented manager | ✓ |
| Keep and document | Two sources of truth | |

| Option | Description | Selected |
|--------|-------------|----------|
| Targeted edits; mark HANDOFF historical sections | Minimal churn | ✓ |
| Rewrite docs | Out of proportion for this phase | |

## Claude's Discretion

- pino config shape and module layout, the reference-chip rendering, Playwright browser caching in CI, and per-run test credentials.

## Deferred Ideas

- Durable log storage and an Admin log viewer, OpenTelemetry tracing, and a broader per-stage Playwright regression suite.
