# MustangMation front-end conversion

A check marks implementation for the listed sections. Browser coverage is recorded separately below. Shared controls live in src/index.css. Public pages have their own stylesheets.

## Public and session
- [x] Overview hero, mobile menu, image navigation, film playback, workflow steps, tour tabs, screenshot viewer, storyboard strip and direction, FAQ, final action and footer
- [x] Sign-in, SSO, theme, gallery and motion toggle, stage chips, overview link, demo viewer, access help, invitation and password reset including validating, expired, used, invalid and unavailable links
- [x] Access denied, session ended, disabled account, development login, active-work sign-out confirmation, loading, retry, sync errors and conflict drafts

## Workspace
- [x] Sidebar, stage disclosure, project transfer, mobile navigation, breadcrumb, help, theme and user menu
- [x] Home greeting and resume, KPI shortcuts, to-do list, active episode, upcoming schedule, pipeline health, recent episodes and monetization
- [x] Onboarding, autopilot plan, import confirmation, stage menus and sticky actions
- [x] Jobs tray, status, progress, controls, cost confirmation, cancellation, toasts and error references

## Production
- [x] Queue, pillar coverage, search, mobile pillar disclosure, filters, sorting, row actions, add, import, delete and schedule
- [x] Writer, format, tuning, script and style references, link and file preview dialogs, upload errors, compile progress, hook comparison, visual style picker, research, citation editor and lookup, manifest
- [x] Animator, prerequisite and compile states, brand swatches, scene labels, style summary, preview, storyboard, claims, critic diff, approval, scene generation, earlier clips and whole-video controls
- [x] Producer, illustrated, presenter and drawn picture choices, model, image upload, price confirmation, blocked state and job controls
- [x] Producer master and canvas monitors, preview, guides, voice, stale narration, word timing, captions, assembly, export, external upload, versions, restore alert and file QA
- [x] Publisher, platform cards, claims, checkpoint, unlisted verification, publication schedule, timeliness, telemetry chart, feedback diff and applied actions

## Library and planning
- [x] Calendar, metrics, period controls, slot editor, status, connections drawer and timeliness
- [x] Catalogue, filters, cards, table, empty and no-match states, upload and progress, preview dialog and quick publish
- [x] Analytics summary, catalogue charts, platform performance, monetization profile, episode filters and telemetry
- [x] Playbook checklist, banned phrases, experiments, QA rules, memory, system prompt, Docker and MCP guidance

## Account and administration
- [x] Account navigation, profile, password and SSO state, sessions and revocation dialog, Zernio connections, MCP token management and its three dialogs
- [x] Admin navigation, loading and retry, health metrics, service routing, route metadata and probes
- [x] Pillars and topics, editor access, management forms and both dialogs, import and archive
- [x] AI and media groups, model selection, credentials, tests, voice, captions and video
- [x] Publishing transport and YouTube, TikTok, Instagram and Facebook account cards
- [x] Calendar configuration, scheduling settings and connections
- [x] Studio automation, MCP, Zernio transport and local media health
- [x] Users, invitations, access management and audit trail with date-range popover

## Shared components

- [x] Raised and nested cards, badges, alerts, menus, dialogs, toasts, table headings, tooltips and code wells
- [x] Focus outlines, pressed and disabled controls, switchers, input wells, radio choices, upload progress, undo delete and expanding tabs
- [x] Andromeda token bridge, data tables, date picker, icon buttons, segmented controls, waveform, gauges and charts. Chart data marks and media frames retain their domain colors.
- [x] System theme, explicit overrides, reduced motion and forced-color fallbacks

## Verification

The checks above refer to styling. The following tests exercise representative states with isolated local accounts. They do not certify every provider response, source upload, permission combination or live publishing flow.

| Suite | Coverage |
| --- | --- |
| neumorphism.spec.ts | Computed raised and inset effects, dashboard icons, all ten destinations in light and dark, 390px reflow, mobile filters and navigation, forced-color focus, seven Admin and five Account sections |
| visual.spec.ts and fonts.spec.ts | Sign-in and theme, queue actions, modal focus, widescreen sizing, stages, catalogue, analytics, sign-out and self-hosted fonts |
| overview.spec.ts | Gallery, film playback, scroll preview, tour, enlarged viewer, FAQ, sign-in and reduced-motion mobile menu |
| a11y-axe.spec.ts and a11y-offpath.spec.ts | Critical light and dark scans, additional light theme scans including onboarding, Admin, Account and dialogs |
| keyboard.spec.ts | Sign-in through publish readiness and overlay focus |
| generate-video.spec.ts | Local drawn graphics, confirmation, voice and master generation |

To capture fresh screenshots run `STUDIO_CAPTURE_UI=1 npx playwright test neumorphism` with the local scratch database configuration. Use only the seeded demo workspace for public images. The capture mode substitutes a fictional display name. The overview imports screens 03 through 10 from `docs/screenshots`.
