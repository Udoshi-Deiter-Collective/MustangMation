---
quick_id: 261220-emb
slug: emberline-ux-waves-0-4
date: 2026-12-20
status: complete
executed_by: Antigravity (Gemini) agent, outside GSD; recorded retroactively by Claude Code
branch: feature/zernio-publishing (PR #17)
commits: [c81d41d, d889545, b9e959b, eb6c92e, 438976f, 17412f2]
---

# Quick Task 261220-emb: Emberline UX upgrades, Waves 0–4

## Why this record exists

An Antigravity agent worked in this checkout on 2026-12-20, from about 14:00 to 16:30. It shipped a UI upgrade plan it had written itself (`261220-emb-SOURCE-PLAN.md`, copied verbatim). It committed straight onto `feature/zernio-publishing` and skipped the GSD workflow. The operator confirmed that all of this work is meant for production. This record brings the planning trail up to date.

## What shipped

| Wave | Commit | Contents |
|------|--------|----------|
| 0 + 1 + 2 (part) | c81d41d | **Foundation:**<br>• `components.json` for the shadcn CLI, with the `@aicanvas` registry and the `AICANVAS_TOKEN` placeholder.<br>• New deps: `framer-motion`, `recharts`, `clsx`, `tailwind-merge`, `class-variance-authority`. Vite `optimizeDeps` now includes framer-motion and recharts.<br>• `@custom-variant dark` plus a `.dark` class kept in sync by `src/utils/theme.ts`.<br>• The `--andromeda-*` → Emberline CSS variable bridge in `src/index.css`.<br>• `<MotionConfig reducedMotion="user">` at the root in `src/main.tsx`.<br><br>**Vendored MIT AI Canvas components** under `src/components/aicanvas/`:<br>• Andromeda: TrendChart, Gauge, Waveform, DataTable, DateRangePicker, SegmentedControl, Tooltip, IconButton, CornerMarkers.<br>• Standalone: upload-progress, delete-button, expanding-tabs.<br>• Line icons in `src/components/icons/`.<br><br>**Wired in:**<br>• CatalogueCharts and VideoCatalogue (Recharts), FileQaReport (gauges), WordTimingEditor and Stage 4 (waveform).<br>• UploadVideoModal (upload progress), AdminAuditSection (date range), AdminCredentialRow (undo-delete).<br>• Native Emberline ports of the Premium "AI Agent UI" patterns, built rather than bought:<br>&nbsp;&nbsp;– `CriticDiffReview`: per-scene critic diffs in Stage 3.<br>&nbsp;&nbsp;– `AutopilotPlanPanel`.<br>&nbsp;&nbsp;– `Stage2HookComparison` and `Stage2CompileProgress`.<br>&nbsp;&nbsp;– Upgrades to ConflictDraftsPanel and JobsTray. |
| 2B | d889545 | **Stage 1** topic table (DataTable, keyboard selection).<br>**CitationEditor and ClaimsSignOffSheet:** confidence and citations UI.<br>**JobStatusPanel:** failure and retry recovery.<br>**Admin:** `AdminRouteMetaStrip`, a strip showing model and provider routing. |
| 3 | b9e959b | `PublishCheckpointDialog`: an explicit per-operation publish approval, shown before any publish.<br>`PlatformScopeCards`: shows OAuth scope and connection status for each platform.<br>A visual audit rail in AdminAuditSection. |
| 4 | eb6c92e | `Stage5TelemetryChart`: 48 h telemetry trend.<br>`Stage5FeedbackDiff`: feedback changes you review before applying.<br>`PlaybookMemoryPanel`: manager for learned hooks and templates, with undo. |
| Cleanup | 438976f | Removed 12 vendored files nothing imported (Drawer, 11 icons).<br>Moved pure logic out to `src/utils/criticDiff.ts` and `src/utils/hookRubric.ts`, each with unit tests that `npm test` runs. |
| Tests | 17412f2 | `e2e/waves-ux.spec.ts` has two Playwright journeys:<br>• Stage 1 → 3: keyboard selection, swapping a hook and undoing it, critic diff.<br>• Stage 5 → Admin: telemetry, scope cards, feedback diff, Playbook memory undo, audit rail. |

In total: 68 files, +8,548 / −712 (`git diff --stat 6a51e53..17412f2`).

## Scope boundary: UI only

These waves add or upgrade **UI surfaces**. They do **not** complete any Phase 6–8 requirement on their own:

- `PublishCheckpointDialog` and `PlatformScopeCards` are the approval and consent UI for PUB-01 and PUB-03. The OAuth flows and live-verified adapters are still Phase 7 work.
- `Stage5TelemetryChart`, `Stage5FeedbackDiff` and `PlaybookMemoryPanel` are the review UI for ANLY-01..04. The per-post collectors, the T+48h scheduler and `AUTO_APPLY_FEEDBACK` are still Phase 8 work.
- The keyboard work and DataTable help with A11Y-01..03. The keyboard and screen-reader pass and the usability run are still Phase 6 exit criteria.

## Design-system rules adopted

These are recorded in DESIGN.md under "Vendored widgets (AI Canvas Andromeda bridge)":

- Emberline remains the only design system. Andromeda widgets read Emberline tokens through the bridge and never bring a palette of their own.
- No Glass, 3D/WebGL or novelty components, and no Andromeda theme swap. The source plan's §5 explains why.
- `lucide-react` remains the icon set for app chrome. The local `src/components/icons/` set is used only inside the vendored widgets.

## Verification

- PR #17 CI on `17412f2`:
  - "Type check, unit tests, build": success
  - "E2E acceptance (Playwright)": success, including `waves-ux.spec.ts`
  - "Docker image build": success
  - "Headless render": was still running when this record was written
- No secrets in the six commits. A scan for `aic_…` and `sk_…` patterns found nothing. `components.json` refers to `${AICANVAS_TOKEN}` and holds no value.

## Process deviations and risks

1. **Outside GSD.** No CONTEXT/PLAN/SUMMARY was written at the time, and STATE.md was not updated. This record fixes that after the fact.
2. **The work was live before review.** The agent ran `npm install` and `npm run build` in the production checkout at 14:09 and 14:27. `mustangmation.service` serves `dist/` from that checkout, so production served this UI before merge. Its server process still ran `main` code. Quick task 261220-jdm (separating the production deploy from the dev checkout) removes this hazard.
3. **Two agents shared one working tree.** Claude Code and Antigravity committed to the same branch in the same checkout, so branch switches and builds by either one affected the other. Until 261220-jdm lands, give each agent its own clone or worktree.

## Follow-up: Studio Home (5f74276)

At 16:48 the following were still uncommitted. The agent committed them at 16:56 as 5f74276, they passed all four CI checks, and they merged with PR #17 at fb4c832:
- **A new `'home'` pipeline stage, `StudioHomeView`.** `'home'` is added to `PipelineStage`, to the workspace and preferences Zod schemas, to `parseStage` and `VALID_STAGES` in export, and to the view-state whitelist. The change is additive, so older exports with stages 1–5, catalogue or playbook still pass the schemas.
- **A redesigned `ApprovalChain`.**
- **Small fixes** to `AdminAuditSection`, `AdminCredentialRow` (a guard on the badge lookup), `Sidebar` and `TopBar`.
