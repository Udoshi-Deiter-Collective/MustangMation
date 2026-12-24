# Phase 6: Shared Beta Exit - Live Episodes & Accessibility - Discussion Log

> **Audit trail only.** Do not use as input to planning, research or execution agents.
> Decisions are captured in CONTEXT.md; this log keeps the alternatives that were considered.

- **Date:** 2026-12-18
- **Phase:** 06-shared-beta-exit-live-episodes-accessibility
- **Areas discussed:** Live episodes, provider failure drill, second machine and bind mount, accessibility and usability run, folded housekeeping

## Live episodes

| Question | Options | Selected |
|---|---|---|
| Where | Production (import/export on scratch) / Scratch instance / Both | Production |
| Voice | Gemini TTS / ElevenLabs / One of each | Gemini TTS |
| Captions | Studio alignment / Deepgram / Provider timestamps | Studio alignment |
| Budget | $10 / $25 / No cap, report | $10 |
| Driver | Claude in Chrome, user approves / User drives with run sheet / MCP over stdio | Claude in Chrome, user approves |
| Topics | Claude picks from queue (veto) / User names / Brand-new topics | Claude picks from queue |

## Provider failure drill

| Question | Options | Selected |
|---|---|---|
| Enabled adapters | Only prod routing / Every keyed adapter / Every keyed adapter incl. Runway | Only prod routing |
| Fault | Free network fault + live retry / Revoked key / Both | Free network fault |

## Second machine and bind mount

| Question | Options | Selected |
|---|---|---|
| Machine | Clean container on kylo-ren / Separate host / Both | Clean container |
| Path | Docker Compose / Bare npm + host PG / Both | Docker Compose |
| UID | Configurable, test 1000 + other / Match smudoshi / Fixed 1000 | Configurable, test 1000 + 1001 |

## Accessibility and usability

| Question | Options | Selected |
|---|---|---|
| Screen-reader review | axe + Orca / axe + NVDA / Automated only | axe + Orca |
| Editors | UDC collective members / Mix incl. outsiders / User + Claude proxy | UDC collective members |
| Recording | Facilitator sheet + app timestamps / Screen + audio / Self-serve form | Facilitator sheet + timestamps |
| Fix scope | Critical-path issues / Record only / Fix everything | Critical-path issues |

## Folded housekeeping

| Question | Options | Selected |
|---|---|---|
| HANDOFF Phase 5 correction and systemd After=postgresql drop-in | Fold both (prod apply at deploy gate) / Docs only / Explore more | Fold both |
