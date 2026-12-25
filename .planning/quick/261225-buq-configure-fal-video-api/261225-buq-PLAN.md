# Configure fal video API

1. Reuse the server-side fal adapter, existing five video endpoints, and server environment loader. Keep credentials out of browser code and version control.
2. Retain the request ID before polling. Use returned status and result URLs only after validating their origin against `https://queue.fal.run`. Derive trusted URLs from the model and request ID for resumed jobs or missing links. Never repeat an ambiguous paid submission.
3. Stop on HTTP 403. Distinguish exhausted balance from other account locks and permission failures.
4. Test returned links, foreign origins, resumed jobs, and refusal handling with `npx --no-install tsx --test server/videoProviders/videoProviders.test.ts`. Run `npm run lint` and verify connectivity with a read-only pricing request. Skip paid generation.
