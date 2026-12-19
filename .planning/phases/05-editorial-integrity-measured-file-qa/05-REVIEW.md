---
phase: 05-editorial-integrity-measured-file-qa
reviewed: 2026-12-19
depth: standard
files_reviewed: 110
parts:
  - 05-REVIEW-part1.md
  - 05-REVIEW-part2.md
  - 05-REVIEW-part3.md
findings:
  critical: 2
  warning: 20
  info: 24
  total: 46
status: issues_found
---

# Phase 5 Code Review (combined)

Phase 5 touched 111 source files (diff base `a682f7b`). Three reviewers each took one part:

1. Claims and provenance server code, the publish gate, SSRF and grounding (34 files).
2. Measured file QA, captions, rendering and fonts (24 files).
3. The client and e2e tests (52 files).

The full findings, with file:line references and the concrete fixes, are in the part files. This index groups the findings that matter most for the phase goal: *a master cannot be published on unverified claims, and QA verdicts come from measuring the actual file.*

## Critical

| ID | Area | Defect | Goal impact |
|----|------|--------|-------------|
| P2 CR-01 | `server/fileQa.ts:57-62` (onset) | The studio music bed starts at t=0 and has harmonics in the 1.2–4.5 kHz band at about −27 dBFS. That is above the −45 dB threshold, so silence detection never sees leading silence. The onset is then reported as 0 s, which passes. A reproduction with narration starting at 1.5 s measured 0.00 s and passed. The integration test hides this because its bed is a pure 300 Hz tone. | Breaks success criterion 3: speech ≤0.33 s is not actually measured. |
| P2 CR-02 | `server/fileQa.ts:101-111` (proof) | Any text box with a digit, at least 28 px, inside the safe zone counts as the proof figure. The default `metric-callout` template draws "SCENE 01" at t=0, so a storyboard with no figures passes. Captions such as "2024" also count. | Breaks success criterion 3: proof <5 s is not actually measured. |

## Warnings that touch the gates (fix first)

- **P1 WR-01:** For an external run with no master version row, the publish gate reads QA from the client-writable `run.stage4.masterRender.report`, and `isExternalRun` trusts `run.origin`. This bypasses D-13 and D-18.
- **P1 WR-02:** The YouTube `relatedVideoLink` is published but is not in the claims hash, so it can change without re-sign-off (D-07).
- **P1 WR-03:** New claim flags that appear without a text change leave the claims approval current, so the master can be published with open flags (D-08).
- **P1 WR-05:** MCP `save_storyboard` drops `stage3.claimFlags`, which silently closes the flags (D-08).
- **P1 WR-06:** Acknowledgements are never pruned. After the 100-key cap, whole-workspace validation fails, which breaks MCP saves and export.
- **P1 WR-07:** The SSRF blocklist misses NAT64, 6to4, IPv4-compatible, `fec0::/10`, Teredo and the documentation ranges.
- **P1 WR-04:** Sign-off runs up to 20 outbound link checks before the approver 403 and open-flag 409 checks, and has no cooldown.
- **P2 WR-01:** The onset parser returns a passing 0 when the end of leading silence is missing or the timestamp is in exponent notation.
- **P2 WR-02:** Cancelling during the QA step is swallowed, so the master is recorded as "QA failed" instead of cancelled.
- **P2 WR-03:** Re-run QA reports font status from the server's current registration, not from the render.
- **P2 WR-04:** Re-run QA redraws captions from a different baseline than the render used.
- **P2 WR-05:** A fresh paid take keeps the same caption basis, so old timing edits are applied to the new take.
- **P2 WR-06/07:** The forced-alignment path has no size cap, no dedupe and no concurrency cap (memory DoS of about 1.6 GB, process fan-out).
- **P3 WR-01:** `CitationEditor` tracks the source being edited by index, so a remove during an edit overwrites the wrong source.
- **P3 WR-02:** Stage 2 writes back the whole `researchStats` list, reverting concurrent sync or regeneration.
- **P3 WR-03:** There is no duplicate-URL check (required by the UI-SPEC), and duplicate URLs cause React key collisions.
- **P3 WR-04:** `handleRequalified` writes back a stale `stage4` snapshot, which can revert a render that finished in between.
- **P3 WR-05:** The sign-off sheet can open before the latest edits have synced, so the editor signs an older revision.
- **P3 WR-06:** `claims.spec` uses fixed sleeps and is not retry-safe, and `failure.spec` depends on its leftover state.

## Info

There are 24 info items across the parts (8 in P1, 6 in P2 and 10 in P3). They cover UI-SPEC copy and colour gaps, log hygiene, minor validation, position-based grounding mapping, and the loudness fallback copy. See the part files.

## Verified sound

- Approver identity is enforced: the legacy token gets 403.
- Claims are recomputed on the server under a row lock.
- The gate hashes the posted package on both publish routes.
- The link checker pins DNS and re-validates each redirect.
- Workspace scoping and migration 0008 are safe.
- The Stage 2 400-retry does not double-charge.
- FFmpeg and flite are called only with argument arrays.
- File I/O is confined.
- The loudness and layout parsers fail closed.
- Thresholds are correct.
- Caption revision hashes are unchanged when there are no timing edits.
- Citation URLs become links only for http(s), with `rel="noopener noreferrer"`.
- Client gating fails closed.
- Old workspaces still load.
