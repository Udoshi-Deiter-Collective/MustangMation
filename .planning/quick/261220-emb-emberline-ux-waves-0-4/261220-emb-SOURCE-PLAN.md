<!-- Source plan written by the Antigravity (Gemini) agent on 2026-12-20 14:03 and executed outside GSD in commits c81d41d..17412f2. Copied verbatim from ~/.gemini/antigravity/brain/082dd27d-cebc-487e-9679-716b26bd2259/aicanvas_ux_ui_upgrade_plan.md for provenance. See 261220-emb-SUMMARY.md for what actually shipped. -->

# MustangMation Studio — AI Canvas UX/UI Upgrade Opportunity Plan

> **Prepared from:** Full audit of AI Canvas catalog (113 standalone components, 2 design systems, 13 templates) via `aicanvas` MCP + full audit of MustangMation Studio (`DESIGN.md`, `ROADMAP.md`, `package.json`, `vite.config.ts`, `tsconfig.json`, `src/index.css`, `src/utils/theme.ts`, and all 50 components in `src/components/`).

---

## 1. Executive Summary & Strategic Verdict

### AI Canvas Catalog & Account Status (Verified Live)
Your connected AI Canvas account (`aic_...`) is currently on the **Free (MIT) tier**:

| AI Canvas Asset Group | Total | License / Current Access | Strategic Fit for MustangMation |
|:--|:--:|:--|:--|
| **Standalone Components (Free)** | 78 (54 dual-theme, 24 dark-only) | **MIT — Unlocked now** | Selective fit (`upload-progress`, `delete-button`, `expanding-tabs`, `mark-toggle`, `new-project-modal`, `slide-deck`) |
| **Andromeda Legacy Design System** | 39 components + 4 templates | **MIT — Unlocked now** | **High immediate fit** for data viz, audio waveform, date range picker, mobile-folding tables & drawers — bridged onto Emberline tokens |
| **Standalone Components (Premium)** | 35 (26 `AI Agent UI` + 9 widgets/blocks) | **Premium — Locked** | **Exceptional 1:1 product fit** for MustangMation's AI agent workflows (citations, claim confidence, critic diffs, task queue, checkpoints, OAuth permissions, model routing, learned memory) |
| **Andromeda Pro Design System** | 70 components + 9 templates | **Premium — Locked** | Low priority — MustangMation already has Emberline (`DESIGN.md`) |
| **AI Canvas Line Icons** | Full icon set | Free w/ credit (Premium License) | **Skip** — keep `lucide-react` (`^0.546.0`) to preserve icon consistency and avoid mixed licenses |

### Core Design Strategy: Preserve Emberline, Upgrade Capabilities
MustangMation's **Emberline** design system ([DESIGN.md](file:///home/smudoshi/Github/UDC/Mustangmation/DESIGN.md)) is already unusually mature: WCAG 2.2 AA contrast audited, warm neutral light/dark parity, strict single Ember Orange (`#FF5C16`) CTA per view, and a strict **Media Surface Boundary** isolating the 9:16 video canvas (`#0E1117`, `#00F5A0`, `#FF4D6D`, `#FFFFFF`).

> [!IMPORTANT]
> **Do not replace Emberline with Andromeda or add Glassmorphism.** AI Canvas's own `get_audit_checklist` enforces *"One design system per screen"*, and all 15 AI Canvas `Glass` components are dark-only (`dualTheme: false`), which directly breaks Emberline's light-theme parity. Instead, adopt a **Two-Track Plan**:
> - **Track A (Immediate — MIT / Free today):** Bridge select **Andromeda Legacy** functional widgets (charts, waveform, gauges, date range picker, drawer, mobile-folding table) onto Emberline CSS variables (`--andromeda-theme-*` → `--color-*`), plus select MIT standalone interaction controls.
> - **Track B (High-Leverage — AI Canvas Premium or Native Pattern Port):** Target the 14 highest-ROI **AI Agent UI** & workflow components that eliminate MustangMation's biggest remaining UX bottlenecks across Stages 2–5, Durable Jobs, Claims Review, and Phases 6–8.

---

## 2. Wave 0 — Technical Prerequisites (Required Before First Install)

