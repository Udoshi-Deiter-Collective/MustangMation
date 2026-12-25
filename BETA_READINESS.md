# MustangMation Studio beta readiness

**Last updated:** 2026-12-25 (deployed release `d2a3711`; local `main` includes fal.ai API setup `4242275`/`fed78c7`).

**Decision** — **Engineering-complete for an invited multi-editor shared beta; holding final beta exit on 6 operator-led live checkpoints (`06-12` through `06-17`).** All P0 platform gates (PostgreSQL transactional storage, named accounts & roles, external encrypted settings key & backup/restore, durable jobs & artifact provenance, 11-check measured file QA, and immutable release-directory production deploys) are built, tested in CI, and live on `kylo-ren`. Live multi-platform social publishing remains in Phase 7 (built for direct adapters and per-user Zernio, not yet live-published on authorized accounts).

## Visual overview (2026-12-25)

Captured from an isolated local build (`1440×900`, Emberline light theme) after rendering Topic 013 headlessly through all 11 measured file checks. See [README.md](README.md#studio-tour) for the full 11-screen walkthrough ([Login](docs/screenshots/01-login.png), [Stage 1](docs/screenshots/03-stage1-the-list.png), [Stage 2](docs/screenshots/04-stage2-script-writer.png), [Stage 3](docs/screenshots/05-stage3-animator.png), [Video Catalogue](docs/screenshots/08-video-catalogue.png), [Schedule & Calendar](docs/screenshots/09-schedule-calendar.png), [Analytics](docs/screenshots/10-analytics.png)).

![Studio Home command center](docs/screenshots/02-studio-home.png)

![Stage 5 Publisher and Monitor](docs/screenshots/07-stage5-publisher-monitor.png)

![Studio Administration panel](docs/screenshots/11-admin.png)

## Current capability & usability assessment

| Area | What works today (2026-12-25) | Remaining beta validation (Phase 6 checkpoints) |
| --- | --- | --- |
| **First use & navigation** | Named email/password sign-in (plus optional Authentik OIDC SSO), first-run onboarding modal, Studio Home command center with actionable to-dos, unified bottom `StageActionBar` on every stage, and role-gated Admin panel showing provider routing, credential status, and live connectivity probes. | Validate first-time editor discovery and task completion time in the 3–5 editor usability run (`06-17`). |
| **Topic queue & scripting (Stages 1–2)** | 12-pillar library with pillar coverage strip, multi-format topic import (`.doc`, `.docx`, `.xls`, `.xlsx`, `.md`, `.pdf`, `.csv`), Stage 2 grounded research with optional **Find sources** web search, per-stat citation editor with SSRF-safe link checks, 3 hook variants (A/B/C), and Stage 2 Export Manifest modal. | Confirm live Gemini `url_citation` grounding and exercise a blank-topic rapid + cross-post episode end to end (`06-16`). |
| **Storyboard, critic & video generation (Stage 3)** | 2.5D Brand Visual Bible storyboard editor, automated Critic Gate with per-scene diff review (`CriticDiffReview`), optional non-blocking Claims check (`Review` / `Skip claims`), Visual Style Registry, and whole-video one-pass or per-scene video generation across Runway, Higgsfield, fal.ai, Google Omni, and OpenArt. | Judge visual consistency and pacing on first paid whole-video passes; pixel-art reference stills ([BNPL still](background/BNPL%20explainer%2C%2030s%20loop%401x.png), [VPN still](background/VPN%20myths%2C%2030s%20loop.png)) remain style benchmarks. |
| **Master assembly, captions & measured QA (Stage 4)** | Durable render/TTS/video jobs with progress and cancellation, skippable voiceover, word-level caption alignment (`flite -psdur` or cloud transcript) with in-app timing editor, bundled OFL brand fonts, 9:16 playback preview, external upload + version restore/delete, no-cost Re-run QA, and **11 measured file checks** (6 format + loudness, first speech ≤0.33 s, first proof <5 s, safe zones/captions, fonts). | Verify synthesized cloud speech pronunciation, caption timing edits, and visual parity on two live production episodes (`06-16`). |
| **Distribution, calendar & telemetry (Stage 5, Catalogue, Analytics)** | Publish-first 4-platform cards with explicit confirmation (`PublishCheckpointDialog`), publish-outcome clarity, direct adapters + per-user Zernio transport (`Account → Zernio`), Schedule & Calendar with auto-publish confirmation, automatic 48 h Zernio telemetry sweep, dedicated Video Catalogue and Analytics views, and reviewable feedback diff (`Stage5FeedbackDiff`) with undoable Playbook memory. | Live-verify social uploads and receipts on authorized test accounts (Phase 7) and real 48 h Zernio telemetry ingestion on a live post. |
| **Accessibility & responsive layout** | Single live announcer, stage/modal focus management, forced-colors support, Playwright keyboard-only critical-path spec (`e2e/keyboard.spec.ts`), and automated `axe-core` CI gate (`e2e/a11y-axe.spec.ts`). | Complete the manual Orca screen-reader pass (`06-14`) and 3–5 editor usability run (`06-17`). |

## Provider coverage and verification

| Task | Selectable choices | Verification boundary (2026-12-25) |
| --- | --- | --- |
| **Research/scripts, animation direction/critic, metadata/feedback** | Google Gemini (`gemini-4-carbon` default) or OpenAI | Paid-tier Gemini passed a full live episode (Topic 001, 2026-12-15). OpenAI schema/routing verified with mocked responses; live retry drill pending (`06-13`). |
| **Video generation (whole video & scene clips)** | Local 2.5D templates, **Runway** (Muse Video 2, PixVerse V7, HappyWan; Gen-4.5/Veo clips), **Higgsfield** (Muse Video 2, Kling 4.5 Preview, HappyWan), **fal.ai** (Muse Video 2, PixVerse V7, Kling 4.5 Preview, HappyWan, Seedance 2.6), **Google Omni** (Omni 1.2), **OpenArt** (CLI) | **Google Omni** verified live on Topic #015 scene 1 (2026-12-23, 1080×1920, 33 s). **fal.ai** `FAL_KEY` local connectivity verified HTTP 200 (2026-12-25); paid generation not yet run. **Runway** key valid at 0 API credits (402 handling live-verified). **Higgsfield** & **OpenArt** verified against contract/mock tests only. |
| **Narration** | Local `flite`, Gemini TTS, or ElevenLabs (or skippable in Stage 4A) | Local `flite` and paid Gemini TTS (`gemini-3.8-flash-lite-tts`) verified live. ElevenLabs tested against mocks; live verification pending (`06-13`). |
| **Captions** | `flite` forced alignment (`-psdur`), storyboard timing fallback, Deepgram Nova-3, or ElevenLabs Scribe | Local forced alignment and editor word-timing overrides verified end to end. Deepgram/ElevenLabs tested against mocks; live caption check pending (`06-13`). |
| **Final assembly & QA** | Local `@napi-rs/canvas` + FFmpeg + FFprobe | 30-second (Topic 013) and 65-second fixtures pass all **11 measured file checks** in CI (`test:render`, `test:e2e`). |
| **Publishing & telemetry** | Direct adapters (YouTube Data API v3, TikTok Content Posting API v2, Meta Graph Reels) or per-user **Zernio** transport + automatic 48 h Zernio telemetry sweep | Full unit and E2E coverage with mocked providers; **no live publish has been executed on authorized social accounts yet** (Phase 7). |

Provider interfaces were checked against [Google Interactions](https://aistudio.google.com/docs/interactions-overview), [Google speech generation](https://aistudio.google.com/docs/speech-generation), [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [ElevenLabs speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert/), [ElevenLabs transcription](https://elevenlabs.io/docs/api-reference/speech-to-text/convert), [Deepgram prerecorded audio](https://developers.deepgram.com/docs/pre-recorded-audio), and [Runway API and delivery](https://docs.dev.runwayml.com/api/).

## Shared beta gates

| Priority | Gate | Exit criterion | Status (2026-12-25) |
| --- | --- | --- | --- |
| P0 | **Named accounts and roles** | Remove shared default login in production; enforce named `admin`/`editor` accounts, persisted revocable sessions, optional OIDC, and an append-only audit trail for secret changes and reveals. | **Complete & deployed** (Phase 3, live on `kylo-ren`). |
| P0 | **Credential and data boundary** | Hold `STUDIO_SETTINGS_KEY` outside the app data volume, support key rotation and backup/restore, isolate per-account workspaces, and verify no path leaks credentials or another user's private data. | **Complete & deployed** (Phase 3 + release-dir cutover 2026-12-20; SEC-04 canary E2E passing). |
| P0 | **Concurrency and backups** | Replace whole-document JSON writes with PostgreSQL transactional updates, per-item merge, conflict drafts, idempotency keys, and scheduled exports/backups. | **Complete & deployed** (Phase 2, 12 migrations live on `kylo-ren`). Live import/export drill on scratch prod pending (`06-12`). |
| P0 | **Recoverable production jobs** | Run renders, TTS, scene clips and whole videos as durable jobs with progress, cancellation, restart recovery, spend-once retries, and versioned artifact provenance. | **Complete & deployed** (Phase 4, live on `kylo-ren`; load & restart tests in `test:render`). |
| P0 | **Measured file QA & editorial provenance** | Measure loudness, first speech, first proof, safe zones/captions and bundled brand fonts on the actual rendered file; provide word-level caption corrections and grounded citations. | **Complete & deployed** (Phase 5 + PR #39/#40; two publish gates + optional Claims check). |
| P0 | **Repeatable end-to-end live episodes** | Produce 1 new rapid episode and 1 new cross-post episode from blank topics with live providers, plus verify fresh-clone deploy and provider failure/retry drills. | **In progress** — DinD fresh-clone & UID bind-mount proof complete (`06-10`); live checkpoints `06-12`, `06-13`, `06-15`, `06-16` pending operator execution. |
| P1 | **UX and accessibility** | Pass automated accessibility checks, keyboard-only critical path, manual Orca screen-reader pass, and a 3–5 editor usability run with recorded completion rate and time per task. | **In progress** — `axe-core` CI gate (`06-09`) and keyboard E2E spec (`06-11`) complete; Orca pass (`06-14`) and usability run (`06-17`) pending. |
| P1 | **Operator visibility** | Structured pino JSON logs with correlation IDs, redacted diagnostics, provider task/category logging, retention purges, and immutable release-directory deploys with rollback. | **Complete & deployed** (Phases 1 & 4 + PR #18/#40). |
| P2 | **Live platform automation** | In-app OAuth flows, live-verified publishing adapters (direct and/or Zernio), YouTube unlisted claim checks, and direct-adapter 48 h analytics collectors. | **Deferred to Phases 7–8** (adapters, per-user Zernio, calendar scheduling, and Zernio 48 h telemetry collector are built; live verification pending). |

See [Application data model and backend](APPLICATION_ARCHITECTURE.md) for implementation boundaries, [Development checklist](DEVELOPMENT_CHECKLIST.md) for the milestone checklist, and [.planning/STATE.md](.planning/STATE.md) for the latest deployment and checkpoint tracker.
