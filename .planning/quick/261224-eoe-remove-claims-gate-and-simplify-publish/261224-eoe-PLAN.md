---
id: 261224-eoe
title: Remove the claims gate and simplify publishing (step 1 of 4)
date: 2026-12-24
branch: feature/remove-claims-gate
---

# Goal

Publishing has two gates only: the storyboard is approved before rendering, and a current video that passes its
measured file checks before publishing. This reverses the Phase 5 rule that a master needs a claims sign-off
(D-06, D-16), at the product owner's request on 2026-12-24.

# Decisions

- Claims, voiceover and master approvals go away in the UI, API and publish gate. Old ledger rows stay in
  `studio.approvals`; unknown stages are ignored when read. No migration, no data change.
- Voiceover staleness and "is the master current" are computed from revisions, not approvals, so both still block.
- The YouTube copyright check is a reminder after the upload. It never blocks. Uploads stay unlisted by default.
- `claimFlags`, `claimAcknowledgements` and `youtubeUnlistedVerified` stay valid in workspace files (import compatibility).
- Turning on auto-publish, or changing where an auto-publish slot posts, needs an explicit confirmation. The server
  enforces it (`AUTO_PUBLISH_NOT_CONFIRMED`), not only the dialog.
- A receipt with status `published` marks its topic published, on the server, for manual and scheduled posts.
  Unlisted, private and draft uploads do not. "Mark published" stays for videos posted elsewhere.

# Tasks

1. Tests for the new gate, chain, approvals route, schedule confirmation and topic status.
2. Server: publish gate, chain, approvals route, claims routes removed, schedule routes, receipts.
3. Client: publish state helpers, Stage 3/4/5, Home, publish and schedule dialogs, catalogue.
4. Docs (ROADMAP, REQUIREMENTS, STATE, HANDOFF, architecture) and e2e specs.

# Verify

`npm run lint`, `npm test`, `npm run build`, `npm run test:render`, `npm run test:e2e`; screenshots of Stages 4 and 5.
