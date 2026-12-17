# MustangMation Studio beta readiness

**Decision** — Ready for a supervised local pilot using the seeded episode. Hold a shared or public beta until the identity, storage, job recovery, and live-provider checks below pass. A valid MP4 establishes that the file pipeline works. Editorial quality, exposure to testers, and cloud account permissions each need their own acceptance tests.

## What I walked through

I used a clean Chromium profile against the production build at desktop width and a 390 px mobile viewport. I exercised the sign-in gate, Admin, key creation, password-confirmed reveal, hiding and removal, provider selection, mobile navigation, and the seeded storyboard-to-MP4 workflow. I reviewed the BNPL and VPN pixel-art reference stills alongside the actual 2.5D sample. API checks covered unauthenticated workspace, key and media access, session invalidation, and rejection of mismatched-origin writes. The automated provider tests used synthetic credentials and mocked responses, so they verified request routing and local persistence without incurring provider usage.

## Usability findings

| Area | What works | What to validate with beta users |
| --- | --- | --- |
| First use | Username and password open the seeded workspace. Admin shows the configured source of each key and which assigned services need a key. The default login hint appears for the local prototype. | Give a first-time editor a one-click “Try the sample” path and a setup handoff for creating a fresh topic. Test whether editors discover Admin when an AI step reports a missing credential. |
| Topic and script | The 12-pillar library, priority action and prefilled sample provide context. The top-bar action is labeled **Prepare episode** and the MP4 action lives in Stage 4. | Test topic selection, queue changes, both formats and cancellation from a blank project. Make model-generated finance claims reviewable with cited sources and require an editorial sign-off on research. |
| Storyboard and animation | The critic review, template selector, shot text, and optional Runway/Veo clip controls are in the storyboard stage. A submitted cloud clip can be checked after reload. | The BNPL and VPN references use pixel lettering, a chapter HUD, a character, and visual beats that differ by topic. The current production style is mint/coral 2.5D vector graphics. Treat the reference stills as examples for a separate visual-style acceptance run. Establish a workflow for approving a generated shot and assembling it into the master. |
| Voice, captions and QA | Stage 4 identifies the active narration and caption choices, distinguishes storyboard-timed preview captions from cloud-transcribed MP4 captions, and offers actual MP4 playback after a passed render. File checks gate the normal publish action. | Test synthesized speech against the source copy, including money amounts and acronym pronunciations. Review captions, safe zones, audio-to-scene sync, and opening proof timing in the exported file. Give editors a correction path for word timings. |
| Distribution and feedback | The seeded package, manual telemetry, and feedback application support a guided walkthrough. | Use an unpublished episode to verify copy, external upload, manual claim check and publication record. Show real versus example telemetry consistently. Track reach independently of views before showing reach-based rates as such. |
| Accessibility and mobile | Login and Admin fit the 390 px viewport. Key controls have visible labels, feedback appears by the action, and Admin has a jump link to the key controls. | Run a keyboard-only and screen-reader pass across all stages; include focus restoration after navigation, form errors, table editing, zoom and caption controls. Test editing at mobile and tablet widths before calling the full studio mobile-ready. |

The pixel-art files are review references. See [BNPL still](background/BNPL%20explainer%2C%2030s%20loop%401x.png) and [VPN still](background/VPN%20myths%2C%2030s%20loop.png).

## Provider coverage and verification

| Task | Selectable choices | Verification boundary |
| --- | --- | --- |
| Research/scripts, animation direction/critic, metadata/feedback | Google Gemini or OpenAI | OpenAI request and schema handling were tested against mocked responses. The existing Gemini integration uses the Admin credential at call time. Both need authorized live model and account tests. |
| Scene clips | Local templates, Runway Gen-4.5, or Google Veo 3.1 Fast through Runway | Mocked submit, persisted task, status poll and download passed. Cloud clips are reviewed and downloaded in Stage 3. The master still assembles local 2.5D templates. |
| Narration | Local flite, Gemini TTS, or ElevenLabs | Local file generation passed. ElevenLabs request and PCM-to-WAV wrapping were tested against a mock. Verify cloud voice access and pronunciation with live credentials. |
| Captions | Storyboard timing, Deepgram Nova-3, or ElevenLabs Scribe | Stage 4's local and cloud paths use the same caption renderer. Cloud transcription uses the dry narration and returns timed words. Deepgram parsing was tested against a mock and live caption timing remains a pilot task. |
| Final assembly | Local Canvas and FFmpeg | 30-second and 65-second local fixtures passed all six measured file checks. |

