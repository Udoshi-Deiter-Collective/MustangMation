# 261223-vgn: generate the video from the approved storyboard

**Status:** deployed 2026-12-23 (PR #31, release 36a36a7). Production routing is Google Omni and the owner's default style is `anime-90s`. One live clip (#015 scene 1, 3 s) came back inline at 1080x1920, 24 fps, in 33 s. It drew "Electric Coral #FF4D6D" on screen, fixed in PR #32.

- Migration 0011 adds `visual_styles` and `visual_style_settings`. `GEMINI_VIDEO_MODEL` is optional.
- A clip is judged on storyboard content, not prompt wording or model, so prompt changes do not make clips stale (`server/provenance/clips.ts`).
- An Omni call is never resubmitted on its own once Google may have charged (`server/omniVideo.ts`).
- Masters made from clips do not get an automatic "proof before 5 s" check: the figure is in the footage, not in a drawn layout.
- With Omni selected, autopilot does not buy a separate voiceover.
- Editor-facing 4xx job errors now show their text (the failed #015 render hid it).


**Correction (fix/style-applies-to-video):** the style first belonged to the storyboard, so choosing one meant regenerating it, and storyboards without a style produced flat 2.5D clips whatever the account default was. The style is now `stage4.videoStyle`, chosen in 3D and applied only to the Omni clips; absent means the account default. The storyboard is always 2.5D. An old `stage3.visualStyle` is ignored.

**Opening line and full frame (fix/clip-start-and-full-frame):** #015 failed "First spoken word" because wind hid the pause before the narrator, so nothing was trimmed. The opening scene now finds the line the way QA does. The prompt no longer asks for a simple lower third, which Omni seems to have drawn as a blank strip.

**Storyboard and video kept apart (fix/storyboard-keeps-drawings):** the storyboard always shows its 2.5D drawings, also for topics with an uploaded master. Omni clips, with redo and out-of-date labels, live in 3D. A 400 from Omni is no longer retried automatically: Google answered one after 48 s of work, so it may be billed.
