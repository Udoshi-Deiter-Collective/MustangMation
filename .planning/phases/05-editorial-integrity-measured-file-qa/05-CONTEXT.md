# Phase 5: Editorial Integrity & Measured File QA - Context

**Gathered:** 2026-12-18
**Status:** Ready for planning

<domain>
## Phase Boundary

Phase 5 has three parts:

- **Claims.** A master cannot be published on unverified claims. Stage 2 research carries a source citation for each stat. The Stage 5 prompt and the critic flag absolute or over-precise claims. A named editor signs off on research and claims, and publishing stays disabled until they do.
- **File QA.** File QA verdicts come from measuring the rendered master itself:
  - integrated loudness against −14 LUFS;
  - first spoken word at or before 0.33 s;
  - first proof figure before 5.0 s;
  - safe-zone compliance.
- **Captions and fonts.** Captions align with the narration word by word, and editors can correct word timings. Headless masters and the browser preview use the same bundled brand fonts: JetBrains Mono, Bricolage Grotesque and DM Sans.

Requirements covered: EDIT-01, EDIT-02, EDIT-03, QA-01, QA-02, QA-03, QA-04, QA-05.

**Out of scope:** live-provider episodes and the accessibility pass (Phase 6), live platform publishing and the YouTube claim check (Phase 7), and analytics (Phase 8).

</domain>

<decisions>
## Implementation Decisions

### Citations and sourcing (EDIT-01)
- **D-01: Sources come from grounded search, and editors can edit them.**
  - Stage 2 research uses Gemini with Google Search grounding, and the returned source URLs are attached to each stat.
  - The editor can add, replace or remove a stat's sources in the UI.
  - Citations must never be invented as free text by the model. A citation is either a grounding result or something an editor entered.
- **D-02: What a valid citation contains:**
  - an http(s) URL;
  - the publisher or page title;
  - a date, either the publication date or the date it was accessed.

  `ResearchStat` (`src/types/pipeline.ts`, currently `{value, label}`) gains a list of citations. Existing workspaces without citations must still load (the CLAUDE.md compatibility rule). A stat with no citations is simply unsourced.
- **D-03: An unsourced stat warns but does not block sign-off.** The user chose this over blocking.
  - The UI marks the stat as unsourced in Stage 2 and in the sign-off view.
  - The sign-off record keeps the list of stats that were unsourced when the editor signed off, so the audit shows exactly what was accepted without a source.
- **D-04: Citation links are checked at sign-off, for information only.**
  - When the sign-off view opens, the server fetches each citation URL. The fetch reuses the existing bounded and allow-listed fetch approach: a timeout, no redirect to private addresses, and SSRF-safe handling as in `server/referenceLinks.ts` and `providerFetch`.
  - Dead links (4xx/5xx, timeout, DNS failure) are shown next to the citation. They never block sign-off.
  - Never fetch from the client, and never fetch internal or private addresses.

### Claims sign-off (EDIT-02, EDIT-03)
- **D-05: Who may sign off.**
  - Any signed-in editor or admin with a named identity, which is the same rule as the Phase 4 approvals.
  - The shared legacy MCP token cannot sign off. It gets `403 APPROVER_REQUIRED`, as with storyboard approval.
  - The script's author may sign off their own claims; a four-eyes rule is not required.
- **D-06: Sign-off is a new step in the Phase 4 approval chain.**
  - A `claims` stage is added to the append-only `studio.approvals` ledger. It is scoped by workspace, like everything else since the account-workspace merge.
  - It appears in the existing approval-chain UI with the approver's name and time.
  - Publishing requires a current claims approval as well as a current master. Extend the existing publish gate (`assertMasterPublishable` / `masterPublishState`). Do not add a parallel gate.
  - The server enforces this on the publish routes, not only the client.
- **D-07: Edits to claim-bearing text invalidate the sign-off.** A claims approval is tied to a revision hash of all claim-bearing content:
  - research stats and their citations;
  - script and narration text;
  - on-screen graphic labels;
  - the publish caption and description text.

  Any change to that revision makes the claims approval stale and needs re-sign-off, using the same mechanism Phase 4 uses for "needs re-approval". Visual-only and timing-only edits do not invalidate it.
- **D-08: Critic claim flags must be fixed or acknowledged.**
  - The critic, and the Stage 5 prompt, flag absolute or over-precise claims, for example "exactly" applied to an approximation, or guarantees.
  - Before sign-off, each such flag must be either fixed (the flagged text changed and the flag is resolved) or acknowledged with a short reason from the editor.
  - Acknowledgements and their reasons are stored in the claims approval record. No flag may remain silently open at sign-off.

