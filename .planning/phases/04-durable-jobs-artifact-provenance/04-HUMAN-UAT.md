---
status: partial
phase: 04-durable-jobs-artifact-provenance
source: [04-UAT.md, 04-REVIEW-FIX.md, 04-VERIFICATION.md]
started: 2026-12-18T16:50:48Z
updated: 2026-12-18T17:05:00Z
---

# Phase 4: Human Verification Checklist

These are the checks for a person to run later. Automated coverage is already green:
- `npm test`: 868/868
- `npm run test:render`: 15/15, including the real-process restart, load and dedup tests
- e2e: 35/35

The steps below cover what those tests can't show: what an operator actually sees, a real restart, a screen reader, and the production rollout. Results so far are in `04-UAT.md`. Tests 1 (cold start) and 2 (voiceover job) passed on 2026-12-18.

## Setting up a safe test instance

Never test against production, which is `:3100` on kylo-ren and is served from `~/Github/UDC/Mustangmation`. Run a separate instance from the Phase 4 branch instead:

1. Create a scratch database with seeded admin and editor accounts, from the `feature/phase-04-durable-jobs` checkout:
   ```bash
   export E2E_ADMIN_EMAIL=uat-admin@example.test E2E_ADMIN_PASSWORD=<choose>
   export E2E_EDITOR_EMAIL=uat-editor@example.test E2E_EDITOR_PASSWORD=<choose>
   DB=mustangmation_e2e_$(date +%s)_$(openssl rand -hex 4)
   npx tsx scripts/e2e-db.ts prepare "$DB"
   ```
2. Start the server with a clean environment, so no provider keys load and nothing paid can run:
   ```bash
   env -i PATH="$PATH" HOME="$HOME" NODE_ENV=production PORT=3410 STUDIO_BIND_HOST=127.0.0.1 \
     DATA_DIR=<scratch dir> DATABASE_URL=<scratch DB url> WORKSPACE_BACKUP_INTERVAL_SECONDS=0 \
     STUDIO_SECURE_COOKIES=false STUDIO_SETTINGS_KEY=$(openssl rand -hex 32) node --import tsx server.ts
   ```
   - For the scratch DB url, run `npx tsx -e "import {databaseUrlFor} from './server/db/testDb'; console.log(databaseUrlFor('$DB'))"`.
   - Run the build with `npm run build` first if `dist/` is stale.
3. From a workstation, forward the port with `ssh -L 3410:127.0.0.1:3410 kylo-ren`, then open http://localhost:3410.
4. Afterwards, stop the server and run `npx tsx scripts/e2e-db.ts drop "$DB"`. Later e2e runs also sweep stale `mustangmation_e2e_*` databases.

Every test uses **Topic 013**: select it in **The List**, and approve the storyboard in **AI Animator** if prompted.

## Checklist

- [ ] **3. A render survives a page reload.**
  - Start the master render in Video Producer, then reload the page partway through.
  - The progress panel should come back attached to the same job and keep advancing.
  - When it finishes, the master version history should list the new `VID_..._master_vN.mp4`.
- [ ] **4. A server restart during a render (CR-01).**
  - Start a render, then SIGKILL the test server (`kill -9 <pid>`) and start it again straight away.
  - The job must not stay stuck in "running". Within about 45 s (30 s lease plus 10 s sweep) it should either be requeued and finish, or show as interrupted with a Retry.
  - The Jobs tray should agree after a reload.
- [ ] **5. Cancel from the Jobs tray.**
  - Open the TopBar Jobs indicator and choose Cancel on a running render.
  - The confirm alert dialog should open. Tab should reach its confirm button, and Esc should close it.
  - Confirming should move the job to Recent as cancelled and name who cancelled it. Focus should return to the row's "Open topic".
- [ ] **6. A duplicate submit joins the running job.**
  - While a render is running, start the same render again, by clicking again or from a second tab.
  - No second job should start. The UI should say it joined the running job, and the tray should show one active render.
- [ ] **7. Another editor can't cancel your job.**
  - Sign in as the editor in a private window while the admin's render runs.
  - The editor should see the job but get no Cancel action, or a clear refusal.
- [ ] **8. The approval chain names the approver.**
  - After approving the storyboard, Stage 4 should show Storyboard → Voiceover → Master, with the storyboard step naming you and showing a time.
  - Nothing should show as approved before the server has confirmed it.
- [ ] **9. A narration edit marks things stale.**
  - Edit one scene's narration.
  - The stale-narration alert should appear, the render button should be disabled with no override, and the chain should say the voiceover and master need redoing.
  - "Regenerate voiceover, then render" should run both jobs in order and clear the alert.
  - "Approve storyboard" should be reachable from Stage 4 if re-approval is needed.
- [ ] **10. A stale master can't be published.**
  - While the master is stale, Stage 5 "Publish to all", the per-platform publish actions, the Catalogue quick publish and "Mark published" should all be disabled, each with a reason.
  - After a fresh render they should become available. No platform credentials are set, so the publish itself will fail; only the gating is under test.
- [ ] **11. Visual and screen-reader pass against `04-UI-SPEC.md`.**
  - The indicator, tray, inline panels and dialogs should use the dark theme tokens, have 40 px targets (Download stays a 32 px row action), and show readable progress text.
  - With a screen reader, a job's start and finish should each be announced once, and the cancel and cost dialogs should announce as alert dialogs.

## Decisions to confirm (from 04-REVIEW-FIX.md)

- [ ] **The legacy MCP token can no longer approve storyboards.** It gets 403 `APPROVER_REQUIRED`. Agents need a personal MCP token to approve; drafts still save. The recommendation is to keep this.
- [ ] **Paid renders after a crash are not rerun.** A paid render in flight at a crash is marked `interrupted`, unless its voice provider is free.
- [ ] **Gemini PCM byte order.** Gemini PCM is wrapped as little-endian WAV. Listen to the first real Gemini voiceover.
- [ ] **WR-06.** A job started by another editor on the same control replaces the remembered job.

## Production rollout (kylo-ren)

- [ ] Run this only after the Phase 3 PR #14 D-24 rollout runbook, and never as a plain fast-forward.
- [ ] Apply migrations `0005` (jobs, artifact versions, approvals) and `0006` (`recovery_count`) as the owner role.
- [ ] Set any non-default job and retention env vars from `.env.example`, including the new `JOB_RECOVERY_INTERVAL_SECONDS` and `JOB_MAX_RECOVERIES`.
- [ ] On the real host, check a cancel, a restart during a render, and a duplicate submit.
