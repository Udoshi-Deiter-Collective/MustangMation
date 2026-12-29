# Verio | Advertising studio

## Product decision

A creator should be able to bring a product shot or a short brief, see an editable ad, adapt it for multiple placements, and take a usable file away in one sitting. Moving from that file to scheduled, confirmed distribution is a first-class path. Existing users retain detailed video creation, the full editor, uploads, account settings, history, analytics, calendar, provider controls and multi-platform receipts.

**Baseline** • The working branch starts from the shipped commit `94bc5ed`. New creative work opens in an empty campaign library. Keep saved account data, connectors, provider settings, migrations, queue, renderer and delivery safeguards. Remove old animation examples from the normal user experience and new account provisioning. Do not migrate or erase production data during development. Claude supplied the Verio naming changes and the folded Tangerine V identity. This branch integrates both. The client is desktop web only. Vertical video and mobile-sized ad placements remain available.

## What the market offers

Review on 29 December 2026. These are vendor descriptions and help pages. No paid account bake-off or comparison of return on spend has been run. Each row identifies a product decision or a benchmark still open for evaluation.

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
- [ ] Run build, typecheck, unit, render and browser tests. Record limits, support instructions and evidence.

## Success criteria and constraints

Measure a first ad, an actual cross-format package and a verified multi-destination handoff on isolated data. Record manual steps and output characteristics. Paid generation, creator account approvals, social posting, spend and release are independent from local validation. A product comparison cannot establish superiority on untested vendor features. Live ad buying, audience bidding, enterprise DAM synchronization, jurisdiction-specific legal approval and performance model accuracy require their own integrations and evidence.
