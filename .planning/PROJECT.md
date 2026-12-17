# Mustangmation Studio

## What This Is

A studio for producing short educational finance videos for Gen Z (ages 17–27) on TikTok, YouTube Shorts, Instagram Reels and Facebook Reels. It moves a topic through five stages: topic queue, researched script, storyboard with critic review, rendered 1080×1920 MP4 with measured file QA, and a publishing package with a telemetry feedback loop. Today it is a working prototype for a supervised, single-operator local pilot. This project takes it to an invited multi-editor beta, then to production publishing automation.

## Core Value

An editor can take any topic from the queue to a policy-compliant, QA-passing master and a publication record, repeatably and without losing work. If everything else fails, the topic → verified MP4 → publish path must hold.

## Requirements

### Validated

<!-- Shipped and verified. Source: DEVELOPMENT_CHECKLIST.md [x] items + commit 29c2bb0. -->

- ✓ Five-stage pipeline UI (Stages 1–5) with 144 seeded topics in 12 pillars and the Topic 013 BNPL sample run — prototype
- ✓ Headless server renderer (@napi-rs/canvas → FFmpeg) shared by Stage 4, `POST /api/media/render-headless`, and MCP `render_master_mp4`; 1080×1920, 30 fps, H.264/AAC, ≥5 Mbps; six measured file checks (30 s and 65 s fixtures pass 6/6) — prototype
- ✓ Credential-free narration (flite), 112 BPM bed, loudness normalization toward −14 LUFS; narration time-fit up to 15% with actionable 422 beyond — prototype + live-run fix
- ✓ Per-scene `graphicLabels` drive template figures (no Topic 013 text leaking into other topics); DejaVu glyph fallback — live-run fix
- ✓ Provider routing (Gemini / OpenAI text, Gemini / ElevenLabs / flite TTS, Deepgram / ElevenLabs captions, Runway Gen-4.5 / Veo clips); Gemini models configurable in Admin/env; retry policy on 5xx only; categorized provider errors `{error, category, retryable}` in Studio and MCP — prototype + PR #4
- ✓ Live end-to-end episode (Topic 001, paid-tier `gemini-4-carbon`) over stdio MCP through all stages — 2026-12-15
- ✓ Workspace safety: corrupt `workspace.json` returns 503 and is preserved, throttled rolling backups (R1); `If-Match` required (428) + Zod schema validation on writes and imports (R2) — PR #3
- ✓ Proxy-aware rate limiting: `STUDIO_TRUST_PROXY`, per-address + per-account limiter, IPv6 /64 bucketing (R3) — PR #3
- ✓ Fixed 500 message for unclassified errors with detail in the server log (partial R4) — PR #3
- ✓ Security baseline: shell-free FFmpeg, path confinement, AES-256-GCM credential storage, constant-time MCP bearer check, host allow-list, same-origin mutation checks, production CSP — prototype
- ✓ CI (lint, test, build, render, Docker build) and TypeScript strict mode (R5, R6) — PR #3
- ✓ Emberline design system redesign; removal of fixed topic-count limits — PR #5
- ✓ Video Catalogue, external video upload (`POST /api/media/upload`, FFprobe validated, optional normalize), categorized Admin connectivity probes — commit 29c2bb0
- ✓ Publishing adapters (code complete, **not live-verified**): YouTube Data API v3 (refresh-token OAuth, privacy by mode), TikTok Content Posting API v2, Meta Graph resumable Reels upload for IG and FB; `POST /api/publish/:platform` and `/api/publish/all`; receipts stored — commit 29c2bb0
- ✓ Correlation IDs on every non-2xx API/MCP response + UI "Reference" chip; pino JSON logs with recursive secret scrubbing; provider/publisher call logs — Phase 1
- ✓ Playwright acceptance + failure-path + visual suite, run in CI (`e2e` job) — Phase 1
- ✓ Centralized, env-configurable body/upload limits with JSON 413s; single npm lockfile (bun.lock removed, CI guard); docs reconciled with 29c2bb0 — Phase 1
- ✓ PostgreSQL transactional storage (postgres.js, forward-only migrations, runtime refuses a stale schema): per-item versioned writes with three-way field merge, conflict drafts, change feed + 12 s background refresh; first-start one-way migration from `workspace.json`/admin settings with refusal rules; idempotency keys on paid/irreversible routes and MCP tools (no duplicate paid calls on retry or disconnect); server-side Export/Import with pre-import snapshot; scheduled backups; least-privilege runtime role (provision.sql + rehearsal) — Phase 2 (live on kylo-ren since 2026-12-17)
- ✓ Identity, secrets & access control: invite-only named accounts (scrypt, NIST rules, one-time links), optional invite-matched Authentik SSO, PG sessions (30 d idle / 90 d absolute, revocation next-request), admin/editor default-deny route policy (case-sensitive), per-user MCP tokens, append-only audit trail, external `STUDIO_SETTINGS_KEY` with boot refusals + rotation CLI, backup/restore CLI, operator recovery CLI — Phase 3 (PR #14; kylo-ren rollout pending per HANDOFF runbook, D-24)

### Active

<!-- Remaining scope from DEVELOPMENT_CHECKLIST.md Milestones A–C and BETA_READINESS.md gates. Hypotheses until shipped. -->

**Pilot completion (Milestone A remainder)**
- [ ] Workspace import/export and one newly created topic run end-to-end with a live Gemini key, including Gemini voiceover verified via browser playback, saved WAV and rendered master
- [ ] Fresh-clone acceptance run on a second machine using only README/runbook
- [ ] Custom host bind mount verified with the target deployment UID

**Shared beta hardening (Milestone B)**
- [ ] Durable job queue for renders, clips, TTS (progress, retry, cancellation, dedup, restart recovery); no duplicate paid calls
- [ ] Versioned artifact provenance: voiceover and approvals invalidated when upstream storyboard/scene text changes
- [ ] Editorial claims review: Stage 5 prompt + critic flag absolute/over-precise claims; research returns citations; editorial sign-off before publish
- [ ] Measured QA on the actual file: loudness, safe zones, first spoken word ≤0.33 s, first proof <5 s, word-level caption alignment
- [ ] Brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans OFL) bundled for headless/preview parity
- [ ] One new rapid and one new cross-post episode from a blank topic with live providers, meeting all of the above
- [ ] Keyboard/screen-reader pass across critical paths and a 3–5 editor usability run

