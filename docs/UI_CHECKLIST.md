# Verio Forge desktop coverage

Each check identifies implemented interface states. The test map below identifies which flows have automated coverage. Use the [tester guide](TESTING_GUIDE.md) for hands-on acceptance.

## Access and navigation

- [x] Desktop Create landing page, theme choice, guest workspace, empty states, sign-in and draft transfer
- [x] Sign-in, SSO, reduced motion, access help, invitation and password reset with expired, used and invalid links
- [x] Access denied, session ended, disabled account, development sign-in, active work on sign-out, loading, retry and conflict drafts
- [x] Expanded and collapsed navigation, sidebar order (Workspace, Production, Distribution), campaign and production switch, help, Control or Command with K, keyboard result selection, empty search and focus return
- [x] One desktop layout from 1024 px wide, including 1024 × 768 and 1440 × 900. Vertical and small display ad outputs remain selectable.

## Campaign workspace

- [x] Create, freeform brief, structured details, product page, attach and remove media, type and placement overrides, industry recommendations, recent work
- [x] Campaign list, search, filters, duplicate, rename, delete, empty results and open .verio file with failed import recovery
- [x] Templates, industry and type filters, original examples, private templates, save with optional audio and variants, reuse without results or approvals
- [x] Media library, file picker, upload, preview, error, asset in use and removal
- [x] Brand kit editor with logo, colors, preferred voice, restricted language, required disclosure and lock
- [x] Reviews, incoming and outgoing, pending and outdated, review request, selected variants, comments, request changes, approval and updated status
- [x] Publish, connected and disconnected destinations, finished upload, catalogue, calendar and performance entry points

## Editor

- [x] Document name, changing, saving, saved, conflict, retry, save a copy, version list and restore, undo and redo, additional actions, collapsible inspector, full preview
- [x] Compare placements, select a second size, inspect required wording, toggle both sets of guides including narrow banners, keep one playhead and one audio mix, close by keyboard and preserve approval
- [x] Import a desktop WAV recording, verify the file header and reopen the same audio from an editable campaign
- [x] Copy, offer, supporting text, action, brand, destination, audience, industry, writing alternatives and explicit provider confirmation
- [x] Design, layouts, typography, size, alignment, overlay, logo, palette, required wording and brand kit
- [x] Media, original and generated assets, per-placement framing, relink, drag and numeric controls, replace all, clip trim, repeat, volume and image issue
- [x] Product, source label, cutout, background sampling, tolerance, preserved internal details, pose, shadow, movement and placement override
- [x] Motion, scene strip, scene order, duplicate, delete, durations, text presets, easing, keyframe addition, deletion, position, opacity, scale and vertical offset
- [x] Audio, microphone, file, local and paid voice, transcript, duration fit, voice rate, loop, volume, soundtrack, automatic background reduction and audible preview
- [x] Captions, estimated and imported timing, selectable list, playhead, split, merge, add, remove, overlaps, undo, cancel, word effects, SRT and burned text
- [x] Variants, manual edit, opening or full sequence, map spreadsheet fields, preview impact, merge or replace, per-row links and results, clean adaptation to another language
- [x] Review, creative checks, sizing issues, unresolved wording, notes, approval and variant-specific publishing
- [x] Export, later frame and clean photo, stills, GIF size checks, HTML package, video, row and size selection, ZIP manifest, captions, proof PDF, cancellation and errors
- [x] Preparation for production, chosen script, line-per-panel mapping, local timing read, final card, confirmation and separate draft. Preparation for publishing, portrait version, revision check, channel choice and file measurement
- [x] Editing kit for one selected creative and placement. Check clean scene clips, transparent titles, manifest, canceled export, recovered focus and the size of the downloaded file.
- [x] Upload video with optional editing manifest, explicit apply and removal, original file preservation, portrait finishing, keyboard retry after interrupted optimization and separate measurement and visual review results.

