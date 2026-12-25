# Quick task 261225-bnh: Stage 2 Export manifest button back in the action bar

**Why:** e31220a moved "Export manifest" from the Stage 2 bottom bar into the "More" menu at the top of the page. The operator looks for it in the bottom bar and read the move as the button being removed.

**Change**
1. `src/components/Stage2ScriptWriter.tsx`: show "Export manifest" as the action bar's one secondary button, once a script exists; remove the "More" menu entry so there is one way in.
2. `e2e/video-generation.spec.ts`: click the button instead of the menu entry.

**Check:** `npm run lint`; `npx playwright test e2e/video-generation.spec.ts`.
