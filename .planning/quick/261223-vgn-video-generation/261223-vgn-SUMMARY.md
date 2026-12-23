# 261223-vgn: generate the video from the approved storyboard

**Status:** complete on `feature/video-generation` (stacked on 261222-pub). Not deployed. No live Google Omni call has been made.

- Migration 0011 adds `visual_styles` and `visual_style_settings`. `GEMINI_VIDEO_MODEL` is optional.
- A clip is judged on storyboard content, not prompt wording or model, so prompt changes do not make clips stale (`server/provenance/clips.ts`).
- An Omni call is never resubmitted on its own once Google may have charged (`server/omniVideo.ts`).
- Masters made from clips do not get an automatic "proof before 5 s" check: the figure is in the footage, not in a drawn layout.
- With Omni selected, autopilot does not buy a separate voiceover.
- Editor-facing 4xx job errors now show their text (the failed #015 render hid it).

**At rollout:** the saved production routing is `runway`; switch it to Google Omni. Set the owner's default style to `anime-90s`. Confirm with one paid clip that the key has Omni access and 1080p arrives.
