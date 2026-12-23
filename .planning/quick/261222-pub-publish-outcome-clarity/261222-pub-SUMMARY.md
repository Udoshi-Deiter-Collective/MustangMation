# 261222-pub: say what is live after publishing

**Status:** complete on `feature/publish-outcome-clarity`. No migration; publishing behaviour and defaults are unchanged.

- `src/utils/publishOutcome.ts` holds the wording and rules. `/api/settings/summary` now includes `publishDefaults`.
- The studio cannot see a video made public on the platform, so a receipt keeps the state it had when uploaded. The reminder does not block Mark published.
