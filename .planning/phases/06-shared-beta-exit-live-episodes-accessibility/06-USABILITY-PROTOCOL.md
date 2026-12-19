# Phase 6 Usability Protocol (A11Y-03)

Covers decisions D-14, D-15 and D-16. The run produces completion rate and time per task for a small group of real editors, plus severity-rated findings.

## Participants and setup

- 3-5 UDC collective members, recruited by the user.
- Each participant gets their own named editor account via Admin -> Users & access -> Invite (Phase 3). No shared accounts.
- Each account works in its own workspace, seeded with the sample library. The practice topic is the Topic 013 sample run.
- Sessions are one-to-one, 30-40 minutes, in a desktop browser.
- One participant also repeats tasks T2 and T7 in a 390 px wide window (the BETA_READINESS gate asks for one mobile size).
- Production accounts are used, so the cost rule below is binding.

## Consent script (read aloud)

"Thanks for helping. We are testing the studio, not you. I will give you seven tasks and watch. I will take notes, and the app keeps its normal timestamps of what you do. There is no screen recording and no audio recording. Your results are written up anonymously as P1 to P5, with no names or emails. You can stop at any time. Is that OK?"

Proceed only on a verbal yes.

## Cost rule

No task may trigger a paid provider call. Practice material is the Topic 013 sample in the participant's own workspace.

Before T5, the facilitator checks the narration line in Stage 4 (Video Producer). If it does not read a saved voiceover or the local studio voice, T5 is replaced by "open the File QA report of the existing master". Note the replacement on the sheet.

Do not ask anyone to click "Mark published". Do not generate new AI content that spends credits. If a participant starts a paid action, stop them before confirming it.

## Think-aloud prompt (read verbatim)

"Please say what you are looking for and what you expect to happen as you go. I can't help during a task, but I'll answer questions afterwards."

While they work, use neutral prompts only, such as "What are you looking for?" or "What did you expect?". Do not point, hint, or confirm. A hint, if given, is recorded as "Completed with help".

## Tasks

Read each task's wording exactly. Each task has an 8-minute cap.

- T1 Accept the invite and sign in. Success: signed in and on The List. App evidence: `user.activated`, `auth.sign_in`.
- T2 Open the Topic 013 practice topic from The List. Success: the topic's workspace is open. Time: facilitator.
- T3 In AI Script Writer, add a source to one unsourced stat. Success: the stat shows a source. Time: facilitator.
- T4 Approve the storyboard in AI Animator. Success: approval recorded. App evidence: `approval.granted` (stage storyboard).
- T5 Render the master in Video Producer and open its File QA report. Success: the report is open. App evidence: `job.render.created` -> `job.render.succeeded`.
- T6 Correct one caption word timing and save. Success: the saved timing differs from the original. Time: facilitator.
- T7 Review and sign off the claims in Publisher & Monitor. Success: claims signed off. App evidence: `approval.granted` (stage claims), `claims.acknowledged`.

## Outcomes and completion rate

Record one outcome per task per participant:

- Completed unaided.
- Completed with help (a hint was given).
- Not completed (gave up, or hit the 8-minute cap).

Completion rate = unaided completions / attempts. Report median time and range per task. Time source is the app timestamps where listed above, otherwise the facilitator's clock.

## Severity scale (Nielsen 0-4)

| Rating | Meaning |
| --- | --- |
| 0 | Not a problem |
| 1 | Cosmetic |
| 2 | Minor |
| 3 | Major |
| 4 | Blocker |

D-16 disposition: a keyboard blocker or a critical screen-reader failure on the sign-in to publish path is fixed in Phase 6 (gap closure). Everything else goes to the backlog with its severity.

## After the session

1. Run the timeline tool for the participant's window (read-only, window at most 4 hours):
   `USABILITY_DATABASE_URL=<read-only connection URL> npx tsx scripts/usability-timeline.ts --email <participant> --from <ISO> --to <ISO> --out <file.md>`
2. Remove any email address or name from the output, then attach it to the facilitator sheet as P#.
3. Copy times and outcomes into `USABILITY-RUN.md`.

## Data handling

Only facilitator notes and app timestamps are kept. No screen or audio recording. Committed files refer to participants as P1..P5 only.
