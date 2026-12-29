# Studio workflow development plan

Ship a direct publishing path first. Prove rendering parity before changing the default. Build a single versioned board and use its approved assets for preview and production. Verify locally before any release.

## 1. Simple Button
- [x] Place below Home, preserve existing navigation and uploads.
- [x] Upload into an independent workspace record, inspect file and prevent invalid posts.
- [x] Select connected destinations, edit metadata, offer AI copy and scheduling.
- [x] Confirm visibility, retain receipts and retry failures without reposting successes.

## 2. Remotion

Replaced by the shared compositor in December 2026 (see [the render contract](RENDER_CONTRACT.md)). This section and the test notes below are the record of the earlier work.

- [x] Compare both engines on 30 and 65 second narrated fixtures, all eleven checks and exact stream properties.
- [x] Check static bitrate, job provenance, publish eligibility and repeated QA.
- [x] Switch default, retain explicit canvas and handle missing timings.
- [x] Check the CI render command, example configuration and deployed symlink.

## 3. Storyboard intelligence
- [x] Map script to 6–8 timed panels with shared direction and separate assets.
- [x] Preserve old projects, offer local conversion, invalidate changed revisions and retain each picture’s model and elapsed time.
- [x] Compare five scripts across candidate models with cost, latency and consistency scores.

## 4. Board editor
- [x] Show responsive grid, narration and timing, edit, reorder, lock, replace and regenerate.
- [x] Approve the complete board once, preserve access to advanced controls.

## 5. Motion
- [x] Play approved images on the narration clock with camera movement and transitions.
- [x] Use the same image sequence in Player and server output. Verify captions, audio, layout and existing film support.

## 6. Production
- [x] Default new pictorial boards to Animated Video. Offer Slideshow explicitly and gate Presenter.
- [x] Confirm the video plan, preserve cancellation and retry, deduplicate requests and prepare metadata.
- [x] Persist attempt history and chain identifiers.

## 7. Validation
- [x] Typecheck, build, unit, database and render integration tests.
- [x] Exercise desktop and mobile workflows and workspace isolation.
- [x] Verify release and provider integrations within the $25 cap. Live posting was expressly excluded.

## Animated boards · 28 December 2026

The goal is to turn each approved picture into a moving shot. Keep the script, scene order, spoken timing and style consistent through the final render.

- [x] Choose a theme in Script. Write after adding sources or tuning. Export from More. Creating the first storyboard starts the text planner and critic. Opening an existing board preserves it.
- [x] Pass the saved theme to the planner, image generator and motion model. Keep original characters and the same visual medium across the board. Give each of the eleven built-ins distinct movement instructions.
- [x] Review six to eight panels together. Edit motion and camera per shot. Lock pictures to keep them across theme changes. Changing the theme resets unlocked panels and approval after confirmation.
- [x] Choose Animated Video, Slideshow or Presenter. Approve the whole board. Review the video quote and any separate voice provider charge before Start. Illustration generation has its own confirmation.
- [x] Use fal Muse Video 2 image-to-video for pictorial animation, one approved JPEG per shot. Round generated seconds up to a minimum of four per shot and reject shots over 30 seconds. Retime and concatenate at 30 fps on narration boundaries. Remotion adds captions, titles, branding and comic effects.
- [x] Block a missing selected film at render time. Require an explicit Slideshow choice for stills. Keep the earlier film controls for legacy boards.
- [x] Cache motion by image, direction, generation version, duration and model inside each topic. A recorded provider task resumes collection. A pending receipt without a valid task ID blocks a second purchase until reconciled. An operator should check the provider before clearing a pending receipt.
- [x] Verify the saved #017 narration and six actions in two isolated trials using new images and a fictional scientist. Compare the selected clay theme with Silver Age Comic Book. Keep the production master intact.

### Local run record

Both 32-second masters contain 960 H.264 frames at 1080 × 1920, AAC narration, captions and a music bed. The comic version adds timed lettering, wipes and sound accents. Both passed all eleven file checks and the publish eligibility check. Inspect the rendered frames as well as QA. An earlier isolated run passed file checks with the seed database's unrelated titles. The corrected runs used the original topic title and a zero-dollar animation limit.

Twelve Gemini Nano Banana 3 images and twelve animation tasks produced 70 billed video seconds across both variants. The test reused the original narration. Image costs are estimated from the previous comparison. No social posts were made. Each trial used a separate PostgreSQL database. The comic variant's temporary ID 018 does not refer to the live topic with that number.

## Local acceptance record · 27 December 2026

