# Quick Task 261220-i8z: Integrate Zernio as a publishing transport - Context

**Gathered:** 2026-12-20
**Status:** Ready for planning

<domain>
## Task Boundary

Add Zernio (zernio.com, formerly Late / getlate.dev) as an alternative publishing transport for the four existing
platforms (youtube, tiktok, instagram, facebook). The direct adapters in `server/publishers/{youtube,tiktok,meta}.ts`
stay untouched and remain the default. Zernio owns the platform OAuth connections (accounts are connected in the
Zernio dashboard), so the studio only holds one Zernio API key.

Out of scope: Zernio inbox/ads/analytics/webhooks, T+48h telemetry, in-app account-connect flow, changing the
publish gate / approval logic, AI-disclosure flags (direct adapters do not set them either).

</domain>

<decisions>
## Implementation Decisions

### Transport selection
- New `PublishingAccountConfig.transport: 'direct' | 'zernio'`. Validated in `parsePublishingConfig`.
- Default when never saved: `'zernio'` if the `zernio` credential is available from the environment (ZERNIO_API_KEY),
  else `'direct'`. A saved value always wins. Older saved settings without the key must load without error.
- `publishEpisodeToPlatform` routes to the Zernio adapter when transport is `'zernio'`, otherwise the existing switch.
  `instrumentFetch` / `trackProviderCall` wrapping stays; provider label for logs: `zernio:<platformId>` or keep
  `platformId` with operation `publish` — executor's choice, but provider logs must show Zernio was used.

### Credential
- `CREDENTIALS.zernio = { label: 'Zernio API Key', env: 'ZERNIO_API_KEY', category: 'publishing' }`. It is then
  saved encrypted via the existing Admin credential flow and shows in Admin → Publishing Platforms automatically if the
  UI iterates CREDENTIALS by category (verify; add it if not). Server-side only — never VITE_*.

### Account resolution
- Optional `PublishingAccountConfig.zernioAccountIds: Partial<Record<PublishPlatformId, string>>`, each a 24-char
  lowercase hex id (`/^[0-9a-f]{24}$/`), empty string clears. Validated in `parsePublishingConfig`.
- At publish time: use the configured id if set; otherwise `GET /v1/accounts` and pick the single active account whose
  `platform` matches. Zero matches → publishError(400, "Connect a <Platform> account in the Zernio dashboard…").
  Multiple → publishError(400, "…several <Platform> accounts in Zernio; choose one in Admin → Publishing Platforms").
- Platform readiness under `'zernio'` transport: `has('zernio')` for every platform (account presence is checked at
  publish time and by the connectivity check). Under `'direct'`: unchanged.

### Upload
- `POST /v1/media/presign {filename, contentType:'video/mp4'}` → `{uploadUrl, publicUrl}`; `PUT uploadUrl` with the
  file bytes and `Content-Type: video/mp4`, NO Authorization header (presigned). Then use `publicUrl` in mediaItems.
- Pin hosts with `assertTrustedUploadUrl`: uploadUrl must match `/(?:^|\.)r2\.cloudflarestorage\.com$/i`, publicUrl
  must match `/(?:^|\.)zernio\.com$/i` (observed live: uploadUrl host `*.r2.cloudflarestorage.com`, publicUrl host
  `media.zernio.com`).
- Upload once per `publishEpisodeToAll` call, not once per platform: share a memoized upload (keyed by filePath)
  across the platforms of one call.
- All fetches: `redirect: 'error'`, `AbortSignal.timeout(...)`, base URL `https://zernio.com/api/v1`,
  `Authorization: Bearer <key>` only to zernio.com.

### Post creation — one Zernio post per platform (keeps one receipt per platform)
`POST /v1/posts` with `publishNow: true`, `mediaItems: [{type:'video', url: publicUrl}]`,
`platforms: [{ platform, accountId, platformSpecificData }]`, `content` = platform caption:
- youtube: content = description (+ "Related: <link>" as today); platformSpecificData
  `{ title (≤100), visibility, categoryId: '27', madeForKids: false }`. visibility mapping identical to
  `publishToYouTube`: publish→public, draft→private, unlisted→unlisted, default→config.youtubeDefaultPrivacy.
  Receipt status mapping identical (unlisted → `unlisted_checking`, YouTube unlisted-first rule).
