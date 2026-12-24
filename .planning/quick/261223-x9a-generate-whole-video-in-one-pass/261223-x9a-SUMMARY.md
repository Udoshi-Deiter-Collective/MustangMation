# 261223-x9a: generate the whole video in one model pass

Branch `feature/full-video-one-pass`. Not deployed. No live provider call was made: the Runway account has no credits.

## What changed

- Admin, Video generation has a new choice, "Full video in one pass (Runway)", which is the default wherever no choice has been saved. A saved choice stays as it is.
- Stage 3 (3D) makes one video for the whole storyboard with Muse Video 2, PixVerse V7 or HappyWan. It shows the price first, checks that the storyboard fits the model, and keeps earlier takes to switch back to.
- The model supplies the picture. Stage 4 adds the voiceover, captions and brand mark, and changes the picture's speed by at most 15% to match the storyboard's length.
- When a storyboard has both a whole video and scene clips, the one asked for last in Stage 3 is used, and Stage 4 can switch between them.
- Retrying a paid Runway job after a lost download now always collects that job's own result (this also applies to Runway and Veo scene clips).
- New durable job and artifact kind `video` (migration 0012). Runway submit, poll and cancel code is shared with scene clips in `server/runwayTasks.ts`.
- A video goes out of date when a scene's action or timing, the style or the characters change. Narration edits do not affect it.
- MCP: new `generate_video`.

## Limits to know

- No model makes 62 to 68 seconds in one pass. PixVerse V7 makes 60, which is slowed about 8% for a 65-second video, and its prompt limit is 2,048 bytes. Topic 050 (14 scenes) was about 190 characters over on 2026-12-24.
- Prices and limits in `src/utils/wholeVideo.ts` are copied from Runway's December 2026 pages.
- Whether one pass really keeps people and objects consistent is still to be judged on a first paid video.

- A video made over MCP does not save the style on the topic, as with scene clips: changing the account's default style afterwards puts it out of date.

## Before using it in production

1. Add credits to the Runway developer account.
2. Deploy with the migration: `scripts/deploy.sh <ref> --migrate`.
3. In Admin, set Video generation to "Full video in one pass (Runway)". Production has Google Omni saved.
