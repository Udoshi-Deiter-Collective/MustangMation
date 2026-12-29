---
version: alpha
name: MustangMation Studio
description: >-
  Design system for MustangMation Studio, applying Emberline to a five-stage
  short-form educational video production studio. Neumorphic surfaces, Bricolage Grotesque headings and Inter
  typography on a 2px/4px rhythm, JetBrains Mono strictly for JSON and code
  blocks, soft elevation, and Ember Orange (#FF5C16) reserved for the single
  primary action per view. Ships accessible light and dark themes for the
  Studio Web UI while isolating the 9:16 rendered video Brand Visual Bible.
colors:
  # ── Brand ─────────────────────────────────────────────
  primary: "#FF5C16"
  primary-hover: "#EE5410"
  primary-active: "#D94B0D"
  on-primary: "#1A0800"
  primary-strong: "#AA3907"
  primary-container: "#FFE8DC"
  on-primary-container: "#7A2A05"
  inverse-primary: "#FF8A50"
  # ── Secondary (charcoal) ──────────────────────────────
  secondary: "#26211E"
  secondary-hover: "#38322E"
  on-secondary: "#F7F5F3"
  # ── Tertiary (info blue) ──────────────────────────────
  tertiary: "#1D4ED8"
  on-tertiary: "#FFFFFF"
  tertiary-container: "#E0E8FF"
  on-tertiary-container: "#1E3A8A"
  # ── Neutrals & surfaces (light) ───────────────────────
  neutral: "#EBEDF1"
  background: "#EBEDF1"
  on-background: "#202631"
  surface: "#EBEDF1"
  surface-container-low: "#F0F2F6"
  surface-container: "#E3E7ED"
  surface-container-high: "#D9DEE7"
  on-surface: "#202631"
  on-surface-variant: "#4B5568"
  on-surface-disabled: "#565F6F"
  outline: "#737C8B"
  outline-variant: "#CDD3DD"
  inverse-surface: "#26211E"
  inverse-on-surface: "#F7F5F3"
  scrim: "rgba(20, 16, 12, 0.56)"
  # ── Status (light) ────────────────────────────────────
  error: "#B91C1C"
  error-hover: "#A61B1B"
  on-error: "#FFFFFF"
  error-container: "#FDE8E8"
  on-error-container: "#8A1414"
  success: "#116B36"
  on-success: "#FFFFFF"
  success-container: "#E3F5EA"
  on-success-container: "#0E5A2B"
  warning-container: "#FEF3C7"
  on-warning-container: "#7A3E00"
  # ── Dark theme ────────────────────────────────────────
  dark-background: "#24272E"
  dark-surface: "#24272E"
  dark-surface-container: "#20232A"
  dark-surface-container-high: "#353A44"
  dark-on-surface: "#F4F5F9"
  dark-on-surface-variant: "#C2C9D5"
  dark-on-surface-disabled: "#A6AFBF"
  dark-outline: "#929CAF"
  dark-outline-variant: "#404651"
  dark-primary-strong: "#FF915F"
  dark-primary: "#FF5C16"
  dark-primary-hover: "#FF7A3D"
  dark-primary-active: "#EE5410"
  dark-on-primary: "#1A0800"
  dark-primary-container: "#4A1C06"
  dark-on-primary-container: "#FFD7C2"
  dark-secondary: "#F3F1EE"
  dark-secondary-hover: "#D9D4CF"
  dark-on-secondary: "#1A1816"
  dark-tertiary: "#8AB4FF"
  dark-on-tertiary: "#14213D"
  dark-error: "#FF8A8A"
  dark-error-hover: "#FFA3A3"
  dark-on-error: "#3A1414"
  dark-error-container: "#3A1414"
  dark-on-error-container: "#FF8A8A"
  dark-success: "#4ADE80"
  dark-on-success: "#0E2A18"
  dark-success-container: "#0E2A18"
  dark-on-success-container: "#4ADE80"
  dark-warning-container: "#2E2104"
  dark-on-warning-container: "#FBBF24"
  dark-info-container: "#14213D"
  dark-on-info-container: "#8AB4FF"
  dark-inverse-surface: "#F3F1EE"
  dark-inverse-on-surface: "#1A1714"
  dark-inverse-primary: "#B83F0A"
  dark-scrim: "rgba(0, 0, 0, 0.64)"
typography:
  display-lg:
    fontFamily: Bricolage Grotesque
    fontSize: 48px
    fontWeight: 700
    lineHeight: 56px
    letterSpacing: -0.02em
  headline-display:
    fontFamily: Bricolage Grotesque
    fontSize: 40px
    fontWeight: 700
    lineHeight: 48px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Bricolage Grotesque
    fontSize: 32px
    fontWeight: 700
    lineHeight: 40px
    letterSpacing: -0.015em
  headline-md:
    fontFamily: Bricolage Grotesque
    fontSize: 24px
    fontWeight: 600
    lineHeight: 32px
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Bricolage Grotesque
    fontSize: 20px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.005em
  title-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 24px
  body-lg:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 400
    lineHeight: 28px
  body-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
  body-sm:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
  label-lg:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 24px
  label-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
  label-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.02em
  caption:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
  data-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    fontFeature: "'tnum' 1, 'cv11' 1"
  data-display:
    fontFamily: Inter
    fontSize: 32px
    fontWeight: 700
    lineHeight: 40px
    letterSpacing: -0.02em
    fontFeature: "'tnum' 1"
  code-sm:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 20px
rounded:
  none: 0px
  xs: 2px
  sm: 7px
  md: 12px
  lg: 16px
  xl: 20px
  2xl: 24px
  full: 9999px
spacing:
  none: 0px
  3xs: 2px
  2xs: 4px
  xs: 6px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
  3xl: 48px
  4xl: 64px
  gutter: 24px
  margin-mobile: 16px
  margin-desktop: 32px
  columns: 12
  container-max: 1280px
components:
  # ── Buttons ───────────────────────────────────────────
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 40px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-primary-active:
    backgroundColor: "{colors.primary-active}"
    textColor: "{colors.on-primary}"
  button-primary-disabled:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.on-surface-disabled}"
  button-secondary:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.on-secondary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 40px
  button-secondary-hover:
    backgroundColor: "{colors.secondary-hover}"
    textColor: "{colors.on-secondary}"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 40px
  button-outline-hover:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface}"
  button-ghost:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-strong}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 40px
  button-ghost-hover:
    backgroundColor: "{colors.primary-container}"
    textColor: "{colors.on-primary-container}"
  button-destructive:
    backgroundColor: "{colors.error}"
    textColor: "{colors.on-error}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
    height: 40px
  button-destructive-hover:
    backgroundColor: "{colors.error-hover}"
    textColor: "{colors.on-error}"
  button-sm:
    typography: "{typography.label-sm}"
    padding: "{spacing.md}"
    height: 32px
  button-lg:
    typography: "{typography.label-lg}"
    padding: "{spacing.xl}"
    height: 48px
  icon-button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface-variant}"
    rounded: "{rounded.md}"
    size: 40px
  button-primary-dark:
    backgroundColor: "{colors.dark-primary}"
    textColor: "{colors.dark-on-primary}"
  button-primary-hover-dark:
    backgroundColor: "{colors.dark-primary-hover}"
    textColor: "{colors.dark-on-primary}"
  button-primary-active-dark:
    backgroundColor: "{colors.dark-primary-active}"
    textColor: "{colors.dark-on-primary}"
  button-primary-disabled-dark:
    backgroundColor: "{colors.dark-surface-container-high}"
    textColor: "{colors.dark-on-surface-disabled}"
  button-secondary-dark:
    backgroundColor: "{colors.dark-secondary}"
    textColor: "{colors.dark-on-secondary}"
  button-secondary-hover-dark:
    backgroundColor: "{colors.dark-secondary-hover}"
    textColor: "{colors.dark-on-secondary}"
  button-outline-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-on-surface}"
  button-ghost-hover-dark:
    backgroundColor: "{colors.dark-primary-container}"
    textColor: "{colors.dark-on-primary-container}"
  button-destructive-dark:
    backgroundColor: "{colors.dark-error}"
    textColor: "{colors.dark-on-error}"
  button-destructive-hover-dark:
    backgroundColor: "{colors.dark-error-hover}"
    textColor: "{colors.dark-on-error}"
  # ── Forms ─────────────────────────────────────────────
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 40px
  input-disabled:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface-disabled}"
  input-error:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
  input-label:
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
  input-helper:
    textColor: "{colors.on-surface-variant}"
    typography: "{typography.caption}"
  input-error-message:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.error}"
    typography: "{typography.caption}"
  checkbox:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.sm}"
    size: 18px
  checkbox-checked:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    size: 18px
  radio:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.full}"
    size: 18px
  switch-track-on:
    backgroundColor: "{colors.primary}"
    rounded: "{rounded.full}"
    width: 36px
    height: 20px
  switch-track-off:
    backgroundColor: "{colors.outline}"
    rounded: "{rounded.full}"
    width: 36px
    height: 20px
  input-dark:
    backgroundColor: "{colors.dark-surface-container}"
    textColor: "{colors.dark-on-surface}"
  input-disabled-dark:
    backgroundColor: "{colors.dark-surface-container-high}"
    textColor: "{colors.dark-on-surface-disabled}"
  input-helper-dark:
    backgroundColor: "{colors.dark-surface-container}"
    textColor: "{colors.dark-on-surface-variant}"
  input-error-message-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-error}"
  # ── Cards ─────────────────────────────────────────────
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    padding: "{spacing.xl}"
  card-interactive-hover:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface}"
  card-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-on-surface}"
  # ── Navigation ────────────────────────────────────────
  nav-topbar:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    padding: "{spacing.lg}"
    height: 64px
  nav-sidebar:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface-variant}"
    padding: "{spacing.md}"
    width: 256px
  nav-item:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface-variant}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: "{spacing.md}"
    height: 36px
  nav-item-hover:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface}"
  nav-item-active:
    backgroundColor: "{colors.primary-container}"
    textColor: "{colors.on-primary-container}"
  tab:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface-variant}"
    typography: "{typography.label-md}"
    padding: "{spacing.md}"
    height: 40px
  tab-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
  link:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-strong}"
  nav-sidebar-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-on-surface-variant}"
  nav-item-active-dark:
    backgroundColor: "{colors.dark-primary-container}"
    textColor: "{colors.dark-on-primary-container}"
  link-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-primary-strong}"
  # ── Dashboards ────────────────────────────────────────
  stat-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    padding: "{spacing.xl}"
  stat-value:
    textColor: "{colors.on-surface}"
    typography: "{typography.data-display}"
  stat-label:
    textColor: "{colors.on-surface-variant}"
    typography: "{typography.label-md}"
  stat-delta-positive:
    backgroundColor: "{colors.success-container}"
    textColor: "{colors.on-success-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  stat-delta-negative:
    backgroundColor: "{colors.error-container}"
    textColor: "{colors.on-error-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  dashboard-canvas:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-background}"
    padding: "{spacing.xl}"
  dashboard-canvas-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-on-surface}"
  # ── Tables ────────────────────────────────────────────
  table-header:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface-variant}"
    typography: "{typography.label-sm}"
    padding: "{spacing.md}"
    height: 40px
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-sm}"
    padding: "{spacing.md}"
    height: 48px
  table-row-hover:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface}"
  table-row-selected:
    backgroundColor: "{colors.primary-container}"
    textColor: "{colors.on-primary-container}"
  table-cell-numeric:
    textColor: "{colors.on-surface}"
    typography: "{typography.data-md}"
  table-header-dark:
    backgroundColor: "{colors.dark-surface-container}"
    textColor: "{colors.dark-on-surface-variant}"
  table-row-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-on-surface}"
  table-row-hover-dark:
    backgroundColor: "{colors.dark-surface-container-high}"
    textColor: "{colors.dark-on-surface}"
  # ── Modals & overlays ─────────────────────────────────
  modal:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.xl}"
    padding: "{spacing.xl}"
    width: 480px
  modal-title:
    textColor: "{colors.on-surface}"
    typography: "{typography.headline-sm}"
  modal-scrim:
    backgroundColor: "{colors.scrim}"
  modal-dark:
    backgroundColor: "{colors.dark-surface-container}"
    textColor: "{colors.dark-on-surface}"
  modal-scrim-dark:
    backgroundColor: "{colors.dark-scrim}"
  tooltip:
    backgroundColor: "{colors.inverse-surface}"
    textColor: "{colors.inverse-on-surface}"
    typography: "{typography.caption}"
    rounded: "{rounded.sm}"
    padding: "{spacing.xs}"
  tooltip-accent:
    backgroundColor: "{colors.inverse-surface}"
    textColor: "{colors.inverse-primary}"
  tooltip-dark:
    backgroundColor: "{colors.dark-inverse-surface}"
    textColor: "{colors.dark-inverse-on-surface}"
  tooltip-accent-dark:
    backgroundColor: "{colors.dark-inverse-surface}"
    textColor: "{colors.dark-inverse-primary}"
  toast:
    backgroundColor: "{colors.inverse-surface}"
    textColor: "{colors.inverse-on-surface}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: "{spacing.md}"
  toast-dark:
    backgroundColor: "{colors.dark-inverse-surface}"
    textColor: "{colors.dark-inverse-on-surface}"
  # ── Badges, alerts & studio controls ──────────────────
  badge-neutral:
    backgroundColor: "{colors.surface-container-high}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: "{spacing.sm}"
    height: 24px
  badge-brand:
    backgroundColor: "{colors.primary-container}"
    textColor: "{colors.on-primary-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-success:
    backgroundColor: "{colors.success-container}"
    textColor: "{colors.on-success-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-warning:
    backgroundColor: "{colors.warning-container}"
    textColor: "{colors.on-warning-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-error:
    backgroundColor: "{colors.error-container}"
    textColor: "{colors.on-error-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-info:
    backgroundColor: "{colors.tertiary-container}"
    textColor: "{colors.on-tertiary-container}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  alert-info:
    backgroundColor: "{colors.tertiary-container}"
    textColor: "{colors.on-tertiary-container}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  alert-success:
    backgroundColor: "{colors.success-container}"
    textColor: "{colors.on-success-container}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  alert-warning:
    backgroundColor: "{colors.warning-container}"
    textColor: "{colors.on-warning-container}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  alert-error:
    backgroundColor: "{colors.error-container}"
    textColor: "{colors.on-error-container}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.lg}"
    padding: "{spacing.lg}"
  alert-success-dark:
    backgroundColor: "{colors.dark-success-container}"
    textColor: "{colors.dark-on-success-container}"
  alert-warning-dark:
    backgroundColor: "{colors.dark-warning-container}"
    textColor: "{colors.dark-on-warning-container}"
  alert-error-dark:
    backgroundColor: "{colors.dark-error-container}"
    textColor: "{colors.dark-on-error-container}"
  status-dot-success:
    backgroundColor: "{colors.success}"
    textColor: "{colors.on-success}"
    rounded: "{rounded.full}"
    size: 8px
  status-dot-info:
    backgroundColor: "{colors.tertiary}"
    textColor: "{colors.on-tertiary}"
    rounded: "{rounded.full}"
    size: 8px
  status-dot-success-dark:
    backgroundColor: "{colors.dark-success}"
    textColor: "{colors.dark-on-success}"
  status-dot-info-dark:
    backgroundColor: "{colors.dark-tertiary}"
    textColor: "{colors.dark-on-tertiary}"
  badge-success-dark:
    backgroundColor: "{colors.dark-success-container}"
    textColor: "{colors.dark-on-success-container}"
  badge-warning-dark:
    backgroundColor: "{colors.dark-warning-container}"
    textColor: "{colors.dark-on-warning-container}"
  badge-error-dark:
    backgroundColor: "{colors.dark-error-container}"
    textColor: "{colors.dark-on-error-container}"
  badge-info-dark:
    backgroundColor: "{colors.dark-info-container}"
    textColor: "{colors.dark-on-info-container}"
  segmented-control:
    backgroundColor: "{colors.surface-container}"
    textColor: "{colors.on-surface-variant}"
    rounded: "{rounded.md}"
    padding: "{spacing.2xs}"
  segmented-control-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.sm}"
  segmented-control-dark:
    backgroundColor: "{colors.dark-surface-container}"
    textColor: "{colors.dark-on-surface-variant}"
  segmented-control-active-dark:
    backgroundColor: "{colors.dark-surface-container-high}"
    textColor: "{colors.dark-on-surface}"
  code-block:
    backgroundColor: "{colors.surface-container-low}"
    textColor: "{colors.on-surface}"
    typography: "{typography.code-sm}"
    rounded: "{rounded.md}"
    padding: "{spacing.lg}"
  code-block-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-on-surface}"
  divider:
    backgroundColor: "{colors.outline-variant}"
    height: 1px
  divider-dark:
    backgroundColor: "{colors.dark-outline-variant}"
    height: 1px
  input-border-dark:
    backgroundColor: "{colors.dark-outline}"
    width: 1px
