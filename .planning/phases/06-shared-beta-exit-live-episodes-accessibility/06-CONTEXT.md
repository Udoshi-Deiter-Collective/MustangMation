# Phase 6: Shared Beta Exit - Live Episodes & Accessibility - Context

**Gathered:** 2026-12-18
**Status:** Ready for planning

<domain>
## Phase Boundary

Phase 6 proves the shared beta. It has three parts.

**Live proof (EPIS-01, EPIS-02, EPIS-05).**
- Workspace import/export runs end to end with a live Gemini key.
- A newly created topic does the same, including a Gemini voiceover verified by browser playback, the saved WAV and the rendered master.
- One new rapid episode and one new cross-post episode are produced from blank topics with live providers. Each passes cited research, claims sign-off, caption review and measured QA.
- Every enabled provider adapter goes through one failure followed by a successful retry.

**Portability (EPIS-03, EPIS-04).**
- The acceptance run passes from a fresh clone, using only the README and runbook.
- A custom host bind mount works with the target deployment UID.

**Accessibility (A11Y-01, A11Y-02, A11Y-03).**
- The critical paths (sign-in, topic selection, script, storyboard, render, publish) can be completed by keyboard alone, with visible focus and focus restoration.
- They pass a screen-reader review covering labels and live regions for job progress and errors.
- A usability run with 3–5 editors is recorded with completion rate and time per task.

Most of this phase is verification, plus the code, docs and tests needed to make the verification pass and repeatable. Live publishing to platforms is Phase 7. Analytics is Phase 8.
</domain>

<decisions>
## Implementation Decisions

### Live episodes (EPIS-01, EPIS-02)
- **D-01: The live episodes run on production** (www.mustangmation.com, the real workspace) so the deployed build is what gets proven. The two episodes become real content.
  - **Workspace import/export is the exception.** It runs on a **scratch instance** (separate port, scratch `mustangmation_e2e_*`/`_test_*` DB, real Gemini key loaded only for that run). An import replaces the whole workspace (Phase 2 D-17), so it must never be pointed at prod data.
  - A plain **export** of prod is allowed, because it is read-only, and is useful as the scratch import's input.
- **D-02: Voiceover uses Gemini TTS** for both episodes (EPIS-01 names Gemini explicitly).
- **D-03: Captions use studio alignment, which is free.** For a paid Gemini voice this means the labelled `estimated` timings (Phase 5 D-21), which the editor checks and corrects in the word-timing editor. That correction is the "caption review" in EPIS-02. No Deepgram or ElevenLabs calls.
- **D-04: The total live-provider spend cap for Phase 6 is $10.** It covers the episodes, the import/export run, retries and the failure drill's successful retries.
  - Spend is tracked per call from provider logs and usage pages.
  - Before any step that would cross the cap, stop and ask.
  - No duplicate paid calls on retry (project constraint).
- **D-05: Claude drives the real UI in the user's Chrome (Claude in Chrome); the user makes the editorial decisions.**
  - The user approves the claims sign-off, storyboard, voiceover and master approvals, and confirms voiceover playback by ear.
  - Claude verifies server-side state: DB rows, the WAV on disk, the measured QA report and the audit trail.
  - Every paid action is announced before it is clicked.
- **D-06: Topics.** Claude picks two untouched seeded topics from different pillars: one suited to rapid (27–32 s) and one to cross-post (62–68 s). The user can veto before any spending.
  - "Newly created topic" in EPIS-01 is satisfied by creating one new topic in the scratch instance's import/export run (create → research → render on the scratch instance).

### Provider failure drill (EPIS-05)
- **D-07: "Enabled" means what production's Admin routing actually uses.** Today that is Gemini text and Gemini TTS; captions are studio, not a provider adapter.
  - All other adapters (OpenAI, ElevenLabs, Deepgram, Runway/Veo) are recorded as disabled in the drill report and are out of scope until switched on.
  - **The drill report lists the routing snapshot it was run against.**
- **D-08: Failures are injected as free network faults in a scratch instance.** The adapter's base URL or transport is pointed at a local fault endpoint that returns 5xx, timeout or 429. The successful retry then runs against the live API with the real key.
  - The drill asserts: the failure is categorized (`{error, category, retryable}`); the retry policy behaves per Phase 4 D-07/D-08 (auto-retry only before money is spent); and there is exactly one paid call per successful operation (idempotency).
  - The fault hook must not exist in production builds (Phase 1 D-20 rule). Use test-only wiring, an env-gated base-URL override that is refused when `NODE_ENV=production`, or a Playwright network route.