- tiktok: content = pkg.tiktok.caption; platformSpecificData `{ allowComment, allowDuet, allowStitch: true,
  contentPreviewConfirmed: true, expressConsentGiven: true, commercialContentType: 'none' }` plus mode mapping:
  draft or (default & tiktokDefaultMode==='inbox_draft') → `draft: true`, receipt `draft`;
  publish or direct_public → `privacyLevel: 'PUBLIC_TO_EVERYONE'`, receipt `published`;
  direct_private → `draft: true` with a message that TikTok-for-Business connections can only post videos publicly,
  so it went to drafts. Keep the ≤60 s Creator Rewards note from tiktok.ts.
- instagram: content = pkg.instagramReels.caption; platformSpecificData `{ shareToFeed: true }` (default → Reel).
  draft mode → publishError(400) "Instagram has no draft mode via Zernio" (direct adapter behaviour: check meta.ts and
  match it).
- facebook: content = pkg.facebookReels.caption; platformSpecificData `{ contentType: 'reel' }`; draft mode →
  `facebookSettings.draft: true` only if the OpenAPI FacebookSettings supports it, else match meta.ts behaviour.
- Response `{ post: { _id, status, platforms: [{ status, platformPostId, platformPostUrl, errorMessage,
  errorCategory }] } }`. Bounded poll `GET /v1/posts/{id}` (injectable `{ intervalMs, timeoutMs }`, defaults ~5 s /
  60 s, tests use 0) until the target is `published` or `failed`. failed → publishError(502, errorMessage-derived safe
  message). Still processing at timeout → receipt with the mode's status and message "Submitted via Zernio; still
  processing" (url omitted). published → url = platformPostUrl.
- Receipt: `externalPostId` = platformPostId when known, else the Zernio post `_id`; message mentions Zernio and
  carries the Zernio post id so it can be found in the dashboard.

### Errors
- Map HTTP: 401 → publishError(401, "Zernio rejected the API key…"), 403 → quota/plan, 429 → rate limited,
  400/409 → safe message from Zernio `error` (truncated, never echo the key), network → 502.

### Connectivity check
- Add a `zernio` ServiceCheckId in connectivityChecker: `GET /v1/accounts`, ok when 200; accountLabel lists connected
  platforms (e.g. "youtube, tiktok"); 0 accounts → ok:true but message telling the admin to connect accounts.

### Claude's Discretion
- File layout (`server/publishers/zernio.ts`, optional `zernioClient.ts`), exact poll defaults, Admin UI layout for
  the transport select + four optional account-id inputs in the existing Publishing Platforms section.

</decisions>

<specifics>
## Specific Ideas

- REST via injected `fetchFn` (no `@zernio/node` SDK) so tests use the same fake-fetch pattern as
  `server/publishers.test.ts` and no dependency is added.
- `.env.example`: add a commented `# ZERNIO_API_KEY=` block under "Official Publishing Platform credentials" explaining
  transport selection and that accounts are connected in the Zernio dashboard.
- Docs: short section in HANDOFF.md or README publishing section (wherever publishing credentials are documented).
- Live state (2026-12-20): key is valid (GET /v1/accounts → 200), profile "Default", 0 connected social accounts. No
  live publish can be verified until accounts are connected — tests are unit-level with fake fetch only. Never make
  live POST /v1/posts calls from tests.

</specifics>

<canonical_refs>
## Canonical References

- https://zernio.com/agent-quickstart.md (integration quickstart)
- https://zernio.com/llms.txt (endpoint surface: Posts, Media presign, platform constraints)
- https://zernio.com/openapi.yaml (PlatformTarget, YouTubePlatformData, TikTokPlatformData, InstagramPlatformData,
  FacebookPlatformData, FacebookSettings)
- HANDOFF.md §5 (domain rules incl. YouTube unlisted-first) and §6 (security invariants)

</canonical_refs>
</content>
</invoke>