---

# MustangMation Studio (Emberline)

## Overview

**MustangMation Studio** is a local desktop-class web studio for producing short-form educational videos across five stages: topic queueing (144 topics in 12 pillars), fact-checked scripting, 2.5D storyboarding with an AI Critic Gate, 1080×1920 MP4 mastering with measured FFprobe QA, and cross-platform distribution with a 48-hour telemetry feedback loop.

The Studio adapts [UI Neumorphism](https://github.com/AKAspanion/ui-neumorphism) to the existing Emberline components. Pearl grey and graphite surfaces share an upper-left light source. Production actions keep the Ember Orange accent. The [conversion checklist](docs/UI_CHECKLIST.md) maps the screens to their implementation and tests.

- **Dense but breathable.** Default density fits high-density tables (144-topic queue, 48h telemetry, QA audit rows) and multi-scene storyboard forms without visual crowding.
- **Accessible by default.** Every text/background pair meets WCAG 2.2 AA (≥4.5:1). Light and dark themes are equal citizens, respecting `prefers-color-scheme` with a persisted manual override.
- **Strict Media Surface Boundary.** Emberline governs **100% of the Studio Web UI** (`index.html`, `src/index.css`, `src/components/*`). The rendered 9:16 short-form video output (`src/utils/canvasRenderer.ts`, headless FFmpeg masters, and Stage 3 Brand Visual Bible swatches) uses an **isolated video Brand Visual Bible** (`#0E1117`, `#00F5A0`, `#FF4D6D`, `#FFFFFF`) so published TikTok, Shorts, and Reels masters remain visually unaffected by studio light/dark themes.

**Audience:** video producers, editorial reviewers, and solo or small-team creators operating the MustangMation five-stage pipeline and Admin provider console. **Emotional target:** confident, efficient, trustworthy, with a spark of editorial energy.

### How an AI coding agent should apply this system

1. **Tokens are the source of truth.** Use the YAML tokens exactly. Never invent a hex value, font size, radius, or spacing value outside this file. If something is missing, choose the nearest existing token and leave a comment.
2. **Emit tokens as CSS custom properties first**, for example `--color-primary`, `--space-lg`, `--radius-md`, `--font-sans`, `--font-mono`. React and Tailwind v4 components consume CSS variables (`bg-[var(--color-surface)]` or `@theme` aliases), never hard-coded hex values.
3. **Theme by swapping variables, not components.** Light values live on `:root`. Dark values (`dark-*` tokens) override the same variable names under `[data-theme="dark"]` and inside `@media (prefers-color-scheme: dark)` scoped to `:root:not([data-theme="light"])`.
4. **Use component tokens for states.** `button-primary`, `button-primary-hover`, `button-primary-active`, and `button-primary-disabled` represent one component across four states; `-dark` entries specify dark-theme overrides.
5. **One primary action per view.** Never display two Ember Orange buttons on the same screen. Demote secondary actions (including the global TopBar `Prepare episode` button) to `button-secondary` or `button-outline`.
6. **Respect the CSP and Media Boundary.** Production `server.ts` enforces `script-src 'self'` (no inline `<script>` tags in `index.html`). Keep theme initialization in the bundled entrypoint (`src/main.tsx` via `src/utils/theme.ts`), and never leak video-canvas colours (`#00F5A0`, `#FF4D6D`) into Studio UI controls.
7. **Verify accessibility** before shipping: contrast, focus visibility, keyboard paths, and reduced motion. See [Accessibility](#accessibility).

## Colors

Use the same base for the page and raised cards. Reserve stronger tonal changes for status, emphasis and interactive states.

### Brand

- **Ember Orange, `primary` (#FF5C16):** brand accent and sole fill for the single primary CTA per view, checked controls, active switches, and active-topic highlights in the 12×12 matrix. It is a fill colour, not a text colour on light backgrounds.
- **On Primary (#1A0800):** warm near-black ink placed on orange. **White text on `#FF5C16` is only 3.09:1 and fails WCAG AA**, so orange buttons always carry dark ink (6.30:1).
- **Primary Hover (#EE5410) / Primary Active (#D94B0D):** progressively deeper orange on interaction, maintaining ≥4.6:1 contrast with `on-primary`.
- **Primary Strong (#AA3907):** burnt orange for orange *text* on light surfaces — links, ghost buttons, active stage overlines and stage links.
- **Primary Container (#FFE8DC) / On Primary Container (#7A2A05):** soft peach tint for active sidebar stages, selected queue rows, and brand badges (8.25:1).
- **Inverse Primary (#FF8A50):** orange accent on dark inverse surfaces such as tooltips.

### Supporting roles

- **Secondary, Charcoal (#26211E):** solid secondary buttons (`Prepare episode` in TopBar, `Open in Stage 2`, preview `Play`), inverse surfaces, and strong emphasis. `on-secondary` is `#F7F5F3` (14.64:1).
- **Tertiary, Signal Blue (#1D4ED8):** informational states, in-progress pipeline badges, storyboard status indicators, and the second series in charts/timelines. Never used for primary actions.
- **Neutral, Pearl (#EBEDF1):** main studio canvas behind cards (`background`).

### Surfaces and text (light theme)

| Token | Hex | Role |
|:--|:--|:--|
| `background` | `#EBEDF1` | Studio canvas behind cards and panels |
| `surface` | `#EBEDF1` | Cards, inputs, modals, top bar, active segmented pill |
| `surface-container-low` | `#F0F2F6` | Sidebar, table header, hover rows, code blocks |
| `surface-container` | `#E3E7ED` | Hovered nav items, disabled inputs, segmented control track |
| `surface-container-high` | `#D9DEE7` | Neutral badges, disabled buttons, queued matrix cells |
| `on-surface` | `#202631` | Primary text |
| `on-surface-variant` | `#4B5568` | Secondary text, helper copy, labels, icons |
| `on-surface-disabled` | `#565F6F` | Disabled text (kept ≥4.5:1 on purpose) |
| `outline` | `#737C8B` | Input, select, checkbox, and outline-button borders |
| `outline-variant` | `#CDD3DD` | Dividers, card borders, table row separators (decorative) |
| `scrim` | `rgba(20, 16, 12, 0.56)` | Modal and mobile-drawer backdrop |

### Status

| Role | Solid | Container / On-container | Studio usage |
|:--|:--|:--|:--|
| Error | `error` `#B91C1C` on white (6.47:1) | `#FDE8E8` / `#8A1414` | QA hard-check failures, unresolved critic flags, ban-list hits, API/import errors, destructive regenerate CTA |
| Success | `success` `#116B36` on white | `#E3F5EA` / `#0E5A2B` | Passed QA checks, approved critic gate, published topics, eligible monetization gates, applied feedback |
| Warning | none (warning is not a solid fill) | `#FEF3C7` / `#7A3E00` | Sync notices, missing API keys, telemetry-bumped queue tags, pending gates, scripting status |
| Info | `tertiary` `#1D4ED8` on white (6.70:1) | `#E0E8FF` / `#1E3A8A` | Informational notices, storyboard/producing status, in-progress matrix cells |

Warning is deliberately amber/yellow, never orange, so it is never confused with the Ember Orange brand accent. Always pair every status colour with an icon or explicit text label.

### Dark theme

Dark mode uses graphite surfaces and a low-opacity highlight. Follow the system theme until the user selects a preference.

| Light token | Dark token | Dark hex |
|:--|:--|:--|
| `background` | `dark-background` | `#24272E` |
| `surface` | `dark-surface` | `#24272E` |
| `surface-container` | `dark-surface-container` | `#20232A` |
| `surface-container-high` | `dark-surface-container-high` | `#353A44` |
| `on-surface` | `dark-on-surface` | `#F4F5F9` |
| `on-surface-variant` | `dark-on-surface-variant` | `#C2C9D5` |
| `on-surface-disabled` | `dark-on-surface-disabled` | `#A6AFBF` |
| `outline` | `dark-outline` | `#929CAF` |
| `outline-variant` | `dark-outline-variant` | `#404651` |
| `primary` | `dark-primary` | `#FF5C16` (unchanged brand) |
| `primary-hover` | `dark-primary-hover` | `#FF7A3D` (hover *lightens* in dark) |
| `primary-active` | `dark-primary-active` | `#EE5410` |
| `secondary` / `secondary-hover` | `dark-secondary` / `dark-secondary-hover` | `#F3F1EE` / `#D9D4CF`, text `dark-on-secondary` `#1A1816` |
| `tertiary` | `dark-tertiary` | `#8AB4FF` / on `#14213D` |
| primary-strong | dark-primary-strong | #FF915F |
| `primary-container` | `dark-primary-container` | `#4A1C06` / text `#FFD7C2` |
| `error` / `error-hover` | `dark-error` / `dark-error-hover` | `#FF8A8A` / `#FFA3A3`, on `#3A1414` |
| `success` | `dark-success` | `#4ADE80` / on `#0E2A18` |
| `success-container` | `dark-success-container` | `#0E2A18` / text `#4ADE80` |
| `warning-container` | `dark-warning-container` | `#2E2104` / text `#FBBF24` |
| `tertiary-container` | `dark-info-container` | `#14213D` / text `#8AB4FF` |
| `inverse-surface` | `dark-inverse-surface` | `#F3F1EE` / text `#1A1714` |
| `inverse-primary` | `dark-inverse-primary` | `#B83F0A` |
| `scrim` | `dark-scrim` | `rgba(0, 0, 0, 0.64)` |

Ember Orange stays `#FF5C16` in both themes so brand intent reads identically across light and dark sessions.

### 9:16 Video Output Media Surface (Isolated from Studio UI)

Rendered short-form videos (`src/utils/canvasRenderer.ts`, `server/headlessRenderer.ts`) follow MustangMation's **Brand Visual Bible** for 1080×1920 vertical motion graphics:

- **Deep Charcoal (`#0E1117`)** — full-bleed 9:16 video frame canvas
- **Mint Green (`#00F5A0`)** — positive outcomes and primary kinetic highlights inside the video frame
- **Electric Coral (`#FF4D6D`)** — risks and warning stamps inside the video frame
- **Pure White (`#FFFFFF`)** — burned captions (`y 950–1250 px`) and kinetic headlines inside the safe zone (`x 90–990 px`, `y 270–1250 px`)

These four hex values exist **exclusively** inside `<canvas>` frames, exported `.mp4`/`.webm` artifacts, and the four reference swatch chips in Stage 3 (`3A. Brand Visual Bible`). They are **not** Studio UI tokens and must never be used on buttons, navigation, badges, forms, alerts, or text outside the media viewport.

## Typography

Use Bricolage Grotesque for Studio headings, Inter for body text and UI controls, and JetBrains Mono for structured code. The public showcase also uses DM Sans.

Levels are named by **semantic role, not HTML tag**. An `<h3>` inside a card can use `headline-sm` or `title-md`. Pick the role, then the semantic HTML element.

| Token | Family | Size / Line | Weight | Tracking | Studio use |
|:--|:--|:--|:--|:--|:--|
| `display-lg` | Bricolage Grotesque | 48 / 56 | 700 | -0.02em | Empty-state hero (max 1 per page) |
| `headline-display` | Bricolage Grotesque | 40 / 48 | 700 | -0.02em | Sign-in hero / onboarding display |
| `headline-lg` | Bricolage Grotesque | 32 / 40 | 700 | -0.015em | Stage page titles, Admin title |
| `headline-md` | Bricolage Grotesque | 24 / 32 | 600 | -0.01em | Sign-in form heading, major section titles |
| `headline-sm` | Bricolage Grotesque | 20 / 28 | 600 | -0.005em | Card headers, modal titles, empty-state titles |
| `title-md` | Inter | 16 / 24 | 600 | 0 | Sub-section headers, platform cards, scene titles |
| `body-lg` | Inter | 18 / 28 | 400 | 0 | Lead descriptions, long-form reading |
| `body-md` | Inter | 16 / 24 | 400 | 0 | Default body copy and standard input values |
| `body-sm` | Inter | 14 / 20 | 400 | 0 | Table cells, storyboard descriptions, dense UI copy |
| `label-lg` | Inter | 16 / 24 | 600 | 0 | Large CTA buttons |
| `label-md` | Inter | 14 / 20 | 600 | 0 | Default buttons, form labels, nav items, tabs |
| `label-sm` | Inter | 12 / 16 | 600 | 0.02em | Badges, table headers, sidebar group headers, overlines |
| `caption` | Inter | 12 / 16 | 400 | 0 | Helper text, subtitles, timestamps, metadata |
| `data-md` | Inter (`tnum`, `cv11`) | 14 / 20 | 500 | 0 | Topic codes (`#013`), timecodes (`0:00–0:03`), QA measurements, telemetry cells |
| `data-display` | Inter (`tnum`) | 32 / 40 | 700 | -0.02em | Stage 2 research stat values and KPI callouts |
| `code-sm` | JetBrains Mono | 12 / 20 | 400 | 0 | Stage 1 JSON seed, Stage 4 manifest JSON, Playbook system prompt & MCP config, Admin model IDs & revealed keys |

Rules:
- Use only weights **400, 500, 600, and 700**.
- Every line-height is a multiple of 4px so all baselines align with the spacing grid.
- All tabular numbers, topic IDs, timestamps, WPM estimates, QA metrics, and telemetry figures use Inter `data-md` or `data-display` (`font-feature-settings: 'tnum' 1, 'cv11' 1`) rather than monospace.
- Restrict `code-sm` (`JetBrains Mono`) strictly to `<pre>` JSON/code blocks, inline code identifiers (`POST /api/mcp`), Gemini model IDs, and revealed API keys.
- Uppercase is allowed only on `label-sm` (table headers, sidebar section headers, stage overlines), always with `+0.02em` tracking.
- Body text line length: 60–80 characters (`max-width: 72ch`).
- Implement sizes in `rem` (`16px = 1rem`) so user browser scaling works cleanly.
- *Video preview note:* `Bricolage Grotesque` and `DM Sans` may remain loaded only for `<canvas>` preview parity inside `canvasRenderer.ts` and must never be referenced in Studio UI CSS.

## Layout

### Spacing scale

The studio runs on a **4px base unit with a 2px micro-step**. Small steps (`2`–`8px`) govern internal control alignment; larger steps (`12`–`64px`) govern card, section, and page composition.

| Token | Value | Typical studio use |
|:--|:--|:--|
| `3xs` | 2px | Hairline offsets, focus offset, icon nudge |
| `2xs` | 4px | Gap inside badges, label-to-input gap, segmented-control padding |
| `xs` | 6px | Tooltip padding, compact badge/chip gaps, 12×12 matrix cell gap |
| `sm` | 8px | Gap between inline buttons, icon-to-label gap, badge horizontal padding |
| `md` | 12px | Input/cell padding, sidebar padding, nav item padding |
| `lg` | 16px | Button horizontal padding, form field gap, alert padding, mobile margin |
| `xl` | 24px | Card/modal padding, grid gutter, workstation column gap |
| `2xl` | 32px | Stage vertical section spacing, desktop page margin |
| `3xl` | 48px | Major empty-state padding, large section breaks |
| `4xl` | 64px | Top bar height, page-level rhythm |

Never use off-scale values (`10px`, `14px`, `20px` paddings).

### Grid and breakpoints

- **12-column fluid grid** (`columns: 12`), `gutter` `24px`, max content width `container-max` `1280px`, centred inside `<main>`.
- **Page margins:** `margin-mobile` `16px` below `640px`; `24px` from `640px` to `1023px`; `margin-desktop` `32px` from `1024px` up.
- **Breakpoints:** `sm` 640px · `md` 768px · `lg` 1024px · `xl` 1280px · `2xl` 1536px.
- **Studio App Shell:**
  - `64px` sticky top bar (`nav-topbar`) holding mobile menu trigger (`<1024px`), pipeline breadcrumb + active topic context (left), and autopilot progress badge, theme switcher (Light/Dark), `Admin` button, `Prepare episode` action, and `Sign out` button (right).
  - `256px` fixed-width sticky sidebar (`nav-sidebar`) from `1024px` up containing the MustangMation brand lockup, Active Production summary, Five-Stage Pipeline nav (`01`–`05`), Library & Performance nav (`Video Catalogue` with generated-episode count), Reference & Governance nav (`Playbook & QA Rules`), and Workspace Export/Import actions. Below `1024px`, collapses into a slide-over drawer with `modal-scrim`.
- **Stage Workstations:**
  - *Stage 1 (The List):* 7/5 split for the 12×12 Pillar Matrix and JSON Seed card above a full-width filter bar and 144-topic queue table.
  - *Stage 2 (Script Writer):* 4-up stat cards (`repeat(auto-fill, minmax(220px, 1fr))`), 7/5 research brief + pearls card, 3-column hook variant cards, proportional beat timeline bar, and stacked beat editor rows.
  - *Stage 3 (AI Animator):* Brand Visual Bible strip, Critic Gate status/flags card, and stacked scene cards (`152×270` 9:16 thumbnail left, structured fields right).
  - *Stage 4 (Video Producer):* 5/7 split with the sticky 9:16 live preview monitor and transport controls left, and Audio/TTS, Automated QA Gate, and Output Manifest/FFprobe cards right.
  - *Stage 5 (Publisher & Monitor):* 4-column monetization readiness stat cards, 2×2 platform metadata cards, full-width 48h telemetry table, and Feedback Loop action list.
  - *Video Catalogue:* 4-column rollup KPI cards, 4-column cross-platform performance & monetization panel (with editable Account Metrics modal), Pillar & Format comparison charts (with accessible data-table alternative), filter/sort/source/view toolbar, external video upload modal (`UploadVideoModal`), and generated-content cards (with isolated 9:16 thumbnails or uploaded video posters, inline 48h telemetry editing, MP4 preview modal, and per-platform analytics tables) or comparison table.
  - *Admin Panel:* Full-page focused view (`max-w-[1280px]`) with Back/Sign-out bar and a 7/5 split for Production Providers and API Keys.
  - *Sign-In:* Centred 2-column split card (`max-w-[880px]`) with brand emblem panel and single-column login form.
- **Forms:** single column inside modals and login (`max-w-[560px]`), `16px` between fields, `32px` between groups.
- **Touch targets:** minimum `40×40px` for pointer UIs (`44×44px` on touch). Compact `32px` table action buttons keep comfortable spacing and clear hit areas.

## Elevation & Depth

Use the shared shadow properties in src/index.css. Each card casts a soft shadow down and right with a matching upper-left highlight. Leave room around controls for shadows and focus rings.

| Property | Use |
| --- | --- |
| --shadow-1 | Cards and panels |
| --shadow-2 | Hovered cards and media frames |
| --shadow-3 | Menus, dialogs and toasts |
| --raised | Buttons, shortcuts and filter chips |
| --recessed | Inputs, active navigation and pressed controls |
| --groove | Progress tracks, nested panels and compact wells |

Use a label, icon, outline or native selection indicator alongside depth. Keep table rows flat. Use forced-colors outlines when shadows disappear.

### Borders

| Use | Width | Colour |
|:--|:--|:--|
| Card, divider, table row separator, top bar bottom, sidebar right | 1px | `outline-variant` / `dark-outline-variant` |
| Input, select, textarea, checkbox, radio, outline button | 1px | `outline` / `dark-outline` |
| Input hover | 1px | `on-surface-variant` / `dark-on-surface-variant` |
| Input focus | 1px border `primary-strong` (`dark-primary` in dark) + focus ring | see focus ring |
| Input error | 1px | `error` / `dark-error` |
| Selected card (hook variant, API credential tile) / active tab indicator | 2px | `primary` |

### Focus ring

All interactive controls share a single consistent focus indicator shown on `:focus-visible` only:

- **Light:** `outline: 2px solid #B83F0A; outline-offset: 2px;` (`primary-strong`, 5.59:1 against white).
- **Dark:** `outline: 2px solid #FF5C16; outline-offset: 2px;` (`dark-primary`, ≥4.7:1 on all dark surfaces).

Never suppress focus outlines without applying this exact system ring.

### Motion

Motion is functional and brief: `120ms` for hover/press colour transitions, `200ms` for popovers and menus, `240ms` for modals and the mobile drawer, using `cubic-bezier(0.2, 0, 0, 1)`. Animate only `opacity`, `transform`, `background-color`, `border-color`, and `box-shadow`. Under `prefers-reduced-motion: reduce`, disable transforms and cap opacity fades at `≤120ms`.

## Shapes

The shape language is **softly geometric**: consistent, tight radii that feel precise for an engineering and media production tool.

| Token | Value | Applies to |
|:--|:--|:--|
| `none` | 0px | Tables, full-bleed dividers, top bar, sidebar |
| `xs` | 2px | Inline code spans, progress bar fills, matrix micro-bars |
| `sm` | 7px | Checkboxes, tooltips, active segmented-control pills, 12×12 matrix cells |
| `md` | 12px | **Buttons, inputs, selects, textareas, nav items, icon buttons, segmented tracks, code blocks** (default control radius) |
| `lg` | 16px | **Alerts, storyboard scene cards, inline panels** |
| `xl` | 20px | Cards, stat cards, modals, mobile drawer, 9:16 video preview frame, sign-in shell |
| `2xl` | 24px | Brand emblem showcase block on Sign-In |
| `full` | 9999px | Status badges, QA/readiness pills, switches, radio buttons, status dots |

Use smaller radii on controls inside cards. Keep marks and full-bleed media independent of the surrounding controls.

Icons: Lucide 1.5px–2px stroke outline icons on a 24px grid, rendered at `16px` (`w-4 h-4`) in buttons/tables and `18px–20px` in navigation/headers, coloured with `currentColor`.

## Components

Every component below maps to YAML front-matter tokens. States that tokens cannot express (borders, focus rings, elevation, keyboard rules) are defined here.

### Buttons

| Variant | Tokens | MustangMation usage |
|:--|:--|:--|
| Primary | `button-primary` (+ `-hover`, `-active`, `-disabled`, `-dark`) | **Strictly one per view** — the single highest-priority next step |
| Secondary | `button-secondary` (+ `-hover`, `-dark`, `-hover-dark`) | Strong non-primary actions (`Prepare episode` in TopBar, `Open in Stage 2`, preview `Play`, `Save key` in Admin) |
| Outline | `button-outline` (+ `-hover`, `-dark`) | Default actions (`Admin`, `Add Topic`, `Regenerate`, `Export WebM`, `Manifest JSON`, `Cancel`, `Export/Import JSON`); `1px` `outline` border |
| Ghost | `button-ghost` (+ `-hover`, `-hover-dark`) | Inline low-emphasis actions (`Copy`, `+ Log Post`, `Dismiss`); transparent resting fill |
| Destructive | `button-destructive` (+ `-hover`, `-dark`, `-hover-dark`) | High-impact recovery/removal (`Auto-Regenerate Failed Run`, `Remove saved key`) |
| Icon | `icon-button` | Icon-only actions (theme toggle, mobile menu, promote topic, close modal, restart preview); **must** carry `aria-label` and `title` |

**One Primary Action per Studio View:**
- **Sign-In:** `Sign in`
- **Stage 1 (The List):** `Pull Next Seed` (or `Add to Top of Queue` inside the Add Topic modal)
- **Stage 2 (Script Writer):** `Generate Stage 2 Brief & Script` when empty; `Handoff to Stage 3 Animator` once compiled
- **Stage 3 (AI Animator):** `Compile Storyboard` when empty; `Run AI Critic & Refine` while unapproved; `Open Stage 4 Producer` once approved
- **Stage 4 (Video Producer):** `Master MP4 (FFmpeg)` until file QA passes; `Proceed to Stage 5 Publish` once ready to publish
- **Stage 5 (Publisher & Monitor):** `Generate Stage 5 Package` when empty; `Mark Published` when unpublished; `Apply All Feedback Actions` once published with pending feedback
- **Video Catalogue:** `Produce next seed` (or `Open topic queue`)
- **Playbook & QA Rules:** `Add` (new negative-prompt term)
- **Admin:** `Save providers`

- **Sizes:** `button-sm` `32px` (table/inline row actions) · default `40px` · `button-lg` `48px` (sign-in submit). Icon gap is `sm` (`8px`).
- **States:** Hover transitions in `120ms`; active applies `-active` fill + `translateY(1px)` (disabled under reduced motion); disabled uses `button-primary-disabled` tokens with `cursor: not-allowed`; loading keeps button width, shows a `16px` spinner, and sets `aria-busy="true"`.
- Labels use sentence-case verbs ("Pull next seed", "Save providers"), never ALL CAPS.

### Forms

- **Text input / select / textarea:** `input` tokens (`40px` height; textarea min `80px`/`96px`), `12px` horizontal padding, `1px` `outline` border, `md` (`12px`) radius, `body-md` or `body-sm` dense editor text, placeholder in `on-surface-variant`.
- **Anatomy:** `input-label` above field (`4px` gap) → field → `input-helper` or `input-error-message` below (`4px` gap). Never rely on placeholder text as the sole label.
- **States:** Hover border `on-surface-variant`; Focus border `primary-strong` (`dark-primary`) + system focus ring; Error `1px` `error` border + `role="alert"` message linked with `aria-describedby` and `aria-invalid="true"`; Disabled `input-disabled`; Read-only `surface-container-low` fill.
- **Checkbox / Switch / Range:** Checkboxes (`18px`, `sm` radius) and range timeline scrubbers use `accent-color: var(--color-primary)`.
- **Segmented Controls:** `segmented-control` track (`surface-container`, `md` radius, `4px` padding) with active option styled via `segmented-control-active` (`surface`, `sm` radius, level-1 shadow) for Stage 1 status filter, Stage 2 format switcher, and Stage 4 overlay switcher.

### Cards

- Cards use the surface fill, a 20px radius and level 1 elevation. Nested panels use a shallow inset.
- **Anatomy:** Header (`headline-sm` or `title-md` + optional `caption`/`body-sm` subtitle + right-aligned actions) → body → optional footer separated by a `1px` `divider`.
- **Interactive cards** (Stage 2 Hook Variants, Admin API Credential tiles): hover transitions to `card-interactive-hover` + level-2 elevation; selected state displays a `2px` `primary` border and `primary-container` subtle header/badge highlight.

### Navigation

- **Top bar (`nav-topbar`):** `64px` tall, `surface` background, `1px` bottom `outline-variant` border, sticky `z-30`. Left: mobile menu toggle + Pipeline breadcrumb + `#topicCode` (`data-md`) and active topic title. Right: autopilot status badge (when active), Light/Dark theme switch (`icon-button`), `Admin` (`button-outline`), `Prepare episode` (`button-secondary`), and `Sign out` (`button-outline`, separated by a hairline divider at the far right).
- **Sidebar (`nav-sidebar`):** `256px` wide, `surface-container-low` (dark: `dark-background`), `1px` right `outline-variant` border. Group headers use `label-sm` uppercase (`+0.02em`). Active stage uses `nav-item-active` (`primary-container` + `on-primary-container`) with `aria-current="page"`. Completed stages display a subtle `badge-success` (`Ready`) pill.
- **Links:** `link` (`primary-strong` light / `dark-primary` dark), underlined in prose and on hover.
- **Breadcrumbs:** `body-sm` in `on-surface-variant`, `/` separators, current stage in `on-surface` (`label-md`).

### Dashboards & Studio Monitors

- **Canvas:** `dashboard-canvas` (`background` `#F7F5F3` / `dark-background` `#121110`).
- **Stat cards (`stat-card`):** Stage 2 Research Synthesis stats (`stat-value` `data-display`, `stat-label` `body-sm`) and Stage 5 Monetization Readiness gates (`title-md` platform + status badge + `data-md` threshold counters).
- **Pillar Coverage & Filter Strip (Stage 1):** Compact wrapping strip of clickable pillar pills (`All` + one pill per visible pillar with `P{code}`, truncated pillar name, `published/total` tabular counter, and a `2px` bottom progress bar using `success` for published and `tertiary` for in-progress). Clicking any pill filters the queue directly; active selection uses `primary-container` + `on-primary-container`.
- **Proportional Beat Timeline (Stage 2):** Segmented horizontal bar (`28px` tall, `md` radius, `2px` gaps) cycling exclusively through WCAG-verified Emberline token pairs: `primary`/`on-primary`, `tertiary`/`on-tertiary`, `secondary`/`on-secondary`, `success`/`on-success`, `primary-container`/`on-primary-container`, `tertiary-container`/`on-tertiary-container`, `warning-container`/`on-warning-container`.
- **9:16 Video Preview Monitor (Stage 4) & Storyboard Thumbnails (Stage 3):** The `<canvas>` itself always sits inside a dedicated dark-framed media bezel (`xl` radius, `1px` `outline-variant` border, level-3 shadow in light mode) so the `#0E1117` video output reads cleanly in both light and dark themes without affecting surrounding Emberline controls.
- **Empty & loading states:** Centred inside a `card` with `32px`/`48px` padding, `headline-sm` heading, `body-sm` explanation (`max-w-[56ch]`), and at most one primary action (or `primary`-tinted spinner during generation).

### Tables

- **Stage 1 Queue Table & Stage 5 48h Telemetry Table:** Wrapped inside a `card` (`overflow-x-auto`).
- **Header:** `table-header`, `40px` height, `label-sm` uppercase with `+0.02em` tracking, `surface-container-low` (dark: `dark-surface-container`), `1px` `outline-variant` bottom border.
- **Rows:** `table-row`, `48px` min height, `body-sm`, `1px` `outline-variant` bottom border, no zebra striping. Hover uses `table-row-hover`. Active topic row uses `table-row-selected` (`primary-container` / `on-primary-container` or subtle `2px` left `primary` accent + `primary-container` tint).
- **Numeric cells:** `table-cell-numeric` (`data-md`, tabular figures), right-aligned for telemetry columns and queue priority; text left-aligned; statuses rendered as pills (`badge-*`).

### Modals

- **Modals & Drawers (`Stage1TopicList` Add Topic, `MonetizationProfileModal`, `UploadVideoModal`, `VideoCatalogue` MP4 Preview, `TopBar` Active-Work Sign-Out Confirmation, `Sidebar` Mobile Drawer):** `modal` (`440px`–`560px` wide, `max-w-[calc(100vw-32px)]`, `xl` `20px` radius, `24px` padding, level-3 elevation; dark: `modal-dark`).
- **Backdrop:** `modal-scrim` / `modal-scrim-dark`.
- **Anatomy:** `modal-title` (`headline-sm`) + close `icon-button` → single-column or grouped form (`16px` gaps) → right-aligned footer with `8px` gap (`Cancel` `button-outline` left, primary/destructive action right).
- **Behaviour:** `role="dialog"` (or `role="alertdialog"` for destructive confirmation), `aria-modal="true"`, `aria-labelledby`, managed via the shared `useFocusTrap` hook (`src/utils/useFocusTrap.ts`): moves focus into the dialog on open, traps `Tab`/`Shift+Tab` cyclically, dismisses on `Esc`, locks body scroll, and restores focus to the triggering control on close.

### Feedback, Overlays & Code Blocks

- **Badges:** `badge-neutral`, `badge-brand`, `badge-success`, `badge-warning`, `badge-error`, `badge-info` (and `-dark` counterparts): `24px` height, `full` radius, `label-sm`, `8px` horizontal padding, optional `8px` status dot. Used for Topic statuses (`Queued`, `Scripting`, `Storyboard`, `Producing`, `Published`), Critic Gate status, QA Gate pass/block counts, Monetization gates, and Sample/Bumped indicators.
- **Inline Alerts & Banners:** `alert-info`, `alert-success`, `alert-warning`, `alert-error` (`lg` radius, `16px` padding, leading icon, `body-sm`). Used for server sync notices (`role="status"`), workspace import errors (`role="alert"`), stage generation errors (`role="alert"`), and Stage 4 export status notes.
- **Toasts (`ToastRegion.tsx` / `toast.ts`):** `toast` / `toast-dark` (`inverse-surface` + `inverse-on-surface`, `body-sm`, `lg` radius, `12px 16px` padding, level-3 elevation), bottom-right, auto-dismisses after `5s` (never auto-dismisses errors), pauses on hover/focus. Triggered on copy, CSV/JSON export, feedback application, topic creation, and account-metric saves.
- **Code / JSON Blocks (`code-block` / `code-block-dark`):** `surface-container-low` (dark: `dark-background`), `1px` `outline-variant` border, `md` (`12px`) radius, `16px` padding, `code-sm` (`JetBrains Mono` `12px/20px`). Used exclusively for Stage 4 Output Manifest and Playbook System Prompt / Docker / MCP snippets.
- **Dividers:** `divider` / `divider-dark` (`1px`).

## Accessibility

- Target 4.5:1 text contrast and 3:1 for essential control boundaries. Test disabled, selected and hover states in both themes.

- **Never put white text on `#FF5C16`** (3.09:1). Never use `#FF5C16` as text on light backgrounds; use `primary-strong` (`#AA3907`).
- **Colour is never the only signal:** QA checks pair pass/fail icons + measured text; status badges carry explicit labels; matrix legend names every state; monetization badges state `Eligible` / `Below gate` / `Cleared`.
- **Keyboard:** Every control is reachable by Tab in visual order and activatable via Enter/Space. A **"Skip to main content"** link is the first focusable element in the studio shell.
- **Focus:** Always visible via `:focus-visible` with the system focus ring (`primary-strong` light / `dark-primary` dark); never suppressed.
- **Semantics:** Native HTML controls (`<button>`, `<a>`, `<input>`, `<select>`, `<textarea>`, `<table>`, `<fieldset>`, `<legend>`, `<details>`), `role="alert"` for errors, `role="status"` for non-blocking notices, `aria-current="page"` on active nav, and `aria-label` on every icon-only control.
- **Theme preference:** Follows `prefers-color-scheme` by default, allows one-click Light/Dark override in the TopBar (and Login/Admin), persists choice in `localStorage`, and initializes in `src/main.tsx` to stay compliant with production `script-src 'self'` CSP.
- **Reduced motion & forced colors:** Honours `prefers-reduced-motion: reduce` and `forced-colors: active` (keeps borders visible when shadows drop).
- **Text scaling:** Layouts survive 200% zoom and 320px–390px mobile reflow without horizontal page scroll (wide tables scroll inside their card container).

## Do's and Don'ts

### Do

- Do use Ember Orange (`primary` `#FF5C16`) for **at most one** primary action per view and for active-selection emphasis.
- Do put `on-primary` (`#1A0800`) ink on every Ember Orange fill.
- Do use `primary-strong` (`#AA3907`) for orange text, links, and focus rings on light surfaces, and `dark-primary` (`#FF5C16`) on dark surfaces.
- Do keep all Studio UI surfaces, controls, and status states on the YAML token set via CSS custom properties so Light and Dark themes switch seamlessly without component forks.
- Do use Inter `data-md` / `data-display` (tabular numerals) for topic codes (`#013`), timecodes, WPM, QA metrics, and telemetry cells.
- Do restrict `JetBrains Mono` (`code-sm`) strictly to JSON seeds, manifests, system prompt blocks, Docker/MCP snippets, model IDs, and revealed keys.
- Do keep the 9:16 video Brand Visual Bible (`#0E1117`, `#00F5A0`, `#FF4D6D`, `#FFFFFF`) strictly isolated to `<canvas>` renders, exported media, and Stage 3 reference swatches.
- Do keep all spacing on the `2/4/6/8/12/16/24/32/48/64` scale and all radii on `none/xs/sm/md/lg/xl/2xl/full`.
- Do provide hover, active, `:focus-visible`, disabled, loading, and error states on interactive controls.

### Don't

- Don't put white text on `#FF5C16` (3.09:1 fails WCAG AA).
- Don't leak video Brand Visual Bible mint (`#00F5A0`) or coral (`#FF4D6D`) into Studio UI chrome, buttons, badges, or borders.
- Don't place two Ember Orange primary buttons on the same screen; demote secondary actions (including TopBar `Prepare episode`) to `button-secondary` or `button-outline`.
- Don't use Ember Orange for warnings or errors; warning is amber (`warning-container`), error is red (`error`).
- Don't add raw hex literals (`#0E1117`, `#141923`, `bg-slate-*`, `text-white`) to Studio UI components outside the isolated video preview canvas.
- Don't add inline `<script>` tags to `index.html` (blocked by production `script-src 'self'` CSP).
- Don't use off-scale spacing (`10px`, `14px`, `20px`) or mix pill buttons next to `6px` controls.
- Don't remove `:focus-visible` outlines or use placeholder text as a field label.

### Vendored widgets (AI Canvas Andromeda bridge)

Some data-heavy widgets come from the MIT-licensed AI Canvas catalogue and are vendored under `src/components/aicanvas/`:
- Andromeda: TrendChart, Gauge, Waveform, DataTable, DateRangePicker, SegmentedControl, Tooltip, IconButton, CornerMarkers.
- Standalone: upload-progress, delete-button, expanding-tabs.

They stay inside Emberline:

- **One design system.** Every `--andromeda-*` / `--andromeda-theme-*` variable is mapped onto an Emberline token in `src/index.css`, for example accent → `--color-primary*` and red → `--color-error*`. Vendored widgets must never define raw colours. A new widget gets its bridge variables first.
- **Dark mode.** Andromeda components use Tailwind `dark:` variants. `@custom-variant dark (&:where(.dark, .dark *))` together with `applyThemeToDocument` in `src/utils/theme.ts` keeps the `.dark` class in step with `[data-theme]` and the OS preference.
- **Motion.** The app root is wrapped in `<MotionConfig reducedMotion="user">`, so framer-motion animations respect `prefers-reduced-motion`.
- **Icons.** The line icons in `src/components/icons/` are used only inside vendored widgets. Studio chrome uses `lucide-react`.
- **Rejected.** Glass components (dark-only), 3D/WebGL/physics widgets, novelty toggles, and a wholesale Andromeda or Andromeda Pro theme swap. The reasons are in `.planning/quick/261220-emb-emberline-ux-waves-0-4/261220-emb-SOURCE-PLAN.md` §5.
- **Premium "AI Agent UI" patterns** are Emberline-native React components: citations, critic diffs, the publish checkpoint and the task queue. They are not purchased.

## Agent Implementation Guide

Tokens are exposed in `src/index.css` as CSS custom properties and Tailwind CSS v4 `@theme` variables, with CSP-safe theme persistence in `src/utils/theme.ts` initialized in `src/main.tsx`. You can also export tokens with `npx @google/design.md export --format css-tailwind DESIGN.md`.

Use the declarations directly from [src/index.css](src/index.css) to keep theme values and depth in sync.

Checklist before an agent considers a screen done:

1. Every Studio UI colour, size, radius, and spacing value maps to a token in this file (no video-bible `#00F5A0`/`#FF4D6D` outside `<canvas>` and Stage 3 swatches).
2. At most one `button-primary` (`#FF5C16` with `#1A0800` ink) is visible per view.
3. The screen renders cleanly and meets WCAG 2.2 AA in both Light and Dark themes.
4. All interactive elements show hover, `:focus-visible`, and disabled states; async actions show loading states.
5. Every stage can be navigated by keyboard alone, including the Skip-to-content link and modal focus management.
6. `npx @google/design.md lint DESIGN.md` reports no errors after any edit to this file.
