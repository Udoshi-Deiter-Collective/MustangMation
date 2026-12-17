---
phase: 03-identity-secrets-access-control
group: C (browser client + Playwright e2e)
fixed_at: 2026-12-17T18:22:37Z
review_path: .planning/phases/03-identity-secrets-access-control/03-REVIEW-C.md
iteration: 1
findings_in_scope: 22
fixed: 20
skipped: 2
status: partial
---

# Phase 3: Code Review Fix Report (Group C: browser client and e2e)

**Fixed at:** 2026-12-17T18:22:37Z
**Source review:** .planning/phases/03-identity-secrets-access-control/03-REVIEW-C.md
**Base:** b5e224f
**Iteration:** 1
**Scope:** all (WR-C01..WR-C09, IN-C01..IN-C13)

**Summary:**
- Findings in scope: 22 (9 warnings, 13 info)
- Fixed: 20 (all 9 warnings, 11 info; IN-C08 and IN-C10 partly, see notes)
- Skipped: 2 (IN-C06, IN-C09: both need server changes outside the agreed contracts)

## Verification (after all fixes)

| Gate | Result |
|------|--------|
| `npm run lint` (tsc --noEmit) | pass |
| `npm test` | 606 / 606 pass |
| `npm run build` | pass (existing chunk-size warning only) |
| `npm run test:render` | 5 / 5 pass |
| `npx playwright test` | 22 passed, 1 failed: `e2e/invite.spec.ts:58`, the WR-C08 disabled-message expectation. This is expected: it needs the server-side WR-C08 reorder, which is not in this worktree. The page shows "Your session ended…" today. |

There are no Playwright snapshot baselines (`toHaveScreenshot` is not used, and `visual.spec.ts` matches headings by role and name), so the WR-C09 restyle needed no baseline updates.

## Fixed Issues