### Measured file QA (QA-01, QA-02, QA-03). Not discussed; recommended defaults
- **D-09: Loudness.** Measure the integrated loudness of the actual master with FFmpeg `ebur128`/`loudnorm` analysis. Pass when it is within −14 LUFS ±1 LU, and record the measured LUFS and true peak in the report.
- **D-10: First spoken word.** Measure on the master's audio: first speech onset at or before 0.33 s.
- **D-11: First proof figure.** Detect it on the actual file's frames, not on storyboard intent, and confirm it appears before 5.0 s. The planner or researcher picks the detection method. Frame sampling plus the renderer's known proof-element layout is acceptable if it is verified against the encoded frames.
- **D-12: Safe zones.** Measure from the rendered frames:
  - text and key visuals within x 90–990 and y 270–1250;
  - captions within y 950–1250, at most 2 lines.
- **D-13: A failed measured check blocks publishing, with no override.**
  - These checks join the existing hard checks in `mediaEngine.ts`, which make up `passedAllHardChecks`.
  - Each check reports both the measured value and the target, so the editor can see why it failed.

### Word-level captions (QA-04). Not discussed; recommended defaults
- **D-14: Word timings come from local forced alignment for the free studio voice, so there is no paid call.** When a paid caption provider (Deepgram or ElevenLabs) is routed, use its word timestamps. Reuse `CaptionWord {text,start,end}` from `src/types/media.ts`.
- **D-15: Editors correct timings in a word list.**
  - Each word has start and end times with small nudge controls, plus a preview of the affected segment.
  - Corrections are saved with the run. They change the caption revision, so the master becomes stale through the existing Phase 4 provenance.

### Resolved during planning (auto mode, from 05-RESEARCH.md open questions — surface to user at phase end)
- **D-16: Claims stage has no upstream dependency.** `APPROVAL_STAGES` gains `claims` (appended last in the tuple). In chain computation nothing depends on claims and claims depends on nothing (works for external uploads; later publish-copy edits never flip the master node). Display order in the chain UI follows 05-UI-SPEC (Storyboard → Voiceover → Claims → Master). The publish gate requires both a current master and a current claims approval, and hashes the **posted** package.
- **D-17: Uploaded masters.** Loudness, speech onset and all existing hard checks apply to every file. Layout-dependent checks (safe zones, first proof figure, caption lines) report `Not assessed (uploaded file)` on uploads and do not gate; on studio renders they gate. `Not measured` on a studio render (measurement missing or errored) counts as a fail (05-UI-SPEC).
- **D-18: Masters rendered before Phase 5 fail closed.** They lack measured checks, so they are not publishable until the editor runs the no-cost `Re-run QA` action (re-measures the stored file; no render, no provider call; writes a new report).
- **D-19: Loudness pipeline fix is in scope.** Render audio uses two-pass linear `loudnorm` so masters actually land within −14 ±1 LUFS (research measured single-pass at −15.8). Prerequisite for the D-09 check.
- **D-20: Claim phrase lint list** is the research starter set (absolutes/guarantees + over-precision near approximations), kept in one module so the editorial owner can amend it; the live-run "exact" example is a required fixture.
- **D-21: Paid narration with studio captions** uses the proportional/energy estimate labelled `estimated`, corrected by the editor in the word list. No extra paid call. Caption words-per-line (5–7, ≤2 lines) is checked from the render-time layout records where available (planner discretion on adjusting renderer chunking).

### Claude's Discretion
- **QA-05 fonts.**
  - Bundle the OFL brand fonts (JetBrains Mono, Bricolage Grotesque, DM Sans) in the repo with their licenses.
  - Serve them locally to the browser and drop the Google Fonts CDN link in `index.html`. Inter is used in the UI, so bundle it too or keep it as a UI font; decide which.
  - Register the same files with the headless renderer through `@napi-rs/canvas` `GlobalFonts` so preview and master match. The DejaVu fallback in `src/utils/canvasRenderer.ts` stays only as a last resort.
  - Add a check that fails if a brand font did not load headlessly.
