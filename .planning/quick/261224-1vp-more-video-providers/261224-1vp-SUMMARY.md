# Summary: more providers for the whole-video mode

Done as planned. Stage 3 offers the models of every connected provider: Runway, Higgsfield, fal.ai, Google Omni and OpenArt.

- One adapter per provider in `server/videoProviders/`; `server/providerTasks.ts` holds the shared submit and polling rules, and `server/runwayTasks.ts` now uses them too.
- Google Omni is filmed in up to three paid steps. Finished steps are kept; a retry with steps left needs a confirmation, and a restart does not buy them (`chargesOnResume`).
- Higgsfield submits carry an idempotency key, so a lost answer is asked for again without a second charge.
- Downloads from providers that do not publish their delivery hosts are limited to public https addresses, checked by DNS and again after each redirect.
- Migration 0012 (unreleased) also widens the provider task id check to 255 characters.

Not verified: no paid video has been made with any provider. Requests were checked against each provider's documentation and simulated servers; the addresses were confirmed to exist without a key. OpenArt's model names are matched at run time, because its list needs an account.
