---
version: 1
name: Verio
description: A desktop workspace for advertising stills, animation, video production and distribution.
colors:
  light:
    page: "#f8f8f8"
    panel: "#ffffff"
    ink: "#16161b"
    action: "#ff7748"
    link: "#9f340e"
  dark:
    page: "#101012"
    panel: "#1b1b1f"
    ink: "#faf9f7"
    action: "#ff794a"
    link: "#ff895d"
  action-ink: "#231309"
typography:
  heading: Bricolage Grotesque
  body: DM Sans
  code: JetBrains Mono
---

# Verio design guide

A creator should recognize the product in a thumbnail, understand the next decision and find the actual file that will be sent. Let photography take up the most space. Keep interface text short and specific.

## Identity

Use the folded Tangerine V and the outlined wordmark from [the brand kit](docs/BRAND.md). The full logo is 30 px high in the desktop navigation. When the navigation collapses, show the square mark. Use the light or dark artwork that corresponds to the panel behind it.

[verio.css](src/brand/verio.css) owns the two palettes, fonts and logo states. [index.css](src/index.css) imports the campaign primitives, identity and production styles, in that order. Production controls and the existing Andromeda widgets use mapped variables so the same theme covers the whole application. The YAML above is a reference. Change the CSS first.

| Use | Light | Dark | CSS |
| --- | --- | --- | --- |
| Page | #F8F8F8 | #101012 | `--v-bg` |
| Navigation | #F1F1F1 | #161618 | `--v-sidebar` |
| Panel | #FFFFFF | #1B1B1F | `--v-panel` |
| Inset surface | #EAEAEA | #232327 | `--v-surface` |
| Primary text | #16161B | #FAF9F7 | `--v-on` |
| Body | #404046 | #D1D0D4 | `--v-body` |
| Secondary text | #5C5C64 | #A3A3AC | `--v-muted` |
| Selected background | #FFE6DB | #39261F | `--v-tint` |
| Link, selected label and focus | #9F340E | #FF895D | `--v-link` |
| Main action | #FF7748 | #FF794A | `--v-accent` |
| Main action label | #231309 | #231309 | `--v-action-ink` |
| Success | #05674A | #7EDDB9 | `--v-good` |
| Error | #A42028 | #FF9C99 | `--v-alert` |

Use DM Sans at 14 px with a 1.45 line height for the main workspace, 13 px for the inspector and 16 px in the brief composer. Bricolage Grotesque gives page and modal headings their tighter spacing. Prefer tabular numerals for costs, time, duration and metrics. Reserve JetBrains Mono for code, literal identifiers and structured data. Self-host the fonts under `public/fonts` and keep their license files.

## Desktop layout

The minimum desktop width is 1024 px. Test a 1024 × 768 laptop, a 1440 × 900 screen and a wide monitor. The editor and production workstations retain all columns at the laptop width. Portrait placements and mobile display inventory are output formats.

| Surface | Primary decision | Layout |
| --- | --- | --- |
| [Create](docs/screenshots/12-create.png) | What are we advertising? | Center the dark brief composer over the landscape. Place the media picker, type and size alongside the brief. The rest of the page belongs to designs and real projects. |
| [Templates](docs/screenshots/13-templates.png) | Which direction suits this offer? | Show the ad itself, keep the industry and type filters visible and carry entered details into the selected layout. |
| [Campaign editor](docs/screenshots/14-editor.png) | What changes in this version? | Keep the title, save state, undo and output actions in the top bar. Use the 78 px tool rail, an inspector that scales from 330 to 400 px with the viewport and a flexible canvas. Put the scene strip and transport directly underneath the creative. |
| [Storyboard](docs/screenshots/05-stage3-animator.png) | Does each shot make the intended point? | Keep playback separate from editable scene details. Show missing pictures, visual checks and approval status before proceeding. |
| [Video producer](docs/screenshots/06-stage4-video-producer.png) | Which pictures and voice should be rendered? | Keep controls in a scrollable monitor rail alongside production settings. Open completed work on the actual master. Let the user switch back to the measured preview. |
| [Publisher](docs/screenshots/07-stage5-publisher-monitor.png) | What will appear where and when? | Keep the video and download available beside the destination controls. Show visibility, caption, time, blockers and receipt for each channel. |

Use a 225 px default campaign sidebar, 74 px collapsed, 205 px on compact desktops and 248 px on large screens. The working content has an upper width limit of 1790 px. Keep long inspector panels, source tables and cue lists independently scrollable. Avoid horizontal scrolling inside a tool. In the production workspace, preserve the sticky action bar and leave room above it for controls and keyboard focus.

## Interaction

- Give the primary action a specific verb and object. Tangerine draws attention to the next step. Smaller text links use the higher-contrast link color. Use a visible pressed state for selected tools, tabs, keyframes and monitor sources.
- Label every input including sliders, expose its current value, and supply keyboard equivalents to drag, reorder and position controls. Icon buttons have an accessible name and a tooltip. The command palette uses Control or Command with K, arrow keys, Enter and Escape.
- Keep edits local while a dialog is open if Cancel is offered. Move focus into the native dialog, restore it to the opener when dismissed and confirm discard where work could be lost. Let an interrupted render or upload explain the recovery path.
- Distinguish draft, saving, saved, conflict, approved and outdated states. Confirm which revision received approval. A successful download and a successful post have different evidence.
- Show transient success messages briefly. Leave errors available with actionable copy and a reference when one exists. Pause automatic dismissal while hovered or focused.
- Keep background animation optional, respect reduced motion and avoid autoplay with sound. In forced colors, preserve selection and keyboard focus using outlines. Give validation messages text and a visible target.
- Reuse the production data table, waveform, date picker, charts and gauges. Preserve series names and patterns alongside color. Supply a text value for any graphic conveying a status or a measurement.

## The customer's creative

1. A brand kit supplies the ad colors, artwork, voice, protected wording and logo. The interface theme never recolors the canvas. New customer ads opt in to a Verio emblem. Keep explicit settings for existing projects.
2. Use [the campaign painter](src/campaign/paint.ts) for placement-specific positioning, stills, animation, proof sheets and video. Resolve the active product pose and background crop for the current placement. Draw the product from the selected asset. Keep text, disclosure, action and logo separate.
3. Use the [shared compositor](src/video/compositor) for advanced 9:16 previews and masters. The default graphic style uses deep charcoal, mint, coral and white inside the frame. Keep these independent of the controls. The monitor's alignment guides never appear in a master.
4. Fit text with the same fonts and dimensions used at export. Check long words, prices, accented words, mixed directions and unspaced scripts. Keep text motion inside the fitted block so required wording and product labels stay visible. Surface a clear fit or unsupported-script message before an unusable output.
5. Expose a silent or estimated preview as such. A timed narration, a locally mixed campaign file and the measured master each have their own source. Route publishing through the reviewed master and file checks.

## Verification

Use [the page inventory](docs/UI_CHECKLIST.md) for changes that touch shared controls. Run `npm run lint`, the token and campaign layout tests and the Playwright tests for the affected surfaces. Review screenshots in both themes. For rendering changes, decode real output frames and listen to or measure the audio track. The [tester guide](docs/TESTING_GUIDE.md) describes a repeatable desktop session.
