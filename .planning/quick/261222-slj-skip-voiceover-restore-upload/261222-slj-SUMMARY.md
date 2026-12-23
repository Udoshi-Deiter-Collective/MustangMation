# 261222-slj: skippable voiceover, restore lost uploads

**Status:** complete on `fix/stage4-skip-voiceover-restore-master`; not pushed, merged or deployed. No migration.

## Why #014 was stuck
- Its upload (`VID_014_external_c02316e2.mp4`) passes all 11 file checks, but the run had no `masterRender`, so Stage 4 asked for a studio render.
- Most likely cause: a storyboard edit before 3a0d03c, which stopped storyboard edits dropping uploads but did not repair affected runs. The exact edit is not in the audit log.
- `masterCurrent` was always false for uploads, so restoring the record alone would not have unblocked it.

## What changed
- Skip voiceover: the approval shows Skipped and no longer holds up Master. A stale take is ignored by renders; a matching take is still used, so narration is not paid for twice.
- An active uploaded master skips the voiceover automatically and counts as current.
- Restore uploaded master: `POST /master/requalify` re-measures the file and rebuilds the run's record from the server's artifact row. Audited with `restored: true`.
- The corner-emblem checkbox no longer drops an uploaded master.
- Auto-regenerate is hidden for uploads: it rewrites the script and storyboard, which cannot fix the file.

## Known limits
- Skipping does not make a silent render: a render with no current take still makes narration with the configured voice.
- A tab left open across the deploy must be reloaded; the old client rejects the new `skipped` state.