### Fresh clone and bind mount (EPIS-03, EPIS-04)
- **D-09: The "second machine" is a clean throwaway Ubuntu 24.04 container on kylo-ren with nothing preinstalled.**
  - It clones from GitHub and follows only README/runbook steps. A step the docs omit fails the run, and the doc gets fixed.
  - It is scripted, so it can be repeated and added to CI where feasible.
  - **It must never touch kylo-ren's production checkout, its `node_modules`, the `mustangmation` DB, `/etc/mustangmation` or port 3100.** Use its own compose project name and ports.
  - Remember: `docker compose down` with overlays can remove more than intended. Use targeted stop/down with an explicit `-p` project.
- **D-10: The install path is Docker Compose** (the documented self-host path, with the bundled `postgres` service enabled). The acceptance suite runs against that stack.
- **D-11: The bind-mount UID is configurable.**
  - Document a compose `user:` setting and a host data directory owned by that UID.
  - Test with **UID 1000** (the image's `node` user) **and one non-1000 UID** (e.g. 1001), proving that data writes, renders and backups land with the right ownership.
  - A wrongly owned or unwritable mount must fail at startup with a clear, actionable message, not a stack trace or a silent 500 later.

### Accessibility and usability (A11Y-01, A11Y-02, A11Y-03)
- **D-12: Accessibility is checked automatically and manually.**
  - Automated: add `@axe-core/playwright` (devDependency) checks to the Playwright suite on every critical-path screen and dialog. This gates CI; serious and critical violations fail the build.
  - Manual: a scripted, recorded **Orca screen-reader pass on Linux (Firefox and/or Chrome)** run by the user or a tester, following a script Claude writes. Findings go into a report in the phase dir.
- **D-13: Keyboard-only completion is asserted in Playwright.** Sign-in → topic selection → script → storyboard → render → publish using only keyboard input. The test asserts visible focus and focus restoration after dialogs and sheets close: claims sheet, word-timing editor, citation form, job cancel, import confirm and similar.
- **D-14: Usability participants are 3–5 UDC collective members** with named production accounts (Phase 3 invites), working on scratch/practice topics. The user recruits them; Claude writes the protocol.
- **D-15: Sessions are recorded on a facilitator sheet plus app timestamps.**
  - A script gives the tasks, a think-aloud prompt and a severity scale.
  - Task times come from audit-log and job timestamps.
  - Results go into `USABILITY-RUN.md` in the phase dir: completion rate and time per task, findings with severity.
  - No screen or audio recording.
- **D-16: Fix scope.** Anything that blocks keyboard-only completion, and any critical screen-reader failure on the sign-in → publish path, is fixed inside Phase 6. Lower-severity usability findings go to the backlog with their severity.

### Folded housekeeping
- **D-17: Correct HANDOFF.md.** The "Phase 5 rollout" section still says none of it has been run. Phase 5 was deployed 2026-12-18 at c645f06: flite installed, migration 0008 applied, and no legacy masters existed so no Re-run QA was needed. Mark it deployed and keep the steps for other hosts.
- **D-18: Systemd ordering.** Add a reviewed drop-in for `mustangmation.service` with `After=postgresql.service` and `Wants=postgresql.service` to the HANDOFF runbook.
  - On the 2026-12-18 21:44 reboot the app crash-looped 4× with `CONNECT_TIMEOUT` / "database system is starting up" before PostgreSQL was ready. A slower start would hit systemd's start limit.
  - **It is applied to production only at the deploy gate, after explicit user approval.**

### Claude's Discretion
- Which two seeded topics, subject to the user's veto (D-06).
- Where the fault-injection hook lives (D-08), within the "not in production builds" rule.
- How the fresh-clone container is scripted (Dockerfile versus a shell script, docker-in-docker versus host socket with an isolated project) and whether it runs in CI or as an operator script.
- Which axe rules are gated versus reported, starting from WCAG 2.1 AA serious and critical as blocking.
- The exact usability tasks and timing instrumentation, as long as completion and time per task are derivable.
</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project rules
- `.planning/PROJECT.md`: core value, constraints (domain rules, security invariants, cost: no duplicate paid calls).
- `.planning/REQUIREMENTS.md`: EPIS-01..05, A11Y-01..03.
- `.planning/ROADMAP.md`: Phase 6 goal and success criteria.
- `HANDOFF.md`: §5 domain rules, §6 security invariants, operator runbooks (Phase 2–5 rollouts), "Phase 5 rollout" (to correct, D-17).
- `README.md`, `DEVELOPMENT_CHECKLIST.md`: the runbook the fresh-clone run must follow verbatim (EPIS-03).
- `BETA_READINESS.md`: shared beta gates that this phase closes.
- `DESIGN.md`: Emberline design system (focus styles and contrast for A11Y).
- `APPLICATION_ARCHITECTURE.md`: limits table, job runtime, provider routing.

### Prior phase decisions that constrain this phase
- `.planning/phases/02-transactional-storage/02-CONTEXT.md`: D-17 (import is replace-all with a pre-import snapshot), D-03 (Docker postgres service).
- `.planning/phases/03-identity-secrets-access-control/03-CONTEXT.md`: invites, roles, per-user MCP tokens, audit trail (usability timing source).
- `.planning/phases/04-durable-jobs-artifact-provenance/04-CONTEXT.md`: D-07/D-08 retry policy, D-05/D-06 dedup and "New take", approval chain.
- `.planning/phases/05-editorial-integrity-measured-file-qa/05-CONTEXT.md`: claims sign-off, measured QA, D-21 estimated timings for paid voice.
- `.planning/phases/01-observability-acceptance-harness-housekeeping/01-CONTEXT.md`: D-14..D-20 Playwright harness and the "no fault toggle in production builds" rule.

### Existing code
- `playwright.config.ts`, `scripts/e2e-db.ts`, `e2e/*.spec.ts`: harness to extend with axe and keyboard specs.
- `server/providerClient.ts`, `server/providerLog.ts`, `server/connectivityChecker.ts`: adapters, categorized errors, provider call logs (spend tracking).
- `Dockerfile`, `docker-compose.yml`: image runs as `node` (UID 1000); compose has the postgres service and named volumes.
- `src/components/*`: critical-path UI (StudioLogin, Stage1–5, ClaimsSignOffSheet, WordTimingEditor, CitationEditor, JobsTray/JobProgressBar, ToastRegion, ImportConfirmDialog, JobCancelDialog).
</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable assets
- **Playwright harness** (Phase 1) starts a production build against a scratch DB on a random port with provider env blanked. Extend it for the axe and keyboard specs, and for the fault-drill instance with keys loaded deliberately.
- **Accessibility work already in place:** `ToastRegion`, `JobProgressBar` and several dialogs already use `aria-live`/`role` (9 `aria-live` occurrences in components). `import-dialog.spec.ts` already asserts a focus trap. These are the patterns to extend.
- **Spend and timing logs:** provider call logs (`providerLog.ts`) record provider, model, operation, latency and outcome per call. These drive spend accounting. The audit trail and job timestamps give usability task times.
- **Admin connectivity probes** (`connectivityChecker.ts`) are a cheap, free check that a live key works before spending.

### Established patterns
- **Provider errors are categorized** `{error, category, retryable}`. Retries happen only before money is spent, and paid routes use idempotency keys.
- **Fault testing:** there are no test-only routes in production builds; Playwright network mocking is preferred (Phase 1 D-20).
- **Docker:** CI already builds the image (a "Docker image build" job). Compose uses named volumes today, so the bind mount is a documented override.

### Integration points
- `.github/workflows/ci.yml`: the axe/keyboard specs join the e2e job, and possibly a fresh-clone job. Watch e2e time: it is about 11 min of a 20 min budget after Phase 5.
- `HANDOFF.md` runbooks: the D-17/D-18 edits, plus the bind-mount and UID documentation.
</code_context>

<specifics>
## Specific Ideas

- **Workspace import/export proof.** Export prod (read-only), import it into a scratch instance, create a new topic there, run it live end to end, export again and confirm the round trip.
- **EPIS-01 playback is verified three ways:**
  1. The user hears the voiceover in the browser.
  2. The saved WAV exists, with duration and fingerprint.
  3. The rendered master's measured QA passes.
- **The drill report** is a table per enabled adapter: fault type, observed category and retryable flag, retry outcome, paid-call count. It also records the routing snapshot.
- **The fresh-clone run records every doc gap it hits.** Each gap becomes a README/runbook fix in this phase.
- **Production lessons from 2026-12-18 to respect:**
  - flite-gated tests skip where flite is missing, so run test:render with flite installed.
  - Never symlink `node_modules` into the prod checkout.
  - A timeout-killed Playwright run leaves an orphaned e2e server and scratch DB; clean them up and never touch the :3100 PID.
</specifics>

<deferred>
## Deferred Ideas

- **Proving the disabled adapters live** (OpenAI, ElevenLabs, Deepgram, Runway/Veo). Each needs its own drill when it is switched on. Runway also needs credit.
- **NVDA/Windows screen-reader pass.** Orca on Linux was chosen for this phase.
- **Screen and audio recording of usability sessions.** Facilitator sheet only.
- **Lower-severity usability findings** go to the backlog with severity (D-16).
- **Live platform publishing** is Phase 7. Analytics is Phase 8.
</deferred>

---

*Phase: 06-shared-beta-exit-live-episodes-accessibility*
*Context gathered: 2026-12-18*