## Production workspace
- [x] Sidebar, stage disclosure, project transfer, campaign workspace link, search, breadcrumb, help, theme and user menu
- [x] Empty studio, resume, KPI shortcuts, current tasks, active production, upcoming schedule, pipeline health, recent work and monetization
- [x] Onboarding, autopilot plan, import confirmation, stage menus and sticky actions
- [x] Jobs tray, status, progress, controls, cost confirmation, cancellation, toasts and error references

## Production
- [x] Queue, pillar coverage, search, pillar visibility, filters, sorting, row actions, add, import, delete and schedule
- [x] Writer, format, tuning, script and style references, link and file preview dialogs, upload errors, compile progress, hook comparison, visual style picker, research, citation editor and lookup, manifest
- [x] Animator, prerequisite and compile states, brand swatches, scene labels, style summary, preview, storyboard, claims, critic diff, approval, scene generation, earlier clips and whole-video controls
- [x] Producer, illustrated, presenter and drawn picture choices, model, image upload, price confirmation, blocked state and job controls
- [x] Stored file inspection for uploaded and rendered masters, presentation timestamps, first and last frame, opening proof, arrow keys, adjacent frames, safe area, caption band, unmarked PNG, return focus and unchanged QA
- [x] One monitor for Master, Preview and Storyboard tools where available. Frame stepping, PNG snapshot, overlays, guides, voice, stale narration, corrected word timing, caption editing, opt-in emblem, assembly, external upload, versions, restore alert and file QA
- [x] Expand a paused or playing preview, jump to a scene, compare disclosures with the brief and return to the same playhead. Keyboard focus, mute and guide settings carry across both views.
- [x] Actual video, download, destination cards, captions, visibility, claims, checkpoint, unlisted verification, per-channel schedule, consent, receipts, failures, partial retries and feedback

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

## Test map

The named specs live under [e2e](../e2e/). Each local browser run creates disposable accounts and storage.

| Area | Representative checks |
| --- | --- |
| Entry and blank state | overview, invite, campaign-start, campaign-baseline, campaign-navigation, roles |
| Desktop and input | campaign-accessibility, a11y-axe, a11y-offpath, visual, fonts, keyboard, neumorphism |
| Editing and recovery | campaign-workflow, campaign-product, campaign-portable, campaign-import, concurrent-editors, failure |
| International and bulk | campaign-typography, campaign-localization, campaign-feed, campaign-export, campaign-proof |
| Timing and playback | campaign-motion, campaign-captions, preview, preview-parity, storyboard-grid, video-generation |
| Review and production | approvals, campaign-board, claims-check, sources, generate-video, jobs, topic-import |
| External editing | openreel-roundtrip, openreel-audio, openreel-qa, preview-parity |
| Delivery | campaign-studio, simple-button, publish-outcome, calendar-scheduling, telemetry, zz-restore-upload |
| Administration | account-tokens, account-zernio, roles, sec04-assets, campaign-guides |

- `e2e/campaign-navigation.spec.ts` checks the keyboard and pointer paths against a copied approval flag and a delayed response for a different production.
- `e2e/openreel-roundtrip.spec.ts` and `e2e/openreel-qa.spec.ts` cover extraction, subtitles, reassembly, returned uploads, repair and fresh independent drafts.
- `e2e/openreel-audio.spec.ts` checks separate voice, soundtrack and clip WAV files, looping and the lower music level during speech.
- `e2e/preview-parity.spec.ts` checks film seeking, silent clean clips, narrated production kits and decoded master comparisons.
- `e2e/preview-output.ts` measures narration, muted startup and a second player's sound using the [optional Linux audio test](TESTING_GUIDE.md#measure-the-sound-coming-out-of-the-browser).

## Evidence still needed outside the local run

- [ ] Human usability sessions across industries, including screen-reader feedback and observed time to first delivery
- [ ] Provider account and payment checks for the actual configured installation
- [ ] Controlled publication with an authorized destination and confirmation that the platform accepted, published and returned metrics for the correct asset
- [ ] Jurisdiction, claim substantiation, rights and disclosure review by the advertiser before distribution