- The exact forced-alignment tool and how proof figures are detected (the researcher evaluates options).
- Sign-off UI layout within the existing approval-chain and Stage 5 surfaces (the UI-SPEC decides).

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project rules
- `CLAUDE.md`: security invariants, the compatibility rule (old `workspace.json` loads without loss), cost rule (no duplicate paid calls on retry).
- `HANDOFF.md` §5 "Non-Negotiable Domain Rules": safe zones, captions ≤2 lines of 5–7 words, speech ≤0.33 s, proof <5 s, banned phrases, durations.
- `HANDOFF.md` §6 "Security Invariants".
- `.planning/PROJECT.md`: active items for editorial claims review, measured QA and brand fonts.
- `.planning/REQUIREMENTS.md`: EDIT-01..03, QA-01..05.
- `.planning/phases/05-editorial-integrity-measured-file-qa/05-RESEARCH.md`: technical approach, patterns 1–11, pitfalls 1–12, validation map.
- `.planning/phases/05-editorial-integrity-measured-file-qa/05-UI-SPEC.md`: approved UI design contract.
- `DESIGN.md`: Brand Visual Bible and typography.

### Phase 4 (approvals, provenance and publish gate, which Phase 5 extends)
- `.planning/phases/04-durable-jobs-artifact-provenance/04-CONTEXT.md`: D-13 approval chain, D-14/D-15 invalidation and refusal.
- `.planning/phases/04-durable-jobs-artifact-provenance/04-UI-SPEC.md`: approval-chain UI patterns to extend for the claims step.
- `server/provenance/approvals.ts`, `server/provenance/chain.ts`, `server/provenance/revisions.ts`: ledger, chain computation and revision hashes.
- `src/utils/productionRun.ts`: `masterPublishState`, `renderBlocker`, publish gating on the client.

### Existing code to extend
- `server/mediaEngine.ts`: file QA hard checks and `passedAllHardChecks`.
- `server/headlessAudio.ts`: loudness normalization (`loudnorm=I=-14`) at render time.
- `server/headlessRenderer.ts`: render pipeline and caption placement.
- `server/pipelineService.ts`: Stage 2 research prompt, critic prompt and schema (`criticFlags`), Stage 5 prompt.
- `server/providerClient.ts`: Deepgram and ElevenLabs word timestamps; `providerFetch` for bounded outbound fetches.
- `server/referenceLinks.ts`: an existing allow-listed outbound fetch pattern.
- `src/types/pipeline.ts` (`ResearchStat`), `src/types/media.ts` (`CaptionWord`).
- `src/utils/canvasRenderer.ts` and `index.html`: font usage and the Google Fonts link.

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- Phase 4 append-only approvals ledger and chain UI (`ApprovalChain`, `useTopicProvenance`). The claims step is another node, with no new infrastructure.
- Revision hashing in `server/provenance/revisions.ts` works out what is stale. A claims-content revision follows the same pattern.
- `CaptionWord` already exists, and paid caption providers already return word timestamps.
- The FFmpeg probe and QA report structure in `mediaEngine.ts`, with `qaChecks[]` holding label, passed and detail.

### Established Patterns
- Everything is scoped by workspace since the Phase 4 merge with per-account workspaces. Approvals and new tables carry `workspace_id`.
- Server-enforced gates with matching client gates that fail closed (Phase 4 P3 CR-02).
- Model output fields are validated as bounded strings, never trusted as enums or URLs. Citation URLs must be validated as http(s) and length-bounded.
- Paid provider calls follow the Phase 4 job and idempotency rules, with no duplicate charges on retry.

### Integration Points
- Stage 2 research generation and display: citations.
- The critic and Stage 5 prompt: claim flags.
- The approval chain and publish gate: the claims step.
- The render QA report: measured checks.
- Stage 4 captions: the word-timing editor.
- The headless canvas renderer and the browser preview: fonts.

</code_context>

<specifics>
## Specific Ideas

- The motivating example from the live run (PROJECT.md): publish copy overstated precision ("exact"). The critic and Stage 5 prompt must catch "exactly" or "guaranteed" applied to approximations or projections.
- The sign-off record should show what the editor accepted: unsourced stats (D-03), acknowledged flags with reasons (D-08), and dead links seen at sign-off (D-04).

</specifics>

<deferred>
## Deferred Ideas

- A four-eyes rule, where the claims sign-off must come from someone other than the author. It was considered and not chosen for now. Revisit when the beta team grows (Phase 6).
- Blocking sign-off on dead citation links. It was considered and not chosen; links are informational for now.

</deferred>

---

*Phase: 05-editorial-integrity-measured-file-qa*
*Context gathered: 2026-12-18*