**Production automation (Milestone C)**
- [ ] Live-verify the existing publishing adapters on authorized accounts; YouTube unlisted-first with claim check before public flip; explicit publish approval; in-app OAuth authorization flow with minimal scopes
- [ ] Analytics collectors (YouTube, TikTok, Meta) storing reach and views independently; T+48h snapshot scheduler; `AUTO_APPLY_FEEDBACK` off by default; reviewable, idempotent feedback with history
- [ ] Outbound MCP client for grounded research and editorial sync, after trust boundaries verified
- [ ] R9: compiled, dev-dependency-free runtime image
- [ ] Housekeeping: downscaled/LFS assets (R10) (R8 lockfile, R12 doc drift and 29c2bb0 checklist done in Phase 1)

### Out of Scope

- Using Runway/Veo cloud clips in the master assembly — master stays on local templates; clips remain separately reviewable assets
- Public/self-serve sign-up — invited editors only; this is an internal collective studio
- Branch protection on `main` — blocked by GitHub free plan for private repos (403); rule is merge only after CI is green
- Auto-publishing without human approval — playbook requires explicit approval and YouTube claim check
- Licensed/claimable music — any copyright claim zeroes YouTube Shorts >60 s revenue

## Context

- **Repo:** `Udoshi-Deiter-Collective/mustangmation`, local at `~/Github/UDC/Mustangmation`. PR workflow on `main`.
- **Stack:** React 19 + TypeScript (strict) + Vite 8 + Tailwind v4; Express 4 run via `tsx`; Zod 4; `@google/genai` Interactions API; `@napi-rs/canvas`; system FFmpeg/FFprobe with libx264/AAC/flite; `node:test` unit tests; Docker Compose with `studio-data` named volume.
- **Persistence today:** `DATA_DIR/workspace.json` (atomic temp+rename, ETag/If-Match), `admin-settings.json` + `admin-settings.key`, renders under `DATA_DIR/renders/topic_<code>/`. Sessions, rate limits, render/clip locks are in process memory and lost on restart.
- **Authoritative docs:** `DEVELOPMENT_CHECKLIST.md` (runbook, milestone checklist, readiness review R1–R13), `BETA_READINESS.md` (shared beta gates), `HANDOFF.md` §4 (P2.2–P2.5 designs), §5 (domain rules), §6 (security invariants), `APPLICATION_ARCHITECTURE.md`, `DESIGN.md` (Emberline).
- **Provider state:** Gemini paid tier works with `gemini-4-carbon`; free tier unusable (503/429/404). Runway key valid but API credit balance 0. Publishing platform credentials not yet live-tested.
- **Known drift:** The checklist predates commit 29c2bb0 (publishers, catalogue, uploads), so Milestone C items it lists as "not started" are partly built.