- Simple Button creates a separate external-video topic. The creator selects connected accounts, reviews the master and editable captions, and confirms publication or schedules a destination. AI copy uses the supplied description. Changing pages returns to the normal Studio workflow. No live posts were made.
- Stage 3 requests six panels for 30 seconds or eight for 65 seconds by default. An explicit choice of six, seven or eight overrides that default. A saved legacy board can be converted locally after confirmation. That creates a draft, clears obsolete review flags and requires fresh approval. It preserves narration and can reuse visual directions across split panels.
- The board stores one JPEG per distinct image in the workspace. The server checks image hashes at approval and before generation. A new image request sends the direction and a previous image, when available, to Gemini. An uploaded illustration stays local unless subsequently used as a generation reference.
- Studio Motion uses the actual illustrations with pushes, pulls, holds and dissolves. Narration supplies the clock. Cinematic uses the existing single-film provider with text directions. It does not animate individual panel images. The follow-up release enables Presenter with HeyGen Avatar 6 Turbo when fal is configured.
- Local parity used synthesized speech with fixture timings. Both engines passed all 11 checks at 30 and 65 seconds. The test also checks H.264 at 1080 × 1920 and 30 fps, AAC at 48 kHz, duration within one frame and at least 5 Mbps video. Remotion masters passed publish eligibility and repeat QA. A low-motion fixture separately checks encoding and bitrate. These checks do not establish pixel equality. Illustrated content uses the footage QA path, so human review of the art is still needed.

## Model comparison protocol

Use the same approved scripts, prompts and panel counts for both image models. Keep the text planner fixed to isolate illustration quality. Record the actual planner model, image model, provider bill, wall time, failed requests and manual replacements for each board. Disable automatic retries. Stop before exceeding the approved budget.

| Test script | Seconds | Panels | Review focus |
| --- | ---: | ---: | --- |
| Why ice floats | 30 | 6 | Accurate change of state |
| A seed becomes a plant | 30 | 6 | Continuity over time |
| A parcel crosses a city | 30 | 7 | Recurring character and object |
| The path of a solar eclipse | 65 | 8 | Spatial relationships |
| From cocoa bean to chocolate | 65 | 8 | Process order and distinct shots |

Compare `gemini-nano-banana-3` and `gemini-nano-banana-2.1` via `STORYBOARD_IMAGE_MODEL` on an isolated instance. The full comparison requires 70 image requests before any retries. Score each board from 1 to 5 for script fidelity, visual continuity, distinct shots and caption clearance. Reject boards with factual mistakes or missing panels. Rank by usable boards first, then average score, then cost per usable board and latency. The test favoured Nano Banana 3 for continuity. Both models need human review of scientific illustrations.

## Release checklist

- [x] Reconcile the local changes with the Studio styling on release `4dd70e4`. Verify the release candidate in a clean checkout with PostgreSQL 17, Chrome, FFmpeg and flite.
- [x] Back up the database. Apply `0014_generation_chain.sql` through the normal migration runner before serving the new job queries. Deploy only with operator approval via `scripts/deploy.sh --migrate`.
- [x] Confirm Remotion in the running process and in release-test master provenance. Render both lengths, run QA again and verify playback. Explicit `RENDER_ENGINE=canvas` supports legacy work. Illustrated Studio Motion needs Remotion.
- [x] Respect the no-post instruction. Upload and retry were tested with simulated destination responses. No live posts or scheduled delivery tests were authorized.
- [x] Record model comparison, provider estimates and live Cinematic and Presenter results. The final billing statements have not been reconciled.

## Initial development tests

- TypeScript, production app build, Remotion bundle and `git diff --check` passed. Vite still reports its chunk size warning.
- The full unit run passed 1,534 tests. A subsequent focused run passed 57 tests covering MCP, conversion, preview, panel storage and the simulated image provider. Counts overlap.
- The full render run passed 92 of 93 tests. The legacy MCP fixture failed because its untimed audio reached the new default engine. Passing its explicit Canvas service through the MCP harness corrected the fixture. The corrected test passed in a 48-test run with migration, routing, generation and rendering coverage. A subsequent full release run passed all 93 tests.
- Four Chromium scenarios passed together. Three passed again after isolating the storyboard project and adding FFmpeg checks for six panels in sequence and movement of a marker in the opening shot. The tests used actual uploads, local speech, rendering and repeat QA. The text planner and social posting responses were simulated. The mobile check covered the upload UI.


## Release verification

[Live run evidence, costs and comparison scores](../.planning/phases/06.1-one-action-video-narration-first-timing-remotion-preview-and/06.1-LIVE-RUN.md) records the two-step rollout, provider limits, test environment and remaining manual checks. The initial release passed 1,540 unit tests and 93 render checks. The Presenter and layout follow-up passed type checking, the production build, 72 focused checks and five Chromium tests. The full suites were run on the first release. Social publishing stayed off.