Auditing [package.json](file:///home/smudoshi/Github/UDC/Mustangmation/package.json), [vite.config.ts](file:///home/smudoshi/Github/UDC/Mustangmation/vite.config.ts), [tsconfig.json](file:///home/smudoshi/Github/UDC/Mustangmation/tsconfig.json), [src/index.css](file:///home/smudoshi/Github/UDC/Mustangmation/src/index.css), and [src/utils/theme.ts](file:///home/smudoshi/Github/UDC/Mustangmation/src/utils/theme.ts) surfaced **five concrete integration traps** that must be solved once before installing any AI Canvas component:

### 2.1 `components.json` & Path Alias Mismatch
- MustangMation currently has **no `components.json`**, and [tsconfig.json](file:///home/smudoshi/Github/UDC/Mustangmation/tsconfig.json#L20-L22) maps `@/*` to `./*` (repo root), **not** `./src/*`.
- Running `npx shadcn@latest add @aicanvas/<slug>` without `components.json` will either fail or write files outside `src/`.
- **Action:** Create `components.json` targeting Tailwind v4 (`css: "src/index.css"`), with aliases pointing to `@/src/components/aicanvas` and `@/src/lib/utils`, plus the `@aicanvas` registry entry:
  ```json
  {
    "registries": {
      "@aicanvas": {
        "url": "https://aicanvas.me/r/{name}.json",
        "params": { "token": "${AICANVAS_TOKEN}" }
      }
    }
  }
  ```
  Keep `AICANVAS_TOKEN` in `.env` (already gitignored) or MCP config — never in `components.json` or any `VITE_*` variable (`CLAUDE.md` security invariant).

### 2.2 Tailwind v4 Dark-Mode Bridge (`[data-theme="dark"]` ↔ `dark:`)
- MustangMation toggles dark mode by setting `document.documentElement.dataset.theme = 'dark' | 'light'` in [theme.ts](file:///home/smudoshi/Github/UDC/Mustangmation/src/utils/theme.ts#L28-L35), with **no `.dark` class**.
- Verified in `delete-button.json`: AI Canvas standalone components use Tailwind `dark:*` utilities (e.g., `dark:bg-red-500`, `dark:text-red-300`), which in Tailwind v4 default to `@media (prefers-color-scheme: dark)` and will **ignore MustangMation's manual TopBar theme toggle**.
- **Action:**
  1. In [theme.ts](file:///home/smudoshi/Github/UDC/Mustangmation/src/utils/theme.ts), sync `document.documentElement.classList.toggle('dark', resolved === 'dark')` whenever `applyThemeToDocument` runs (including on OS `prefers-color-scheme` changes when no explicit override is stored).
  2. In [index.css](file:///home/smudoshi/Github/UDC/Mustangmation/src/index.css), add right after `@import "tailwindcss";`:
     ```css
     @custom-variant dark (&:where(.dark, .dark *));
     ```
  This keeps 100% CSP compliance (`script-src 'self'`, no inline scripts) while making every `dark:*` utility honor MustangMation's light/dark toggle identically.

### 2.3 Emberline → Andromeda CSS Variable Bridge (Zero Visual Clash)
Verified from `andromeda-tokens.json`: Andromeda Legacy components read all colors via `var(--andromeda-theme-*, fallback)`. Mapping those variables in [index.css](file:///home/smudoshi/Github/UDC/Mustangmation/src/index.css) makes Andromeda widgets look natively Emberline in both themes without touching component internals:

| Andromeda CSS Variable | Map to Emberline Token | Purpose |
|:--|:--|:--|
| `--andromeda-theme-surface-base` | `var(--color-background)` | Canvas base |
| `--andromeda-theme-surface-raised` | `var(--color-surface)` | Card / panel fill |
| `--andromeda-theme-surface-sunken` | `var(--color-surface-container)` | Recessed chart/input tracks |
| `--andromeda-theme-text-primary` | `var(--color-on-surface)` | Primary ink |
| `--andromeda-theme-text-secondary` | `var(--color-on-surface-variant)` | Labels, axes, metadata |
| `--andromeda-theme-text-muted` | `var(--color-on-surface-disabled)` | Captions, grid ticks |
| `--andromeda-theme-border-default` | `var(--color-outline-variant)` | Card/table dividers |
| `--andromeda-theme-border-strong` | `var(--color-outline)` | Interactive borders |
| `--andromeda-theme-accent` | `var(--color-primary)` (`#FF5C16`) | Primary series / active meter |
| `--andromeda-theme-info` | `var(--color-tertiary)` | Secondary series |
| `--andromeda-theme-success` | `var(--color-success)` | Passing / positive delta |
| `--andromeda-theme-warning` | `var(--color-on-warning-container)` | Pending / caution state |
| `--andromeda-theme-fault` | `var(--color-error)` | Failing / destructive state |

> [!WARNING]
> **CSP Font Guard:** `andromeda-tokens` lists `@fontsource-variable/*` as a dependency. Strip any fontsource CSS imports during installation so MustangMation continues serving only its bundled `public/fonts/` (`Inter`, `JetBrains Mono`, plus canvas-only `Bricolage Grotesque` & `DM Sans`) with zero extra bundle weight or CSP drift.

### 2.4 Dependencies, Vite `optimizeDeps` & Reduced Motion
- **Install runtime dependencies:** `framer-motion` (`^12.38.0`, React 19 compatible), `clsx`, `tailwind-merge`, and `recharts` (when installing Andromeda chart components).
- **Update [vite.config.ts](file:///home/smudoshi/Github/UDC/Mustangmation/vite.config.ts#L31-L33):** Add `'framer-motion'` (and `'recharts'`) to `optimizeDeps.include` so pre-bundling never splits React hook instances when `DISABLE_HMR=true`.
- **Global `<MotionConfig reducedMotion="user">`:** Verified that some standalone components (e.g., `delete-button`) do not internally call `useReducedMotion()`. Wrapping the root in [main.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/main.tsx) with `<MotionConfig reducedMotion="user">` guarantees compliance with `DESIGN.md` and Phase 6 `A11Y`.

### 2.5 Mandatory Per-Component Verification Gate
Every adopted component must pass:
1. AI Canvas MCP `validate_usage` (zero prop errors)
2. AI Canvas `get_audit_checklist` (light & dark themes, 320px width, keyboard reachability, contrast, motion cleanup)
3. MustangMation CI gates: `npm run lint`, `npm test`, `npm run build`, and Playwright `npm run test:e2e`.

---

## 3. Screen-by-Screen UX/UI Upgrade Opportunities

```mermaid
flowchart LR
  W0["Wave 0: Foundation\ncomponents.json + dark bridge\n+ Emberline token map + MotionConfig"]
  W1["Wave 1: Phase 6 Quick Wins (MIT)\nCharts, Waveform, Gauges,\nUpload Progress, Undo Delete, Date Picker"]
  W2["Wave 2: Phase 6/7 Core AI UX\nCitations, Critic Diffs, Task Queue,\nAutopilot Plan, Error Recovery"]
  W3["Wave 3: Phase 7 Live Publishing\nOAuth Permission Cards,\nPublish Checkpoints, Receipts"]
  W4["Wave 4: Phase 8 Analytics & Ops\nTrend/Metric Charts, Feedback Loop,\nCost Flow, Telemetry Table"]
  W0 --> W1 --> W2 --> W3 --> W4
```

### 3.1 App Shell, TopBar & Durable Jobs
**Current files:** [TopBar.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/TopBar.tsx), [JobsIndicator.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/JobsIndicator.tsx), [JobsTray.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/JobsTray.tsx), [JobControlPanel.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/JobControlPanel.tsx), [JobStatusPanel.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/JobStatusPanel.tsx)

**Observed UX Friction:**
- When an editor clicks **`Prepare episode`** (Autopilot) in `TopBar.tsx`, the only feedback is a tiny badge (`Running pipeline…` + spinner) with no visible step breakdown, no pause/skip, and no elapsed time.
- `JobsTray.tsx` (327 lines) is a static dropdown list with plain text rows (`Started by · elapsed · step`); active jobs, jobs needing attention (paid retry / failure), and finished jobs have weak visual triage, and closing the tray hides live progress completely.
- Failed/interrupted jobs in `JobStatusPanel.tsx` show a flat banner + Retry button without clearly surfacing what was tried, backoff countdowns, or raw error tails.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Live Triaged Background Jobs Dock** | `task-queue` | Premium | `tasks` (`status: needs_you \| running \| queued \| done`), `startedAt`, `onCancel`, `onRetry`, `onOpen`, `defaultCollapsed`, `embedded` — auto-sorts failed/attention jobs above running/queued and folds to a one-line dock pill | **High / Med** | Phase 6 |
| **Interactive Autopilot Step Runner** | `agent-plan` | Premium | `goal`, `steps` (Stage 2 → Stage 3 → Critic → TTS → Stage 5), `phase`, `currentIndex`, `onStart`, `onSkip`, `onStop`, `embedded` — lets editors review, skip steps (e.g., skip Stage 5), and watch live step durations during `Prepare episode` | **High / Med** | Phase 6 |
| **Expandable Live Status Pill** | `agent-status` | Premium | `state`, `phrase`, `elapsedMs`, `quietMs` (auto-detects stalled jobs!), `steps`, `onStop`, `embedded` — upgrades TopBar autopilot pill into an inspectable run summary | **Med / Low** | Phase 6 |
| **Consistent Slide-Over Jobs Drawer** | `andromeda-drawer` | **MIT (Free)** | `open`, `onOpenChange`, `side="right"`, `size={440}` — replaces the cramped popover dropdown in `JobsTray.tsx` with a full-height accessible drawer (better on 320px–768px viewports) | **Med / Low** | Phase 6 |

---

### 3.2 Stage 1 — Topic Production Queue
**Current file:** [Stage1TopicList.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/Stage1TopicList.tsx) (680 lines)

**Observed UX Friction:**
- The 144-topic queue table scrolls horizontally on mobile/narrow screens (forcing awkward panning during Phase 6 320px/A11Y review) and lacks multi-column sorting or batch actions.
- The filter toolbar uses separate status segmented buttons + pillar filter + search input; combining multiple facets (e.g., `Queued + Bumped + Pillar 3`) isn't supported.
- Adding a new topic opens a standard static modal; quick topic creation could feel noticeably snappier.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Responsive Queue Table w/ Mobile Column Folding** | `andromeda-data-table` | **MIT (Free)** | `columns` (`hideBelow: 'md'`, `fold: 'info' \| 'meta'`), `rows`, `selectedRowKey`, `onRowClick` (Enter/Space keyboard built-in!) — solves 320px horizontal overflow cleanly for Phase 6 `A11Y-01` | **High / Med** | Phase 6 |
| **Multi-Select Faceted Filter Pill** | `filter-menu` | Premium | `filters` (Status, Pillar, Bumped, Has Master), `defaultSelected`, `onApply` — collapses multiple filter controls into one clean multi-select popover | **Med / Low** | Phase 6 |
| **Morphing Quick-Add Topic Modal** | `new-project-modal` | **MIT (Free)** | Self-contained (adapt source to Emberline) — morphs the `Add topic` button into a focused topic creation card with Pillar selector, title, and learning pearl | **Low / Low** | Phase 6 |

> **Keep Native:** Keep MustangMation's custom **12×12 Content Pillar Matrix** in `Stage1TopicList.tsx` — it is domain-specific and already uses strict Emberline state tokens (`primary`, `success`, `tertiary`, `warning-container`). (`andromeda-heat-grid` is a percentage fill meter, not a 144-topic clickable matrix.)

---

### 3.3 Stage 2 — AI Script Writer & Grounded Research
**Current files:** [Stage2ScriptWriter.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/Stage2ScriptWriter.tsx) (500 lines), [CitationEditor.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/CitationEditor.tsx) (236 lines), [ScriptTuningPanel.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/ScriptTuningPanel.tsx) (1,434 lines)

**Observed UX Friction:**
- While Stage 2 generates (`isGenerating`), the entire screen collapses into a single centered spinner (`Synthesizing research brief…`), giving zero sense of progress across research → payoff → hooks → beats.
- Research stats and citations (`CitationEditor.tsx`) display URLs as stacked metadata beneath stat cards rather than letting an editor click an inline citation number inside the script/research brief to verify the exact supporting quote.
- Hook Variants (`A`, `B`, `C`) render as 3 static cards without side-by-side retention rubric scoring (e.g., curiosity gap, word count, 0.33s speech lead, banned-term check).
- `ScriptTuningPanel.tsx` (1,434 lines!) handles reference file uploads with basic progress/list chrome.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Inline Citation & Passage Inspector** | `cited-answer` | Premium | `sentences` (`text`, `cites`), `sources` (`id`, `title`, `domain`, `verdict`, `quote`, `href`), `onOpenSource`, `embedded` — turns Stage 2 research brief & stat backing into verifiable click-to-inspect source passages, flagging unsourced sentences automatically | **Very High / Med** | Phase 6 |
| **Progressive Script Compilation Skeleton** | `ai-report` | Premium | `shape` (Research Stats → Payoff → 3 Hooks → Beat Timeline), `status`, `elapsedMs`, `embedded` — replaces the bare centered spinner during Stage 2 generation with live section-by-section fill | **High / Low** | Phase 6 |
| **Hook Variant A/B/C Trade-Off Comparison** | `comparison-table` | Premium | `options` (Hook A/B/C), `rows` (Word Count, Est. Lead Time, Curiosity Pattern, Banned Terms, Learned Formula Match), `pick`, `using`, `onPick`, `onUndo`, `embedded` — makes hook selection data-backed | **High / Low** | Phase 6 |
| **Reference File Upload Progress** | `upload-progress` | **MIT (Free)** | Self-contained (adapt source to Emberline) — upgrades `ScriptTuningPanel.tsx` reference attachment uploads with per-file progress bars and cancel/retry controls | **Med / Low** | Phase 6 |

---

### 3.4 Stage 3 — AI Animator, Storyboard & Critic Gate
**Current files:** [Stage3Animator.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/Stage3Animator.tsx) (594 lines), [SceneClipControls.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/SceneClipControls.tsx) (132 lines)

**Observed UX Friction:**
- **Silent overwrite on Critic Gate:** In [App.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/App.tsx#L418-L433), `runStage3Critic` replaces `sb.scenes` directly with `res.refinedScenes` and marks all critic flags `resolved: true`. Editors cannot review *what* the AI Critic changed per scene or accept/reject individual edits!
- **Claim flags** (`storyboard.claimFlags`) are listed passively without highlighting the exact weak phrase inline or offering one-click re-check.
- Generating parallel per-scene video clips (`SceneClipControls.tsx`) shows isolated spinners per scene card rather than a unified view of parallel scene clip jobs.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Scene-by-Scene Critic Refinement Diff** | `diff-review` | Premium | `files` (one entry per modified scene, `hunks` with Critic `reason` + old/new voiceover/label lines), `onDecide`, `onApply`, `onUndo`, `embedded` — lets editors keep or discard each AI Critic edit instead of blind full-scene overwrite | **Very High / Med** | Phase 6 |
| **Weakest-Claim Verifier Card** | `confidence-score` | Premium | `answer` (`text`, `weakSpan`), `weakest`, `evidence`, `onCheck`, `result` (`fix`), `embedded` — highlights over-precise or absolute phrasing inline and offers one-click re-check/fix | **High / Med** | Phase 6 |
| **Parallel Scene Clip & Pipeline Lane Timeline** | `agent-timeline` | Premium | `agents` (Script, Storyboard, Critic, Scene Clips 1..N, TTS, Render), `steps`, `handoffs`, `onSelect`, `onRerun`, `embedded` — visualizes parallel scene clip jobs, handoffs, durations, and failed clips in one interactive view | **High / Med** | Phase 6 |

> **Keep Native:** Keep `SceneThumbnailCanvas` (`renderVideoFrame`) and the `3A. Video Output Brand Visual Bible` strip strictly untouched to preserve the Media Surface Boundary.

---

### 3.5 Stage 4 — Video Producer, Audio/TTS, Word Timings & File QA
**Current files:** [Stage4VideoProducer.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/Stage4VideoProducer.tsx) (1,287 lines), [WordTimingEditor.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/WordTimingEditor.tsx) (486 lines), [FileQaReport.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/FileQaReport.tsx) (152 lines), [ApprovalChain.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/ApprovalChain.tsx) (147 lines), [ArtifactVersions.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/ArtifactVersions.tsx) (137 lines)

**Observed UX Friction:**
- **No audio waveform visualization:** Editors auditing voiceover delivery, lead-in silence (`≤0.33s` speech start), pauses (`≤0.5s`), and word timings in `WordTimingEditor.tsx` only see numeric `0.05s` decimal inputs and a standard `<audio>` bar — no visual waveform at all!
- **File QA measurements** (`-14 LUFS`, speech start `≤0.33s`, proof `<5.0s`, bitrate `≥5 Mbps`) are presented solely as text rows in `FileQaReport.tsx`; scannable threshold gauges alongside the table would make pass/margin immediately legible at a glance.
- **ApprovalChain (`ApprovalChain.tsx`)** has 4 stages (Storyboard → Voiceover/Render → Claims → Publish) with inline buttons, but lacks structured risk grading, edit-before-allow receipts, and collapsible approval history.
- **Stage 4 Overlay Switcher** (`Clean Master`, `Safe Zone`, `TikTok`, `IG Reels`, `YT Shorts`) wraps awkwardly on narrow widths.
- **FFmpeg / Render Failures** show a single error string + correlation ID without structured retry history or expandable FFmpeg log tail.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Voiceover / TTS Live Waveform** | `andromeda-waveform` | **MIT (Free)** | `samples`, `amplitude`, `speed`, `paused`, `showBars`, `showCenterline`, `color="var(--color-primary)"` — pairs with `Stage4VideoProducer` audio playback & `WordTimingEditor` so editors *see* lead-in silence and cadence while scrubbing | **Very High / Low** | Phase 6 |
| **File QA Threshold Gauges** | `andromeda-gauge` | **MIT (Free)** | `value`, `max`, `variant` (`accent \| warning \| fault`), `unit`, `label`, `ariaLabel` — compact 3-up radial summary strip above `FileQaReport` table (Loudness margin, First Speech ≤0.33s, QA Pass Score) | **High / Low** | Phase 6 |
| **Compact Overlay Mode Switcher** | `expanding-tabs` | **MIT (Free)** | Self-contained (adapt source to Emberline) — compact icon-circle selector expanding into active label pill for the 5 Stage 4 preview overlays (`Clean`, `Safe Zone`, `TikTok`, `Reels`, `Shorts`) | **Med / Low** | Phase 6 |
| **Structured Approval & Cost Checkpoints** | `agent-checkpoint` | Premium | `mode="command" \| "plan"`, `risk` (`read \| writes \| destructive`), `why`, `labels`, `onApprove`, `onReject`, `onUndo`, `embedded` — upgrades `JobCostDialog` (paid retry/new take with two-press destructive guard) and `ApprovalChain` gate confirmations into receipt-producing checkpoints | **High / Med** | Phase 6–7 |
| **Actionable Render & Provider Error Recovery** | `error-state` | Premium | `step`, `problem`, `tried`, `next`, `attempts`, `retryDelayS`, `errorOutput`, `onTry`, `onSkip`, `onRestore`, `embedded` — replaces flat error alerts across Stage 2–5 and `JobStatusPanel` (directly supports Phase 6 `EPIS-04` failure/retry testing!) | **High / Med** | Phase 6 |
| **Expandable FFmpeg / FFprobe Inspection Drawer** | `terminal` | Premium | `command`, `lines` (`kind: out \| pass \| fail \| error`), `status`, `exitCode`, `durationMs`, `foldOnPass`, `embedded` — optional power-user log drawer on Stage 4 render failures jumping straight to the first FFmpeg/QA error | **Med / Low** | Phase 6 |
| **Safe Undo-able Destructive Regenerate** | `delete-button` | **MIT (Free)** | Self-contained (adapt source to Emberline) — replaces instant-click `Auto-Regenerate Failed Run` with a 5-second countdown + one-tap Undo | **Med / Low** | Phase 6 |

---

### 3.6 Claims Sign-Off & Multi-Editor Conflict Resolution
**Current files:** [ClaimsSignOffSheet.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/ClaimsSignOffSheet.tsx) (380 lines), [ConflictDraftsPanel.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/ConflictDraftsPanel.tsx) (97 lines)

**Observed UX Friction:**
- `ClaimsSignOffSheet.tsx` is a complex 380-line sheet mixing citation link checking, unsourced stat warnings, open claim flags, and acknowledgement forms — dense to scan during editorial sign-off.
- `ConflictDraftsPanel.tsx` notifies editors of 3-way merge conflicts when two editors edit concurrently, but does not offer a hunk-by-hunk visual diff to pick mine vs. theirs.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Slide-Over Sheet Shell** | `andromeda-drawer` | **MIT (Free)** | `open`, `onOpenChange`, `side="right"`, `size={520}` — standardizes `ClaimsSignOffSheet` motion, ESC handling, and responsive width | **Med / Low** | Phase 6 |
| **Multi-Editor Merge Conflict Diff** | `diff-review` | Premium | `files`, `hunks`, `onDecide`, `onApply`, `onUndo`, `embedded` — upgrades `ConflictDraftsPanel` into an intuitive field-by-field merge conflict resolver | **High / Med** | Phase 6 |
| **Claim Flag Inline Confidence Check** | `confidence-score` | Premium | Highlights each flagged claim quote inline inside `ClaimsSignOffSheet` with source evidence status (`holding \| weak \| failing`) | **High / Med** | Phase 6 |

---

### 3.7 Stage 5 — Publisher, Live OAuth & 48h Feedback Loop
**Current files:** [Stage5PublisherMonitor.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/Stage5PublisherMonitor.tsx) (1,160 lines), [MonetizationProfileModal.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/MonetizationProfileModal.tsx) (281 lines)

**Observed UX Friction:**
- **Phase 7 (`PUB-01`..`PUB-06`)** introduces in-app OAuth connection for YouTube, TikTok, Instagram, and Facebook, plus **explicit per-operation publish approval recorded with receipts**. Right now `Stage5PublisherMonitor.tsx` has simple platform publish buttons without a dedicated consent/scope/receipt UI.
- **Phase 8 (`ANLY-01`..`ANLY-05`)** adds real T+48h snapshots, independent reach vs. views tracking, clear real-vs-seeded telemetry distinction, and **reviewable-before-apply feedback actions** (`AUTO_APPLY_FEEDBACK=false`). Currently the telemetry table is a manual HTML input table and feedback actions are plain buttons.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **In-App Platform OAuth & Scope Receipts (`PUB-01`)** | `permission-request` | Premium | `requests` (`kind`, `target`, `why`, `pattern`, `allowAlways`), `decisions`, `onDecide`, `onRevoke`, `embedded` — models minimal-scope YouTube/TikTok/Meta OAuth grants and revocable receipts cleanly | **Very High / Med** | Phase 7 |
| **Per-Operation Publish Approval Gate (`PUB-03`)** | `agent-checkpoint` | Premium | `risk="destructive"` (enforces explicit two-step confirmation!), `why`, `labels={{ approve: "Approve & Publish" }}`, `onApprove` — directly satisfies `PUB-03` explicit per-operation approval with collapsible receipt | **Very High / Med** | Phase 7 |
| **Interactive 6-Stage Feedback Loop Visualizer** | `agent-feedback-loop` | Premium | `stages` (6 stages mapped to Queue → Script → Storyboard → Render/QA → Publish → T+48h Telemetry + Feedback cube), `paletteLight` & `paletteDark` (accepts Emberline hexes directly!), `onStageClick` — visual anchor for Stage 5 Feedback Loop & Onboarding | **Med / Low** | Phase 8 |
| **Typed 48h Telemetry Results Table** | `data-table` | Premium | `columns` (`type: 'number' \| 'duration' \| 'delta' \| 'status'`, `upIsGood: true`), `rows`, `onExport` — replaces basic telemetry table with sortable columns, inline retention bars, and green/red delta arrows | **High / Med** | Phase 8 |
| **Reviewable Feedback Diff (`ANLY-03`)** | `diff-review` | Premium | Shows proposed workspace mutations (queue bumps, new learned hooks, ban-list additions) change-by-change so editors keep/discard before applying (`AUTO_APPLY_FEEDBACK=false`) | **High / Med** | Phase 8 |
| **Monetization Readiness Gauges** | `andromeda-gauge` | **MIT (Free)** | Visualizes YouTube Partner, TikTok CRP, IG & FB threshold progress (`followers`, `watchHours`, `>60s` eligibility) right inside the 4-column readiness cards | **High / Low** | Phase 7–8 |

---

### 3.8 Video Catalogue, Charts & External Uploads
**Current files:** [VideoCatalogue.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/VideoCatalogue.tsx) (1,456 lines), [CatalogueCharts.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/CatalogueCharts.tsx) (258 lines), [UploadVideoModal.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/UploadVideoModal.tsx) (617 lines)

**Observed UX Friction:**
- `CatalogueCharts.tsx` currently draws static CSS `div` horizontal bars (`style={{ width }}`) — no time-series trend lines, no interactive tooltips, no area/bar switching, and no T+48h curve comparison for Phase 8.
- `UploadVideoModal.tsx` (617 lines) already tracks `uploadPct` and `abortRef` (`AbortController`), but renders a basic progress bar without ETA, retry, or multi-stage transcode/probe status rows.
- Video Catalogue cards (`VideoCatalogue.tsx`, 1,456 lines) pack dense metadata, inline editing, and 4 separate filter controls into a heavy toolbar.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Real Time-Series & Pillar Charts** | `andromeda-trend-chart` + `andromeda-metric-chart` | **MIT (Free)** | Built on Recharts with `modes={['area', 'bar', 'line']}`, `series` (`role: 'live' \| 'baseline' \| 'threshold'`), `domain`, `showLegend`, interactive tooltips — replaces static CSS bars in `CatalogueCharts.tsx` and powers Phase 8 T+48h analytics | **Very High / Med** | Phase 6 & 8 |
| **Rich Upload & Probe Progress Widget** | `upload-progress` | **MIT (Free)** | Self-contained (adapt to Emberline + wire to `UploadVideoModal`'s existing `uploadPct` & `abortRef`) — shows upload %, transcode, and FFprobe QA stages with cancel/retry | **High / Low** | Phase 6 |
| **Mobile-Responsive Catalogue Table View** | `andromeda-data-table` | **MIT (Free)** | Upgrades `viewMode === 'table'` in `VideoCatalogue.tsx` with automatic mobile column folding (`hideBelow: 'md'`) and keyboard row navigation | **High / Med** | Phase 6 |
| **Compact Multi-Facet Catalogue Filter** | `filter-menu` | Premium | Consolidates Status, Origin (`pipeline`/`external`), Format (`65s`/`30s`), and Pillar filters into a clean pill with active count | **Med / Low** | Phase 6 |

---

### 3.9 Admin Console, Model Routing & Audit Trail
**Current files:** [AdminPanel.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/AdminPanel.tsx) (2,382 lines), [AdminCredentialRow.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/AdminCredentialRow.tsx) (262 lines), [AdminAuditSection.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/AdminAuditSection.tsx) (386 lines), [AccountTokensSection.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/AccountTokensSection.tsx) (311 lines)

**Observed UX Friction:**
- `AdminPanel.tsx` is **2,382 lines** of dense provider routing `<select>` dropdowns where admins choose script/critic/TTS/clip models without seeing speed, cost tier, or what switching changes.
- `AdminAuditSection.tsx` uses raw `<input type="date">` / text inputs for `from`/`to` date filtering and a basic HTML expandable table.
- Destructive credential/token removal (`Remove saved key`, `Revoke MCP token`, `Revoke session`) relies on abrupt clicks or full confirmation modals.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Calendar Date Range Picker for Audit Trail** | `andromeda-date-range-picker` | **MIT (Free)** | `value={{ start, end }}`, `onChange`, `presetLabel` (e.g., "Last 7 days", "Last 30 days") — replaces raw `from`/`to` date inputs in `AdminAuditSection.tsx` (and reuses in Phase 8 Analytics!) | **High / Low** | Phase 6 & 8 |
| **5-Second Undo Destructive Action** | `delete-button` | **MIT (Free)** | Self-contained (adapt to Emberline) — upgrades `Remove saved key` (`AdminCredentialRow`), `Revoke token` (`AccountTokensSection`), and `Revoke session` (`AccountSessionsSection`) with a tactile 5s undo window | **Med / Low** | Phase 6 |
| **Warm-Tone Toggle Switches** | `mark-toggle` | **MIT (Free)** | Self-contained (warm earth/sand tones naturally align with Emberline!) — upgrades boolean switches across `AdminPanel` and `Stage4VideoProducer` (`enableMusicBed`, `includeBrandMark`, `normalize`) | **Low / Low** | Phase 6 |
| **Rich Provider & Model Selector** | `model-selector` | Premium | `models` (`id`, `name`, `job`, `speed`, `costX`, `context`, `tag`), `value`, `onChange`, `switchNote`, `embedded` — turns `AdminPanel` model routing dropdowns into clear speed/cost/context pickers | **Very High / Med** | Phase 6–7 |
| **Visual Audit Trail Rail** | `agent-activity` | Premium | `actions` (`kind`, `label`, `doneLabel`, `target`, `outcome`, `tone`, `input`, `output`), `embedded` — turns `AdminAuditSection` into a scannable icon-rail timeline with expandable correlation IDs & actor details | **High / Med** | Phase 7 |
| **Pipeline Cost Attribution Diagram** | `agent-cost-flow` | Premium | `agents` (Script, Critic, TTS, Scene Clips, Transcode), `paletteLight` & `paletteDark` (Emberline tokens!), `layout="auto"` — visualizes where per-episode provider spend actually goes in Admin / Phase 8 | **Med / Med** | Phase 8 |

---

### 3.10 Onboarding, Playbook & Sign-In
**Current files:** [OnboardingModal.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/OnboardingModal.tsx) (706 lines), [PlaybookRulesView.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/PlaybookRulesView.tsx) (239 lines), [StudioLogin.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/StudioLogin.tsx) (315 lines), [StudioLoginBackground.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/StudioLoginBackground.tsx) (148 lines)

**Observed UX Friction:**
- `PlaybookRulesView.tsx` manages learned hooks, learned visual templates, and the banned-phrases list as static blocks — editors can't easily see *when* a learned hook replaced an older rule, toggle its scope, or undo forgetting it.
- `OnboardingModal.tsx` (706 lines) is text-heavy; interactive swipe/keyboard slides would speed up the Phase 6 3–5 editor usability run (`A11Y-03`).
- `StudioLoginBackground.tsx` already has a custom reduced-motion-compliant animated SVG swirl — **do not replace it** with generic AI Canvas backgrounds.

| Opportunity | AI Canvas Slug | Tier | Key Verified Props & Integration | Impact / Effort | Phase |
|:--|:--|:--:|:--|:--:|:--:|
| **Learned Hooks & Playbook Memory Manager** | `saved-memory` | Premium | `memory` (`text`, `previous`, `why`, `scope`), `used`, `onEdit`, `onScopeChange`, `onForget`, `onUndo`, `embedded` — makes `workspace.learnedHooks`, `learnedTemplates`, and Stage 2 "learned hooks applied" transparent and reversible | **High / Low** | Phase 8 |
| **Interactive Onboarding Walkthrough Cards** | `slide-deck` | **MIT (Free)** | Swipe/tap/keyboard editorial slide deck (adapt to Emberline) — trims cognitive load in `OnboardingModal.tsx` ahead of the Phase 6 editor usability run | **Med / Low** | Phase 6 |

---

## 4. Prioritized Top-10 Ranking & Rollout Waves

### Top 10 Highest-ROI Upgrades (Ranked)

| Rank | Upgrade | Target Screen(s) | AI Canvas Slug | License | Impact | Effort | Roadmap Phase |
|:-:|:--|:--|:--|:--:|:--:|:--:|:--:|
| **1** | Live Voiceover Waveform + Scrubbing | Stage 4 & `WordTimingEditor` | `andromeda-waveform` | **MIT (Free)** | Very High | Low | Phase 6 |
| **2** | Real Interactive Analytics & Pillar Charts | `CatalogueCharts` & Phase 8 | `andromeda-trend-chart` / `andromeda-metric-chart` | **MIT (Free)** | Very High | Med | Phase 6 & 8 |
| **3** | Responsive Mobile-Folding Tables (320px A11Y) | Stage 1 Queue & Catalogue Table | `andromeda-data-table` | **MIT (Free)** | High | Med | Phase 6 (`A11Y`) |
| **4** | File QA & Monetization Threshold Gauges | `FileQaReport` & Stage 5 | `andromeda-gauge` | **MIT (Free)** | High | Low | Phase 6 & 7 |
| **5** | Scene-by-Scene AI Critic & Conflict Diffs | Stage 3 Critic & `ConflictDraftsPanel` | `diff-review` | Premium* | Very High | Med | Phase 6 |
| **6** | Inline Verifiable Source Citations | Stage 2 Research & `ClaimsSignOffSheet` | `cited-answer` | Premium* | Very High | Med | Phase 6 |
| **7** | Live Triaged Background Jobs Dock | `JobsIndicator` & `JobsTray` | `task-queue` (+ `andromeda-drawer` MIT) | Premium* / **MIT** | High | Med | Phase 6 |
| **8** | Upload & Transcode Progress Widget | `UploadVideoModal` & `ScriptTuningPanel` | `upload-progress` | **MIT (Free)** | High | Low | Phase 6 |
| **9** | Per-Operation Publish Approval & OAuth Cards | Stage 5 (`PUB-01`, `PUB-03`) | `permission-request` + `agent-checkpoint` | Premium* | Very High | Med | Phase 7 |
| **10** | Audit Date Range Picker + Undo Delete | `AdminAuditSection` & Credentials/Tokens | `andromeda-date-range-picker` + `delete-button` | **MIT (Free)** | High | Low | Phase 6 |

*\*Items marked `Premium*` require either upgrading to AI Canvas Premium OR building Emberline-native equivalents following the verified interaction contracts documented in Section 3.*

### Recommended Execution Waves (Aligned to `.planning/ROADMAP.md`)

1. **Wave 0 — Integration Foundation (0.5 day, MIT):**
   - Add `components.json` (`@aicanvas` registry + `@/src/...` aliases), install `framer-motion` + `clsx` + `tailwind-merge` + `recharts`, add to `vite.config.ts` `optimizeDeps.include`, wire `.dark` class + `@custom-variant dark`, add `--andromeda-theme-*` → Emberline CSS variable bridge in `src/index.css`, and wrap root in `<MotionConfig reducedMotion="user">`.
2. **Wave 1 — Phase 6 Beta Exit & Accessibility Quick Wins (2–3 days, 100% Free/MIT today):**
   - `andromeda-waveform` in Stage 4 / `WordTimingEditor`
   - `andromeda-gauge` in `FileQaReport` & Stage 5 Monetization cards
   - `andromeda-trend-chart` + `andromeda-metric-chart` in `CatalogueCharts`
   - `andromeda-data-table` for 320px/keyboard-friendly Stage 1 Queue & Catalogue Table
   - `andromeda-drawer` for `JobsTray` & `ClaimsSignOffSheet`
   - `andromeda-date-range-picker` in `AdminAuditSection`
   - `upload-progress` in `UploadVideoModal`
   - `delete-button` on credential/token revocation & failed-run regeneration
3. **Wave 2 — Core AI Studio Workflow Upgrade (2–4 days, Premium Decision Point):**
   - `diff-review` (Stage 3 Critic refinements + `ConflictDraftsPanel`)
   - `cited-answer` + `confidence-score` (Stage 2 citations + `ClaimsSignOffSheet`)
   - `task-queue` + `agent-plan` + `error-state` (Autopilot runner, Jobs dock, failure/retry recovery for `EPIS-04`)
   - `model-selector` (Admin provider routing)
4. **Wave 3 — Phase 7 Live Publishing UX (1–2 days):**
   - `permission-request` (In-app OAuth consent & revocation for YouTube, TikTok, Meta — `PUB-01`)
   - `agent-checkpoint` (Explicit per-operation publish approval + receipt — `PUB-03`)
   - `agent-activity` (Publishing & Admin audit rail)
5. **Wave 4 — Phase 8 Analytics & Feedback Loop UX (2 days):**
   - Expand `andromeda-trend-chart` / `data-table` for T+48h snapshots (`ANLY-01`, `ANLY-02`) with explicit real-vs-seeded badges (`ANLY-04`)
   - `diff-review` + `saved-memory` for reviewable feedback actions & learned hooks (`ANLY-03`)
   - `agent-feedback-loop` + `agent-cost-flow` for executive studio observability

---

## 5. Explicit Disqualifications (What NOT to Adopt)

To protect Emberline's visual restraint, WCAG 2.2 AA compliance, and bundle budget, **do not install**:

| Disqualified AI Canvas Group | Examples | Concrete Reason to Reject |
|:--|:--|:--|
| **All 15 `Glass` Components** | `glass-card`, `glass-modal`, `glass-navbar`, `glass-sidebar`, `glass-toast`, `glass-search-bar` | Every single one is `dualTheme: false` (dark-only) and uses translucent glassmorphism/ambient color blobs — directly violates `DESIGN.md` light-theme parity and *"never decorative gradients, neon chrome, or extra colours"*. |
| **3D / WebGL / Physics Gimmicks** | `curious-ai`, `3d-gem-pricing-section`, `3d-product-card`, `particle-sphere`, `fluid-simulation-hero`, `jar-of-emotions`, `sticker-wall` | Adds heavy `three` / `matter-js` bundles, increases CPU/GPU load alongside Stage 4 `<canvas>` video playback, and clashes with an editorial production workstation. |
| **Novelty / Playful Controls** | `emoji-burst`, `taga-toggle`, `blind-pull-toggle`, `danger-stripes`, `glitch-button`, `neon-clock`, `runway-loader`, `scramble-text`, `slice-type` | Undermines the calm, trustworthy studio feel (`DESIGN.md`: *"Calm foundation, loud intent"*); several are also `dualTheme: false` or rely on hover-only tricks. |
| **Wholesale Andromeda / Pro Theme Swap** | Installing full `andromeda` or `andromeda-pro` templates wholesale | Replaces Emberline's warm paper/charcoal palette and carefully audited contrast tokens; violates AI Canvas's own *"One design system per screen"* rule. |
| **Login Background Replacement** | `wave-lines`, `dot-grid`, `x-grid`, `noise-field` | MustangMation already ships a custom reduced-motion-safe interactive SVG background in [StudioLoginBackground.tsx](file:///home/smudoshi/Github/UDC/Mustangmation/src/components/StudioLoginBackground.tsx). |
| **AI Canvas Line Icons** | `search_icons` / `get_icon_install` | MustangMation standardizes on `lucide-react` across 50+ components; mixing icon sets introduces stroke/grid inconsistency and carries AI Canvas Premium License credit obligations. |

---

## 6. AI Canvas Premium — Clear Buy vs. Build Assessment

Because your current `aic_...` token unlocks all **MIT** components (78 standalone + 39 Andromeda Legacy) while **all 26 `AI Agent UI` components** require AI Canvas Premium:

- **Option 1 — Start with Wave 0 + Wave 1 (Free / MIT only, \$0 incremental cost):**
  Delivers immediate, visible UX upgrades across **Stage 4 (Waveform + QA Gauges)**, **Video Catalogue (Recharts Trend/Metric Charts + Mobile-Folding Table)**, **Stage 1 (320px Queue Table)**, **Upload Modal (Progress Widget)**, **Jobs/Claims Drawers**, and **Admin (Date Range Picker + Undo Delete)** — all aligned with Phase 6 Beta Exit & Accessibility.
- **Option 2 — Upgrade to AI Canvas Premium for Waves 2–4:**
  High ROI specifically because **MustangMation is an AI-agent studio**, not a generic CRUD app. You would immediately unlock 12–14 battle-tested, `embedded`-ready, dual-theme, typed components (`cited-answer`, `confidence-score`, `diff-review`, `task-queue`, `agent-plan`, `agent-timeline`, `agent-checkpoint`, `permission-request`, `error-state`, `model-selector`, `data-table`, `comparison-table`, `saved-memory`, `agent-feedback-loop`) that would otherwise take ~2–3 weeks of custom React + Framer Motion + A11Y engineering to build from scratch.
- **Option 3 — Hybrid (Recommended):**
  Execute **Wave 0 + Wave 1 on MIT right now** to prove out the Emberline token bridge, Tailwind v4 dark-mode sync, and Playwright/A11Y pass. Then decide before Wave 2 whether to unlock AI Canvas Premium for the `AI Agent UI` suite (especially `diff-review`, `cited-answer`, `task-queue`, `agent-checkpoint`, `permission-request`) or port the top 3–4 patterns natively in Emberline.

---

## 7. Verification & Acceptance Checklist (Per Wave)

Before merging any wave (via a GSD workflow per `CLAUDE.md`):
- [ ] **Emberline Brand Integrity:** At most **one** Ember Orange (`#FF5C16`) primary button per view; never white text on `#FF5C16` (must use `on-primary` `#1A0800`).
- [ ] **Media Surface Boundary:** Zero `#00F5A0` / `#FF4D6D` / `#0E1117` video-canvas colors leaked into Studio UI controls, and zero changes to `src/utils/canvasRenderer.ts` output parity.
- [ ] **Light & Dark Parity:** Every upgraded component visually verified under both `[data-theme="light"]` and `[data-theme="dark"]` (manual toggle AND OS preference).
- [ ] **Accessibility (Phase 6 `A11Y-01..03`):**
  - Keyboard-only navigation (Tab/Shift+Tab/Enter/Space/Escape) with visible `:focus-visible` Emberline focus ring
  - `useFocusTrap` compatibility for all drawers/modals
  - `prefers-reduced-motion: reduce` verified via `<MotionConfig reducedMotion="user">`
  - Zero horizontal page overflow at `320px` width and `200%` zoom
- [ ] **AI Canvas & Repo Quality Gates:**
  - `aicanvas` MCP `validate_usage` returns zero errors on every modified component
  - `npm run lint` (`tsc --noEmit`), `npm test`, `npm run build`, and `npm run test:e2e` all pass cleanly
  - Zero secrets or `AICANVAS_TOKEN` committed to git or exposed via `VITE_*`.