Provider interfaces were checked against [Google Interactions](https://aistudio.google.com/docs/interactions-overview), [Google speech generation](https://aistudio.google.com/docs/speech-generation), [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [ElevenLabs speech](https://elevenlabs.io/docs/api-reference/text-to-speech/convert/), [ElevenLabs transcription](https://elevenlabs.io/docs/api-reference/speech-to-text/convert), [Deepgram prerecorded audio](https://developers.deepgram.com/docs/pre-recorded-audio), and [Runway API and delivery](https://docs.dev.runwayml.com/api/).

## Shared beta gates

| Priority | Gate | Exit criterion |
| --- | --- | --- |
| P0 | Named accounts and roles | Remove shared default credentials from the deployment. Put the studio behind HTTPS with named editor/admin accounts, revocation, an audit trail for secret changes and reveals, and tested session expiry and account recovery. **Status:** built in Phase 3 (named accounts, default login removed, persisted sessions, audit, operator recovery; HANDOFF.md, Accounts and roles); production rollout pending the operator runbook, not done. |
| P0 | Credential and data boundary | Put the encryption key outside the app data volume, back up both under separate controls, and test rotation and restore. **Status:** external key, rotation and backup/restore built in Phase 3 (HANDOFF.md, Settings key, Backup and restore); production rollout and restore drill pending. Verify no browser, MCP, static asset, log, or export path discloses credentials or private project data to the wrong user. Document when each provider receives prompts, text, or audio. |
| P0 | Repeatable end-to-end episode | Produce one new short episode and one new cross-post episode from a blank topic using authorized live services. Verify source citations, editorial approval, captions and sync, expected cost, playable media, and the manual distribution handoff. Repeat a failure and retry for every enabled adapter. |
| P0 | Recoverable production jobs | Move long renders behind durable job IDs with progress, retry, cancellation, and quota limits. Prove restart recovery and no duplicate paid calls. Track which storyboard, audio and caption revision produced each file and invalidate only the corresponding approval. |
| P0 | Concurrency and backups | Exercise simultaneous editors, MCP writes, render retries, disk full, and backup restore. Replace the current whole-document JSON writes with transactional updates before inviting multiple concurrent operators. |
| P1 | UX and accessibility | Run first-time tasks with 3–5 editors on desktop and one mobile size. Record completion, time, and points where they needed help. Pass a full keyboard/screen-reader review of critical paths. |
| P1 | Creative direction and captions | Approve one visual style per pilot format against reference output. Add caption review/correction, stage-specific QA failures, and export preview parity before scaling production. |
| P1 | Operator visibility | Record provider usage/errors, task IDs, source and model, render stages, and redacted diagnostics. Add configurable account limits, storage retention, and an observable recovery path. |
| P2 | Live platform automation | Integrate platform OAuth uploads, receipts, explicit approval, claim-review handoff and scheduled analytics. Keep these outside the supervised local pilot. |

**Suggested pilot script** — Sign in, enter a test account key, choose providers, prepare one new topic, correct its storyboard, generate a scene clip, produce and watch an MP4, verify QA and log a manual publication result. An operator should be able to identify the failing step and recover when a key is missing, the provider rejects a call, the browser closes, or the workspace changes elsewhere.

See [Application data model and backend](APPLICATION_ARCHITECTURE.md) for implementation boundaries and [Development checklist](DEVELOPMENT_CHECKLIST.md) for the original prototype acceptance workflow.
