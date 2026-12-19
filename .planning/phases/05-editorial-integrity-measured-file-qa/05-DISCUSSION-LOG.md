# Phase 5: Editorial Integrity & Measured File QA - Discussion Log

> **Audit trail only.** Do not use as input to planning, research or execution agents.
> Decisions are captured in CONTEXT.md; this log keeps the alternatives that were considered.

- **Date:** 2026-12-18
- **Phase:** 05-editorial-integrity-measured-file-qa
- **Areas discussed:** Citations & sourcing, Claims sign-off rules
- **Not discussed (recommended defaults applied):** QA strictness, Word-timing correction

---

## Citations & sourcing

### Where each stat's source comes from

| Option | Description | Selected |
|--------|-------------|----------|
| Grounded + editable | Gemini Google Search grounding returns real URLs; the editor can add, replace or remove them | ✓ |
| Editor-entered only | The model drafts stats and the editor pastes a source for each | |
| Model-written citations | The model writes the citations as text, which can be invented | |

### What a citation must contain

| Option | Description | Selected |
|--------|-------------|----------|
| URL + publisher + date | A working http(s) URL, the publisher or title, and the publication or access date | ✓ |
| URL only | Any http(s) link | |
| URL + quoted excerpt | Also stores the sentence the stat came from | |

### What happens to a stat with no citation

| Option | Description | Selected |
|--------|-------------|----------|
| Blocks sign-off (recommended) | Sign-off is impossible until every stat has a source or is reworded | |
| Warns, sign-off allowed | Flagged in the UI and in the sign-off record, but the editor can still sign off | ✓ |
| Removed automatically | Unsourced stats are dropped from research | |

**Notes:** The user chose warning over the recommended blocking. The sign-off record therefore keeps the list of unsourced stats the editor accepted.

### Whether to check that citation links load

| Option | Description | Selected |
|--------|-------------|----------|
| Check on sign-off | The server fetches each URL when sign-off opens and shows dead links; this is informational | ✓ |
| No check | Trust the editor | |
| Dead link blocks | A failed link blocks sign-off | |

---

## Claims sign-off rules

### Who may sign off

| Option | Description | Selected |
|--------|-------------|----------|
| Any named editor | Any editor or admin with a named identity; the legacy token cannot | ✓ |
| Not the script's author | A four-eyes rule | |
| Admins only | Only admins | |

### How sign-off fits the approval chain

| Option | Description | Selected |
|--------|-------------|----------|
| New chain step | A `claims` node in the append-only ledger, required before publishing and invalidated like the others | ✓ |
| Separate checkbox | A flag on the run, with no audit history | |

### What invalidates a sign-off

| Option | Description | Selected |
|--------|-------------|----------|
| Claim-bearing text | Research stats and citations, script and narration, graphic labels, publish caption and description | ✓ |
| Any script/storyboard edit | Any change re-requires sign-off | |
| Research only | Only research stat or citation changes | |

### Critic claim flags

| Option | Description | Selected |
|--------|-------------|----------|
| Fix or acknowledge | Each flag is fixed, or acknowledged with a recorded reason | ✓ |
| Must be fixed | Sign-off is blocked until the critic re-runs clean | |
| Advisory only | Flags shown but don't gate sign-off | |

---

## Claude's Discretion
- QA-05 font bundling and registering fonts with the headless renderer.
- Recommended defaults for the two areas not discussed:
  - QA strictness: ±1 LU; first proof figure and safe zones measured from frames; a failure blocks publishing with no override.
  - Word timings: local forced alignment for the free studio voice; editors correct timings in a word list with nudges.
- The forced-alignment tool, the proof-figure detection method and the sign-off UI layout.

## Deferred Ideas
- A four-eyes claims sign-off.
- Blocking sign-off on dead citation links.