### WR-C01: A tab left open as user A writes A's outbox as user B
**Files:** `src/utils/studioRequest.ts`, `src/utils/apiClient.ts`, `src/components/StudioLogin.tsx`, `src/utils/studioRequest.test.ts`
**Commit:** 9728456 (plus 1c357d4 and ac36f24, see IN-C01 and IN-C13)
**Status:** fixed: requires human verification (cross-tab logic; the server half is the other fixer's)
**Applied fix:**
- **Header.** `setExpectedUser(id)` holds the tab's identity, and `studioRequest` sends `X-Studio-User` on every `/api/*` call. It is not sent on `/api/auth/login`, `/logout`, `/session` or `/links/{inspect,accept}`.
- **Raw calls.** The artifact `fetch` calls and the upload XHR send the header too. The XHR also reports session events.
- **Where the identity is set.** StudioLogin sets it when the session resolves (before App mounts) and in `enterApp`.
- **Mismatch handling.** A 401 `SESSION_USER_CHANGED` emits session-ended, even on credential endpoints. The tab moves to the sign-in page with the session-ended banner, App unmounts, and the sync engine stops.
- **Outbox.** The expected user is deliberately never cleared on sign-out or session end. The final `stop()` flush of A's outbox therefore still carries A, and the server refuses it. `workspaceSync` treats 401 as retryable, so the batch stays in A's namespace and is never sent as B. The per-user namespacing was verified: `adoptOutboxes` only reads the current user's namespace.
- **Tests.** Unit tests cover the header rules and the `SESSION_USER_CHANGED` handling (no retry, session-ended emitted).
- **Not added.** There is no two-tab Playwright test yet. It would fail until the server fix is merged.

### WR-C02: Idempotency keys on credential-minting writes turn on auto-retries
**Files:** `src/utils/accountApi.ts`, `src/utils/adminUsersApi.ts` and their tests
**Commit:** 25308d9
**Applied fix:** `createToken`, `createInvite`, `reissueInvite` and `createResetLink` no longer send `Idempotency-Key`, and they pass `networkRetries: 0`. The comments explain why. The tests now assert that each call makes exactly one network attempt and sends no key.

### WR-C03: SSO reauth auto-reveal fires again on every remount
**Files:** `src/components/AdminCredentialRow.tsx`, `src/components/AdminPanel.tsx`, `src/App.tsx`
**Commit:** c67c96a
**Status:** fixed: requires human verification (needs an OIDC round trip to exercise)
**Applied fix:** A new `onAutoRevealStarted` callback is passed through `AdminPanel.onReauthRevealConsumed`. App clears `pendingReauthReveal` as soon as the reveal is sent, so a remount does not reveal again.

### WR-C04: One-time link token stays in the URL when already signed in
**File:** `src/components/StudioLogin.tsx`
**Commit:** 803564e
**Applied fix:**
- When a link route and an authenticated session are both present, StudioLogin calls `history.replaceState(null,'','/')`, drops the route and shows a toast: "You opened a one-time link while signed in. Sign out, then open the link again."
- `enterApp` clears the route first, so accepting a link is not reported this way.
- The toast copy is new. The UI-SPEC has no copy for this case.

### WR-C05: Network/5xx/429 while checking a link shows "This link isn't valid"
**File:** `src/components/OneTimeLinkPage.tsx`
**Commit:** bf3268e
**Applied fix:**
- **New `unavailable` phase.** Only `LINK_EXPIRED`, `LINK_USED`, `LINK_INVALID` or another definitive 4xx (not 408 or 429) ends in a terminal state.
- **Server errors.** A network failure or 5xx shows the UI-SPEC copy "The studio server is unavailable. Try again when it is running." with a reference.
- **Rate limiting.** A 429 shows the server's rate-limit message.
- **Retry.** A `Try again` outline button re-runs the link check.

### WR-C06: Token-name limit mismatch; invalid name shows the duplicate message
**File:** `src/components/AccountTokensSection.tsx`
**Commit:** c509bd1
**Applied fix:**
- `maxLength` is now 60, matching the server's limit on the trimmed name.
- Only a 409 `DUPLICATE_TOKEN_NAME` shows "You already have a token with that name."
- A 400, `INVALID_TOKEN_NAME` (the server fixer's new code) or `VALIDATION` shows "Give the token a name." That includes the legacy 400 `DUPLICATE_TOKEN_NAME`.

### WR-C07: e2e "Disabled" assertion cannot fail
**File:** `e2e/invite.spec.ts`
**Commit:** 7a87fdf
**Applied fix:** The spec now waits for the "E2E Invitee disabled." toast and asserts `Disabled` inside the invitee's own table row (`getByRole('row').filter({ hasText: email })`). It also checks that the row no longer reads `Active`.

### WR-C08: "Account disabled" banner can never appear; e2e regex hides it
**File:** `e2e/invite.spec.ts`
**Commit:** 244e7ba
**Applied fix:** The spec now expects only "This account is disabled. Ask a studio admin to re-enable it." and asserts that the session-ended copy is absent. **It fails in this worktree until the server fixer's session-check reorder is merged.** This is expected. The client side was already correct: `fetchSession().endedReason === 'ACCOUNT_DISABLED'` produces the error banner. IN-C01 adds that a later `SIGN_IN_REQUIRED` cannot downgrade it.

### WR-C09: UI-SPEC typography not met
**Files:** `src/components/AdminPanel.tsx` (4 titles), `src/components/AdminPillarsTopicsPanel.tsx`, `src/components/StudioLogin.tsx`, `src/components/OneTimeLinkPage.tsx`
**Commit:** ba95c60
**Applied fix:** Section titles now use `text-[20px] leading-[28px] font-semibold`, with `font-bold` and the tight tracking removed. Both 32px Display h1s change from `font-bold` to `font-semibold`.

### IN-C01: Late 401s overwrite or add the session-ended banner after sign-out
**File:** `src/components/StudioLogin.tsx`
**Commit:** 1c357d4
**Applied fix:**
- A `sessionRef` tracks the current session. The session-ended handler acts only while the tab is authenticated.
- `ACCOUNT_DISABLED` is never downgraded. An upgrade from session-ended to disabled is still allowed.
- `setEmail` moved out of the `setSession` updater.
- `handleSignOut` updates the ref eagerly.

### IN-C02: Role-gating props default to allow
**Files:** `src/components/Sidebar.tsx`, `src/components/AdminPillarsTopicsPanel.tsx`, `src/components/AdminPanel.tsx`, `src/components/TopBar.tsx`
**Commit:** 5da2eaf
**Applied fix:**
- `canTransferWorkspace`, `canDeleteArtifacts` and `mode` are now required props, so the compiler rejects a caller that forgets them. All call sites already pass them explicitly.
- TopBar shows Admin only when `user?.role === 'admin'`.

### IN-C03: "I've saved it" guard ineffective; focus lost after close
**File:** `src/components/AccountTokensSection.tsx`
**Commit:** 14edcf3
**Applied fix:**
- The focus trap's programmatic initial focus is skipped through a one-shot ref. After that, a user focus, a pointer-down or a copy on the field enables `I've saved it`, as does `Copy token`.
- Closing the dialog focuses the page-level `Create token` button.

### IN-C04: Link-ready modal dismissible by Esc/scrim; initial focus misses Copy
**File:** `src/components/AdminUsersSection.tsx`
**Commit:** 7c98ad6
**Applied fix:** `ModalShell` gains `dismissible` (Esc and the scrim are inert when false) and `initialFocusRef`. The link-ready state is non-dismissible and puts initial focus on `Copy invite link` / `Copy reset link`.

### IN-C05: SSO `email` query parameter used unvalidated
**Files:** `src/utils/authApi.ts`, `src/utils/authClient.test.ts`
**Commit:** 0bc36cb
**Applied fix:** The email is used only if it is at most 254 characters and matches `^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$`. Otherwise it is `null`, and the copy falls back to "your email address". Tests were added.

### IN-C07: Session role never refreshes; 403 reported twice
**Files:** `src/utils/sessionEvents.ts`, `src/components/AdminUsersSection.tsx`, `src/components/StudioLogin.tsx`
**Commit:** 75c5b41
**Status:** fixed (partial): requires human verification
**Applied fix:**
- A new `emitSessionStale`/`onSessionStale` event. A self role change, or any 403 `FORBIDDEN`, re-fetches `/api/auth/session`.
- Only a same-user answer with changed fields is applied, so admin controls disappear without a reload. A swapped or ended session is left to the 401 flow.
- **Not fixed:** the duplicate global toast plus local notice for callers with their own 403 UI (the `silentForbidden` option). This is cosmetic, and fixing it means touching many call sites.

### IN-C08: Weak e2e assertions and coverage gaps
**Files:** `e2e/invite.spec.ts`, `e2e/sec04-assets.spec.ts`, `e2e/roles.spec.ts`, `src/components/AdminUsersSection.tsx`
**Commit:** c6c3702
**Status:** fixed (partial)
**Applied fix:**
- Removed the dead `?`-split URL check.
- `MoreMenu` now repositions on scroll instead of closing (it closes only if its trigger is gone). The product bug is fixed, so the `toPass` retry was replaced by a wait for the filtered row count, followed by one click.
- `sec04-assets` asserts `res.ok()` before each canary check.
- New roles test: an editor still sees Stage 5 `Publish to all connected`.
- **Not added:** the editor "Render files are kept. An admin can delete them." assertion. It renders only when the topic has render files on disk, which the e2e fixture does not create.

### IN-C10: Local view cache always overwrites the server preference
**File:** `src/hooks/useWorkspaceSync.ts`
**Commit:** 084d83b
**Status:** fixed (documented, per the review's "if intentional, add a comment")
**Applied fix:** The cache-wins order is kept on purpose. The preference save is debounced and dropped on unload, so after a quick reload the server copy can be older than the cache, and server-wins would jump the editor back. A comment now explains this. Letting the newer copy win needs a timestamped preference, which is a server field and outside this group.

### IN-C11: Off-scale sizes/weights and outdated MCP copy
**Files:** `src/components/AuthCardShell.tsx`, `src/components/AdminCredentialRow.tsx`, `src/components/AccountSettings.tsx`, `src/components/AccountSessionsSection.tsx`, `src/components/AccountTokensSection.tsx`, `src/components/AdminPanel.tsx`
**Commit:** d0aeb60
**Applied fix:**
- The AuthCardShell brand title is now 20px/600.
- In AdminCredentialRow, `text-[11px]` becomes `text-xs` and `font-medium` becomes `font-semibold`.
- Profile `<dd>` values use `font-normal`.
- Session and token timestamps use `tabular-nums`.
- The Studio & Automation lede now describes personal MCP tokens. The UI-SPEC has no copy for this lede.
- After this commit, no `font-bold`, `font-medium` or off-scale size remains in the phase's new components.
- **Left alone:** the existing `text-2xl font-bold ember-data` overview metric values in AdminPanel and AdminPillarsTopicsPanel. They predate this phase, the review did not list them, and changing them would restyle Phase 1 dashboards.

### IN-C12: Link-page errors not announced or linked
**File:** `src/components/OneTimeLinkPage.tsx`
**Commit:** 52b04c8
**Applied fix:**
- The server password error and the mismatch message have `role="alert"`.
- The mismatch message has an id, which `aria-describedby` on Confirm password references while it shows.
- The length status is `aria-live="polite"`.

### IN-C13: Sync engine identity depends on App remounting
**Files:** `src/components/StudioLogin.tsx`, `src/hooks/useWorkspaceSync.ts`
**Commit:** ac36f24
**Applied fix:**
- `<App key={session.user.id}>` gives a new user a fresh sync engine.
- Namespaced storage and the one-time `adoptLegacyKeys` call moved into a `useState` initialiser. A role refresh (IN-C07) therefore cannot swap storage under the engine.

## Skipped Issues

### IN-C06: Audit date filters use the DB time zone
**File:** `src/components/AdminAuditSection.tsx:176-199`
**Reason:** skipped. This needs a server change outside the agreed contracts. `server/auth/audit.ts:146-147` rejects anything other than `YYYY-MM-DD` (`DATE_RE`) with 400 `Invalid date.`, so sending ISO instants from the client would break the filter. The server must first accept ISO timestamps; then the client can send `new Date(`${d}T00:00`).toISOString()` bounds.
**Original issue:** `from`/`to` are compared with `::date` in UTC while the table shows local time.

### IN-C09: Session lifetime copy is hard-coded
**File:** `src/components/AccountSessionsSection.tsx:77`
**Reason:** skipped. `GET /api/account` must first return `sessionIdleDays` and `sessionAbsoluteDays`, which is a server change outside this group's contracts. The current copy matches the UI-SPEC string and the D-18 defaults.
**Original issue:** "Sessions end after 30 days idle or 90 days total" is fixed text, but the lifetimes are configurable.

## Notes for the server fixer and the merge

- **WR-C01.** The client sends `X-Studio-User` on everything except `/api/auth/{login,logout,session,links/inspect,links/accept}`.
  - It expects 401 `{ code: 'SESSION_USER_CHANGED' }` on a mismatch.
  - Logout is deliberately unbound, per the contract. A stale tab's Sign out therefore still ends the shared cookie's session. Binding logout too would stop that, if the server prefers it.
  - Raw `fetch('/api/health')` in AdminPanel is unauthenticated and unbound.
- **WR-C06.** The client handles `INVALID_TOKEN_NAME` (400) and still accepts a legacy 400 `DUPLICATE_TOKEN_NAME`.
- **WR-C08.** `e2e/invite.spec.ts:58` passes only once `resolveSessionToken` checks `u_status === 'disabled'` before `revoked_at`.

---

_Fixed: 2026-12-17T18:22:37Z_
_Fixer: Claude (gsd-code-fixer, client group C)_
_Iteration: 1_