## Constraints

- **Domain rules (HANDOFF §5):** Cross-post 62.0–68.0 s (never 60.0), rapid 27.0–32.0 s; 1080×1920, 30 fps, H.264/AAC, ≥5 Mbps; safe zones x 90–990, y 270–1250, captions y 950–1250 ≤2 lines 5–7 words; silence ≤0.5 s; speech ≤0.33 s; proof <5 s; banned phrases; Brand Visual Bible palette; YouTube unlisted-first claim check.
- **Security invariants (HANDOFF §6):** no shell interpolation; all file I/O via `resolveConfinedPath`/`assertSafeTopicCode`/`assertSafeFilename`; secrets server-side only (never `VITE_*`); OAuth tokens encrypted at rest; constant-time MCP auth.
- **Compatibility:** New persistence must migrate existing `workspace.json` (including older workspaces) without loss; unknown keys tolerated on import.
- **Tooling:** npm only (Docker + docs); TypeScript strict; `npm run lint`, `npm test`, `npm run build`, `npm run test:render` must stay green; CI is the merge gate.
- **Cost:** Live provider tests spend real credits; no duplicate paid calls on retry.

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Default text model `gemini-4-carbon` ([SU], 2026-12-15) | Only model that completed a live run; requires paid tier | ✓ Good |
| Fail loudly on corrupt workspace (503 + preserve) instead of reseeding | Silent reseed overwrote data (R1) | ✓ Good |
| Require `If-Match`; model-filled fields are bounded strings, not enums | Live critic returned values outside TS unions | ✓ Good |
| Account limiter can lock the real admin for 15 min under distributed guessing | Accepted over unlimited guessing | ✓ Revisited Phase 3: locked account answers like a wrong password, correct password still works from a clean address |
| Narration sped up ≤15% to fit, else 422 | Truncation silently dropped CTA | ✓ Good |
| Master uses local templates; cloud clips separate | Determinism + QA; Runway credits 0 | — Pending |
| Storage target: PostgreSQL ([SU], Phase 2 D-01) | Multi-editor concurrency, row locks, host PG already on kylo-ren; real PG in all tests | ✓ Good |
| Same-field concurrent edits → conflict draft, never silent LWW (bounded LWW only for queue bookkeeping) | No editorial content may be lost (D-05..D-07) | ✓ Good |
| Route policy is the single role gate; Express case-sensitive routing enforced (`createStudioApp`) after a case-variant bypass was found in review (Phase 3) | Policy and router must agree on path matching | ✓ Good |
| Web process holds only the least-privilege app role; migrations run as owner out-of-band | D-02; runtime cannot run DDL or rewind sequences | ✓ Good |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-17 after Phase 3*
