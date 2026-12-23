# 261223-vgn: generate the video from the approved storyboard

**Status:** deployed 2026-12-23 (PR #31, release 36a36a7). Production routing is Google Omni and the owner's default style is `anime-90s`. One live clip (#015 scene 1, 3 s) came back inline at 1080x1920, 24 fps, in 33 s. It drew "Electric Coral #FF4D6D" on screen, so brand colour names and codes are now stripped from the prompt (fix/omni-colour-names).

- Migration 0011 adds `visual_styles` and `visual_style_settings`. `GEMINI_VIDEO_MODEL` is optional.
- A clip is judged on storyboard content, not prompt wording or model, so prompt changes do not make clips stale (`server/provenance/clips.ts`).
- An Omni call is never resubmitted on its own once Google may have charged (`server/omniVideo.ts`).
- Masters made from clips do not get an automatic "proof before 5 s" check: the figure is in the footage, not in a drawn layout.
- With Omni selected, autopilot does not buy a separate voiceover.
- Editor-facing 4xx job errors now show their text (the failed #015 render hid it).

