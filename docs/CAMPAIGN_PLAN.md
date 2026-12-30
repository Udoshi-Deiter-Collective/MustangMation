# Verio Forge | Advertising studio

## Product decision

A creator should be able to bring a product shot or a short brief, see an editable ad, adapt it for multiple placements, and take a usable file away in one sitting. Moving from that file to scheduled, confirmed distribution is a first-class path. Existing users retain detailed video creation, the full editor, uploads, account settings, history, analytics, calendar, provider controls and multi-platform receipts.

**Baseline** • The working branch starts from the shipped commit `94bc5ed`. New creative work opens in an empty campaign library. Keep saved account data, connectors, provider settings, migrations, queue, renderer and delivery safeguards. Remove old animation examples from the normal user experience and new account provisioning. Do not migrate or erase production data during development. The web app is called Verio Forge. Keep Verio as the project and repository name, retain the .verio file extension and preserve the calendar and MCP identifiers. The app uses the folded Tangerine V identity. The client is desktop web only. Vertical video and mobile-sized ad placements remain available.

## What the market offers

Reviewed on 29 December 2026. These sources describe vendor capabilities. We have not compared paid accounts or return on spend on the same briefs. Each row identifies a product decision or a benchmark still open for evaluation.

| Product and primary evidence | Capability observed | Implication for this build |
| --- | --- | --- |
| [Adobe GenStudio creation](https://business.adobe.com/products/genstudio/performance-marketing/creation) and [review](https://business.adobe.com/products/genstudio-for-performance-marketing/brand-compliance) | Asset reuse, locked elements, approved text fragments, model choice, localization and reviewer routing | Keep logo, disclosure and brand style separate from generated photography. Reset review when a design changes. |
| [Celtra](https://celtra.com/platform/agentic-workflows/) | Brief to creative, versioning per market, brand rules and feedback to planning | Preserve source decisions and actual outcomes so a strong version can seed the next campaign. |
| [Canva Bulk Create](https://www.canva.com/help/bulk-create/) and [bulk resize](https://www.canva.com/help/bulk-resize-canva-sheets/) | Row and column mapping to design elements and multiple sizes | Support a spreadsheet, show the fan-out first, export stable variant names and a manifest. |
| [Bannerflow](https://www.bannerflow.com/solutions/channels/social-media) and [retail implementation](https://www.bannerflow.com/customers/how-boozt-manages-fast-moving-retail-campaigns-with-a-lean-creative-workflow) | Feed changes drive price, artwork and localized creatives across media | Template the copy independently from the crop. Live inventory synchronization would need a connector. |
| [Smartly](https://www.smartly.io/product-features/image-and-video-templates) | Shared image and video templates, lockable layers, voice and animation | Turn an existing still into a timed sequence without re-entering the brief. |
| [Hunch](https://help.hunchads.com/en/articles/17674528-video-ads-with-cpv-in-hunch-light) | One video template becomes multiple catalog creatives across aspect ratios | Support products, services and regional offers equally. Avoid a catalog prerequisite. |
| [Abyssale](https://www.abyssale.com/features/html5-ads-creator) | Animated display exports, network-specific packaging and file budgets | Include actual display sizes and check output weight. Network certification remains specific to each delivery channel. |
| [Creatify](https://creatify.ai/features/url-to-video) | Product link ingestion, script alternatives, avatar-led spots | Give a product page, uploaded media and a typed pitch separate paths into an editable creative. |
| [HeyGen](https://www.heygen.com/avatars/ugc) | Presenter videos, hook testing, translation and lip sync | Keep optional presenter and video providers accessible. Require human review before using a person or endorsement. |
| [Photoroom](https://www.photoroom.com/batch) and [Flair](https://flair.ai/resources/faq) | Product staging, scene replacement, templates, consistent catalog treatments | Allow reuse of an untouched uploaded image, focal-point changes, optional AI art direction and design variants. |
| [Runway references](https://help.runwayml.com/hc/en-us/articles/40042718905875-Creating-with-Gen-4-Image-References) | Reusable subject and scene references | Use reference images deliberately and preserve the original alongside generated takes. |
| [VEED](https://www.veed.io/tools/ai-ad-generator) | Photo, text or footage inputs, editable video and voice | Show actual timing, preview, narration and export without requiring a separate authoring app. |
| [Pencil](https://help.trypencil.com/en/articles/12010889-how-do-pencil-s-ai-models-use-my-brand-library) | Brand information supplied to copy models | Carry voice into copy prompts and brand decisions into layout, color, logo and review. |
| [AdCreative.ai](https://www.adcreative.ai/ai-ad-generator) | Ad copy, product staging, competitor research and pre-spend scoring | Report only measurable checks and user-supplied results. Never imply an untrained prediction is real. |
| [Marpipe](https://www.marpipe.com/blog/best-practices-for-testing-ad-creative) | Separate variables for structured testing | Compare variations with stable IDs and keep the other elements fixed when testing a hook. |
| [Motion](https://help.motionapp.com/en/articles/8757784-understand-video-drop-off) | Connect drop-off data to story decisions | Keep performance telemetry, provide a way to compare variants and use real results for iteration. |
| [Google Ads Asset Studio](https://support.google.com/google-ads/answer/17263263?hl=en) | Prompt and page inputs, brand references, per-scene adjustments, deployment to ad groups | Let the user choose the words and photography, review the storyboard and approve before delivery. Google Ads campaign submission is a separate integration. |
| [TikTok Symphony](https://ads.tiktok.com/resources/help/article/how-to-translate-and-dub-videos-with-symphony-creative-studio?lang=en) | Review the source and translated scripts, then preview a dub | Side-by-side copy, transcript and alt text for a new market. Keep disclosures unchanged, mute old speech, record another take. Automated lip sync is an open gap. |
| [Pippit](https://www.pippit.ai/tools/one-click-video-solution) | Product links and uploaded media to social videos, product linking in publishing | Carry the destination with the product across sizes, ZIP manifests and post previews. Shopping platform tags require a connector. |
| [Amazon Ads](https://advertising.amazon.com/generative-ai-ad-solutions) | Product-led visual and video generation | Offer an original asset, a separate generated take and a clean photography export. Preserve labelled product packaging by reusing the uploaded original. |
| [Buffer](https://support.buffer.com/en-us/articles/managing-and-approving-draft-posts-57li7M8tDA) | Drafts, requests for review and permissions by channel | Make approvals revision-specific. Ask for channel consent against the reviewed version and keep a record of each posting outcome. |

### Desktop editing and delivery benchmarks

| Product and primary evidence | Capability observed | How to test Verio Forge |
| --- | --- | --- |
| [Creatomate](https://creatomate.com/docs/api/preview-sdk/rendering-the-final-video) | The interactive preview and the server render share a video definition and engine. | After a late edit, compare the actual browser canvas, downloaded draft and decoded master at the same frame numbers. Include long headlines close to a line break. |
| [Adobe Express](https://helpx.adobe.com/express/web/publish-and-share/share-to-social-media/optimize-your-design-for-social-media-using-social-safezones.html) | Placement guides help align content during editing and disappear on export. | Enable guides, step to a cut, save a picture and inspect the exported frame. Confirm the overlay is absent and check the offer against the actual placement. |
| [CapCut](https://www.capcut.com/resource/import-and-edit-an-srt-file-in-capcut-then-export-it-back-as-srt) | Desktop imports timed SRT cues as editable captions. The web editor also exports corrected SRT files. | Change one cue at a cut. Export and reopen the SRT, then compare speech, wording and frame timing. Verify that switching off visible captions keeps the SRT. |
| [Descript](https://help.descript.com/export-and-share/timeline-exports) | Its timeline export preserves media, edit decisions and source timecode for compatible editors. | Compare time to rebuild and adjust six cuts. Verio Forge supplies numbered clips, separate audio, SRT and a cut list. A native editor timeline with original source timecode remains a gap. |

## Distribution evidence

- [LinkedIn video](https://business.linkedin.com/advertise/ads/sponsored-content/video-ads/specs) documents 9:16, 4:5, 1:1 and 16:9. Its [single image guide](https://business.linkedin.com/advertise/ads/sponsored-content/single-image-ads/specs) includes 1200 × 628 and square formats. Use an adaptive layout per shape.
- [TikTok In-Feed](https://ads.tiktok.com/resources/help/article/tiktok-auction-in-feed-ads?lang=en&redirected=2) recommends vertical and explains that overlays vary with device, caption and add-ons. Label the framing guide as approximate. [Posting guidance](https://developers.tiktok.com/docs/en/content-sharing-guidelines?enter_method=left_navigation) requires review and consent. Keep drafts, privacy choices and explicit confirmation.
- [Google uploaded display specs](https://support.google.com/google-ads/answer/1722096?hl=en) distinguish image weight, animated GIF requirements and HTML5 packages. [Responsive display](https://support.google.com/google-ads/answer/17090561?hl=en) uses separate assets. Supply clean photography separately from finished ads.
- [FTC advertising guidance](https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business) stresses support for objective claims. Provide industry-specific review prompts, keep disclosures intact and leave legal decisions to reviewers.
- [YouTube upload documentation](https://developers.google.com/youtube/data/reference/rest/v3/videos/insert) and [TikTok Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-get-started) describe channel-specific authorization. A successful render, an accepted upload, a scheduled item and a published post are distinct events.

## Execution checklist

### Foundation and discovery
- [x] Inventory the shipped production path, identify the actual checkout, coordinate rename and isolate the branch.
- [x] Research design, automation, generative media, approvals, testing and distribution using primary sources.
- [x] Create a clean campaign workspace. Retain every advanced production, account, admin and publishing capability.
- [x] Use original, reusable template artwork. Isolate examples from user projects and measured results.

### Create and adapt
- [x] Accept a brief, a product link, uploaded assets and editable starting designs. Separate still, animation and video.
- [x] Provide industry-specific starting points, editable messaging, goal, audience, action and review prompts.
- [x] Offer branded layout, typography, palette, media placement, saved kits, logo and exact disclosure controls.
- [x] Build real playback with editable scenes, footage, audio and motion. Keep the detailed provider-driven workflow.
- [x] Generate and compare alternatives, adapt across placements and support localized catalog rows.
- [x] Persist per account with visible save, conflict and error recovery. Include revision, duplicate and delete actions.

### Deliver and improve
- [x] Export stills, animated display and video with measured dimensions, duration and readable copy. Verify decoded files.
- [x] Preserve quality gates and hand off finished short videos directly to multi-destination review. Preserve external uploads.
- [x] Preserve scheduling, retry, receipts and channel analytics. Provide measurable, reusable variant results.
- [x] Exercise keyboard, laptop and wide desktop layouts, auth boundaries, disconnected providers and failures.
- [x] Run build, typecheck, unit, render and browser tests. Record limits, support instructions and evidence.
- [x] Offer a local [editing kit and return path](OPENREEL.md) with frame-aligned clips, audio stems, an optional title layer, editable SRT, a cut list and a manifest limited to public-facing information. A returned file receives new QA without an inherited publishing decision.

## Success criteria and constraints

Measure a first ad, an actual cross-format package and a verified multi-destination handoff on isolated data. Record manual steps and output characteristics. Paid generation, creator account approvals, social posting, spend and release are independent from local validation. A product comparison cannot establish superiority on untested vendor features. Live ad buying, audience bidding, enterprise DAM synchronization, jurisdiction-specific legal approval and performance model accuracy require their own integrations and evidence.

## How to compare finished work

Use the same approved assets, price, copy, music rights, required wording and review changes for each tool. Record the product tier, paid credits, attempts, manual edits and elapsed time from brief to approved output. Keep production time, approval time and time waiting on a platform separate. Where a tool needs a second editor or delivery service, include its cost and steps.

| Brief | Compare | Inspect the delivered result |
| --- | --- | --- |
| Retail offer in three markets | Time to change one price and one destination, and regenerate only affected ads | Check the 36 files against the three source rows. Verify currency, crops, links, labels and alternative text. |
| Six-second product spot | Time to keep the actual label legible across three shapes and replace the voice | Decode the first and last frames. Check the logo, product color, word highlighting, spoken offer and level of the music under speech. |
| Narrated travel promotion | Effort to reuse a six-shot storyboard, then move one cut in another editor | Inspect both sides of the cut in the final file. Review sound, visible wording and the measured video report. |
| Service promotion with required wording | Time for a second reviewer to request a change, verify the revision and approve | Confirm the prior approval cannot authorize the changed version. Compare the final ad and drafts with the approved terms. |
| Short-form distribution | Effort to publish only to selected destinations and recover one failed delivery | In a separately authorized pilot, compare file identity, copy, visibility and receipts per destination. Exclude already successful posts from retries. |

The end-to-end test is whether an editor can keep a source asset, copy, approval and delivered file in agreement through a late revision. A number of generated alternatives alone does not measure that outcome.

## Desktop verification

The [creator guide](CAMPAIGN_GUIDE.md), [screen inventory](UI_CHECKLIST.md) and [test guide](TESTING_GUIDE.md) cover the desktop web app. A mobile-sized output such as a 320 × 100 banner is an advertising placement. The editing experience targets desktop browsers from 1024 pixels wide.

| Exercise | Observed result | Scope of the evidence |
| --- | --- | --- |
| Compare placements | Two placements shared one playhead and one voice. An approved still kept its size and approval with no campaign write. | [Desktop comparison](../e2e/campaign-comparison.spec.ts) in Chromium, Firefox and WebKit. A 1,440,078-byte WAV came back unchanged after saving and reopening a local campaign in each browser. |
| Colour in the frame inspector | On a BT.601 upload, WebKit's error at frame 656 fell from 4.43 to 2.27 levels per channel against FFmpeg. | The [inspection check](../e2e/support/masterReview.ts) requires less than 4 at 180 × 320. This comparison covers the saved picture. Check the native player separately. |
| First ad from a typed offer | Three fresh guest sessions produced editable coffee ads in 0.43–0.63 s and downloaded 1200 × 1200 PNGs in 1.70–2.04 s. | Local scripted Chromium, 1024 × 720, from pressing **Create ad** after entering the brief. Includes the scripted export clicks. Excludes page load, human decisions, network latency and paid generation. |
| Coverage | 28 named industries plus Other, three media types and twelve placements give 1,044 combinations. | [Layout test](../src/utils/campaignLayouts.test.ts) draws the midpoint of every scene and checks the layout. New copy, photographs and claims still need review. |
| Industry collection | In the offline editor, 11 still designs, 9 animations and 8 silent video projects were exported as editable drafts. Each produced a 1080 × 1350 PNG. | Opened each draft in a fresh tab and compared a second PNG byte for byte. Motion examples were played and captured at 1.5 seconds. All 28 matched. |
| Readability | A check against the rendered background flagged 16 examples across six starter designs. We moved their copy and adjusted one additional portrait crop. The updated 116 placement previews passed. | [Starter test](../src/utils/campaignLayouts.test.ts) samples solid text pixels at 1.5 seconds on portrait, square, story and link ads. It flags samples where over 5% fall below 3∶1 contrast. It does not certify accessibility or inspect every frame. |
| Catalog launch | Élan produced 36 PNGs, a manifest and a nine-page proof across the original, Paris and Roma rows. All three reopened from a single editable file. | Dimensions and filenames, individual destination links and alternative text were checked. The example URLs are placeholders. |
| Editing kit | A three-second animation produced 90 silent picture frames and one matching transparent PNG at each of the twelve sizes, including 3840 × 2160. Each archive included a timed SRT. | Measured the decoded clips, checked the PNG alpha channel and inspected the recombined frames. Separately tested VP9/WebM at 300 × 250, 1080 × 1350 and 1080 × 1920 with browser AVC encoding disabled. |
| Independent reproduction | With the standalone editor offline, a fresh export reproduced all 36 catalog PNGs and the CSV byte for byte. The three regenerated OpenReel clips matched all 900 decoded picture frames. | The H.264 containers differed. The title PNGs, narration WAV, subtitle text, cut list and manifest matched exactly. No external requests. |
| External editor | Two 30-second OpenReel exports, one clean and one layered, returned through the upload dialog. Both failed bitrate and volume checks on the first upload. Both repaired copies passed all eight automated measurements. | [Recorded measurements and timing limits](OPENREEL.md). The three visual checks remain explicit. The external editor moved one matched picture and title cut by a frame. |
| Preview accuracy | The 300 × 250 PNG matched the live canvas across the entire 140-pixel text column. A 9:16 title at the line-break boundary stayed on the same lines in the live preview and the decoded master. | [Campaign typography](../e2e/campaign-typography.spec.ts) and [master comparison](../e2e/support/previewParity.ts). At frame 600 the average difference per RGB channel was 2.78 out of 255. On the 270 × 480 comparison, 0.625% of pixels changed by over 48 levels on any channel. The existing limits are 5 and 2%. |
| Inspect a cut | The returned file contained 900 pictures. Its audio tail did not create an extra frame in the inspector. The 1080 × 1920 PNG of frame 656 was identical with guides on and off. | Independently decoded the video with FFmpeg. The saved picture differed by 2.21 levels per RGB channel from frame 656, compared with 26.80 from frame 655, measured at 180 × 320. [Browser check](../e2e/support/masterReview.ts). |
| Publishing handoff | A narrated 6-second spot selected YouTube and Instagram only. The returned 30-second edit retained its disclosure in drafts for YouTube, TikTok, Instagram and Facebook. | Local test accounts with simulated readiness or disconnected channels. No platform delivery, scheduling on a live account or advertising spend. |

### Playback and export checks

The campaign player follows the audible voice, or the soundtrack when there is no active voice. Without an active recording it advances on elapsed time. This keeps a delayed redraw from repeatedly seeking an uninterrupted take. A [browser regression check](../e2e/campaign-comparison.spec.ts) advances a real WAV track while comparing two sizes. [Timing checks](../src/utils/campaignPlayback.test.ts) cover trims, playback speed, a looping recording and the tail after speech.

The packaged gallery contains a 28.7-second travel master with synthetic speech and music, a 6-second product spot with synthetic speech, and a 30-second external edit with synthetic narration. The latter two have no music. All 1,940 H.264 pictures and the AAC tracks decoded without errors. The compact GIF and HTML display examples are silent.

The offline editor reopened the same editable still in desktop Chrome 159, Firefox 162 and WebKit 27.2 on Linux. Each produced a 1200 × 1200 PNG and played the narrated project with its waveform. A separate six-second video export in each browser produced 180 pictures at 1080 × 1920 and 48 kHz sound. These checks cover the engines and encoders on this host. A macOS Safari release and live platform uploads need their own tests.

| Saved video | Chrome playback | Firefox playback | WebKit playback |
| --- | --- | --- | --- |
| Chrome WebM, VP9 and Opus | Complete | Complete | Complete |
| Firefox WebM, VP9 and Opus | Complete | Complete | Complete |
| WebKit MP4, H.264 and AAC | Complete | Complete | Complete |
| Server MP4, H.264 and AAC | Complete | Complete | Complete |

All twelve playbacks reached the end with sound enabled. FFmpeg reported an Opus packet header warning at end of input for WebM on this host. The same warning appeared on a six-second silent WebM made entirely by FFmpeg 8.0.1, which decoded to exactly 288,000 audio samples per channel. Both browser WebM files yielded all 180 video frames and 301 audio frames. Check downloaded files in the intended player.

The initial WebKit export repeated audio timestamps and placed speech about 85 ms late. The [browser exporter](../src/campaign/exportAudio.ts) now supplies one codec frame per input buffer. When an AAC track starts late, it measures the offset with a local test signal and compensates for leading and trailing samples. Five timing markers, including one at 2.99 seconds in a three-second file, landed on their original samples after decoding both mono and stereo AAC. Chrome and Firefox retained identical decoded sound to their respective earlier exports. The [longer timing check](../e2e/check-export-audio.mjs) passed in Chromium 160, Chrome 159, Firefox 162 and WebKit 27.2. In each engine, all ten markers landed at the intended samples in both the 65-second mono and the 90-second stereo file. See the [desktop test procedure](TESTING_GUIDE.md#check-the-downloaded-recording).

### Signed-in desktop preview

In AI Animator and Video Producer, **Expand** opens a larger picture with scene selection, single-frame seeking, captions and on-screen text. Both views share the same media and playhead. Editors can save the clean 1080 × 1920 frame with guides still visible in the editor. The separately marked review PNG ends in `-guides.png`. Drafts and masters omit the guides.

The [three-browser check](TESTING_GUIDE.md#check-the-preview-in-three-browser-engines) exercises a two-color film with an embedded voice. It checks the opening picture, seeks in both directions, a saved PNG, a silent draft and the separate clips in an editing kit. The narrated case compares the live preview with a checked 1080 × 1920 master and a 540 × 960 draft at five points each. FFmpeg supplies raw RGBA samples to keep a tagged intermediate PNG from applying another color conversion.

In a separate [Linux playback test](TESTING_GUIDE.md#measure-the-sound-coming-out-of-the-browser), an isolated audio output recorded local narration over a film with a 1,900 Hz test signal. In Chromium, Firefox and WebKit, every sample in both muted intervals was zero. The selected narration returned twice. A second player then reproduced the test signal from the same film. This checks the next video's sound when the system remembers volume across players.

### Local build and delivery limits

The [default compositor](../server/jobs/config.ts) shares its drawing code with the production preview. The release merged in PR #50 at `c17d13827160` has the same tree as the tested candidate `879b8ea32be1`. It removed the Remotion runtime and build dependencies. Install from its lockfile and leave `RENDER_ENGINE` unset. An explicit `RENDER_ENGINE=remotion` now stops startup with a configuration error. Previously approved masters keep their recorded engine and [remain eligible for publishing](../server/provenance/chain.test.ts) while their source revisions and checks remain current.

The renderer handoff recorded a passing build, 1,654 unit and integration checks and 123 Chromium tests in three isolated groups. A separate clean install verified startup, the earlier engine metadata, the Presenter-to-jobs path and both real OpenReel returns. Each returned edit still needed a new File QA report. No live channels were used.

**Release recovery.** Campaigns and creative templates use migrations `0015` and `0016`. The [startup check](../server/db/migrate.ts) refuses databases with unknown migrations. The [deployment script](../scripts/deploy.sh) switches application files back on failure, but the database keeps any applied migrations. For future schema changes, test recovery with a build that recognizes the migrated database before switching production.

The earlier comparison below used an archive of application commit `f0568c6a830b`, isolated PostgreSQL 17 databases, local test accounts and `RENDER_ENGINE` unset. Both renderers were packaged at that point, so the counts include tests that required the retired engine.

| Verification before renderer removal on 29 December 2026 | Result |
| --- | --- |
| Type check and production build | Both passed. Compared the local web assets and standalone editor byte for byte with the archive build. |
| Unit and integration checks in `npm test` | 1,680 passed, zero skipped. |
| Render suite | 104 passed, zero skipped. Includes recovery after interruption, safe-zone compression, the two engine comparisons at 30 and 65 seconds, and the generated-film path. |
| Chromium desktop suite | 123 passed in 18.6 minutes, including both keyboard journeys and all three preview parity tests. The automated accessibility scans reported no findings. There are no axe waivers. Human review remains separate. |
| OpenReel upload replay | Verio Forge blocked both original edits, clean and layered, for bitrate and loudness. Both optimized copies passed all eight measurements. Three visual checks stayed visible for review. The four platform drafts retained the supplied copy and required wording. |
| Offline delivery | Extracted and verified 68 preview entries and 59 industry entries. Reopened all 28 packaged projects. Gallery and editor checks completed without external requests. |

Vite warns about the signed-in app bundle at 1.71 MB before transfer compression, about 456 kB with gzip. The sign-in page loads that bundle on demand. The [testing guide](TESTING_GUIDE.md#reproduce-a-desktop-verification-run) covers the browser environment and the difference between the standard external-edit test and a real OpenReel file.

### What remains to verify outside the local studio

- Test the approved provider accounts, source permissions, budgets and real delivery receipts in a separately authorized pilot. Compare first usable output, revisions, delivery reliability and cost on the same briefs before claiming an advantage over other tools.
- For advanced storyboard videos, preflight rejects unsupported writing systems before paid work. Chinese, Japanese and Korean need bundled fonts and caption breaking for text without spaces. Check translated campaigns in their own target browsers.
- Keep paid media bidding, automated policy approval, enterprise asset synchronization and return-on-spend prediction separate from the measured production and publishing features above.
