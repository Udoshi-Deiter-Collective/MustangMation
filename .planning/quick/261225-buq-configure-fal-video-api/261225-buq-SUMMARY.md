# fal video API

Studio uses the existing five text-to-video models and server-side FAL_KEY. Queue polling honors trusted fal links and falls back to the stored request ID on resume. Permanent refusals stop polling. Account restrictions are distinguished from exhausted credits.

The local Studio connectivity check returned connected from the read-only pricing endpoint (HTTP 200). Paid generation and deployment were outside this check.

- `npm run lint` passed.
- `npx --no-install tsx --test server/videoProviders/videoProviders.test.ts src/utils/wholeVideo.test.ts server/jobs/sceneClipHandler.test.ts server/adminProviders.test.ts` passed all 46 tests.
