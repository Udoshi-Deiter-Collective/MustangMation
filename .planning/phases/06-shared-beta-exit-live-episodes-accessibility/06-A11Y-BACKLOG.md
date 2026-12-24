# Phase 6 accessibility backlog

Reported-only findings (D-16). Critical-path serious and critical findings are fixed in 06-09, not listed here.
Orca (06-14) and usability (06-17) findings append to this table later.

Source of the axe rows: `e2e/a11y-axe.spec.ts` (gating, critical path, light and dark, 1280 and 390 px) and
`e2e/a11y-offpath.spec.ts` (report mode, light theme, 1280 px), WCAG 2.0/2.1 A and AA tags, axe-core 4.x via
`@axe-core/playwright` 4.14.1, scanned 2026-12-19 on the 06-09 branch.

| ID | Surface | Theme/viewport | Rule | Impact | Targets (first) | Critical path? | D-16 disposition | Source (axe/Orca/usability) |
|----|---------|----------------|------|--------|-----------------|----------------|------------------|-----------------------------|
| A11Y-B01 | Onboarding modal (first run) | light / 1280 | scrollable-region-focusable | serious | `.sm\:py-5` (modal scroll container) | No | backlog (serious); keyboard users can still reach every control in the modal, Escape and the close button work | axe |
| A11Y-B02 | Admin > Pillars and Topics, tab segmented buttons | light / 1280 | color-contrast | serious | `.ember-segmented-btn:nth-child(2) > .opacity-75.ember-data` (count in the inactive tab label; same `opacity-75` pattern fixed in the Sidebar) | No | backlog (serious); the label itself stays readable, only the count is low contrast | axe |

## Surfaces scanned with no findings

Each surface below was scanned in report mode and produced no violations for the tags above.

| Surface | Result |
|---------|--------|
| Upload video modal | No findings |
| Video Catalogue | No findings |
| Admin: Overview & Routing | No findings |
| Admin: AI & Media Services | No findings |
| Admin: Publishing Platforms | No findings |
| Admin: Studio & Automation | No findings |
| Admin: Users & access | No findings |
| Admin: Invite someone dialog | No findings |
| Account page, MCP tokens section, Create token dialog | No findings |

## Critical path

All 19 scan points in both themes (plus the 390 px Stage 4 and sign-in scans) report no serious, critical, moderate or
minor findings after the 06-09 fixes. The waiver list (`e2e/support/axe-waivers.ts`) is empty.

Note: axe cannot judge everything (focus order, meaningful names, motion). Those stay with the manual Orca pass (06-14).
