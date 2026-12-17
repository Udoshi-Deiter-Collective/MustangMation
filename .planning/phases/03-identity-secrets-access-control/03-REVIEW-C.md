---
phase: 03-identity-secrets-access-control
group: C (browser client + Playwright e2e)
reviewed: 2026-12-17T18:04:12Z
depth: deep
diff_base: a68f48f
files_reviewed: 41
files_reviewed_list:
  - e2e/acceptance.spec.ts
  - e2e/account-tokens.spec.ts
  - e2e/invite.spec.ts
  - e2e/roles.spec.ts
  - e2e/sec04-assets.spec.ts
  - e2e/support/studio.ts
  - e2e/visual.spec.ts
  - playwright.config.ts
  - src/App.tsx
  - src/components/AccessDenied.tsx
  - src/components/AccountSessionsSection.tsx
  - src/components/AccountSettings.tsx
  - src/components/AccountTokensSection.tsx
  - src/components/AdminAuditSection.tsx
  - src/components/AdminCredentialRow.tsx
  - src/components/AdminPanel.tsx
  - src/components/AdminPillarsTopicsPanel.tsx
  - src/components/AdminUsersSection.tsx
  - src/components/AuthCardShell.tsx
  - src/components/OneTimeLinkPage.tsx
  - src/components/SessionUserContext.tsx
  - src/components/Sidebar.tsx
  - src/components/Stage5PublisherMonitor.tsx
  - src/components/StudioLogin.tsx
  - src/components/TopBar.tsx
  - src/components/VideoCatalogue.tsx
  - src/hooks/useWorkspaceSync.ts
  - src/types/auth.ts
  - src/utils/accountApi.test.ts
  - src/utils/accountApi.ts
  - src/utils/adminUsersApi.test.ts
  - src/utils/adminUsersApi.ts
  - src/utils/authApi.ts
  - src/utils/authClient.test.ts
  - src/utils/namespacedStorage.test.ts
  - src/utils/namespacedStorage.ts
  - src/utils/passwordHints.ts
  - src/utils/sessionEvents.ts
  - src/utils/studioRequest.test.ts
  - src/utils/studioRequest.ts
  - src/utils/viewState.ts
findings:
  critical: 0
  warning: 9
  info: 13
  total: 22
status: issues_found
---

# Phase 3: Code Review Report (Group C: browser client and e2e)

**Reviewed:** 2026-12-17T18:04:12Z
**Depth:** deep (cross-checked against server/auth/*, server/idempotency.ts, server/errorHandler.ts, server/pipelineService.ts formatApiError, src/utils/workspaceSync.ts and syncOutbox.ts, src/utils/useFocusTrap.ts)
**Files Reviewed:** 41
**Status:** issues_found

## Summary

`npx tsc --noEmit` passes. I found no critical issues. The main secret-handling paths are sound:

- **MCP token secret:** held only in component state, blanked on close, never written to storage, toasts or the URL. The shown-once dialog ignores Esc and scrim clicks.
- **One-time link token:** posted in the request body and removed from the address bar after it validates.
- **Credential reveal:** the value is cleared after 30 s or when the tab is hidden.
- **Reauth return parameters:** allowlisted on both server and client (`parseReturnTo` and the `App.tsx` reauth effect), so there is no open redirect.
- **XSS:** no `dangerouslySetInnerHTML`, `innerHTML` or `console.*` in scope. Audit and user data render as React text.
- **Storage isolation:** per-user localStorage namespacing holds. Editors never adopt the pre-Phase-3 legacy keys, and `adoptOutboxes` cannot see another user's namespace.
- **Session-ended handling:** a wrong password does not trigger the banner (credential endpoints are excluded, and reveal returns `INVALID_CREDENTIALS`). The handlers cannot loop: after the first event, `setSession` returns the unchanged state.
- **Role-based hiding:** consistent with `server/auth/routePolicy.ts`. Export, Import, artifact deletion, the Admin button and "Configure platform accounts" are hidden for editors, and Stage 5 / Catalogue publishing is still available to them.

The warnings that matter most:

1. **Shared cookie across tabs (WR-C01).** When another account signs in in a second tab, a tab still open as the first user sends that user's queued outbox under the new user's identity.
2. **Idempotency keys the server ignores (WR-C02).** The keys on token, invite and reset writes are not honoured by the server. Worse, their presence turns on `studioRequest`'s automatic network retries for those writes.
3. **Auto-reveal repeats (WR-C03).** The SSO reauth auto-reveal fires again on every credential-row remount, writing spurious failed `credential.revealed` audit rows.
4. **Link token left in the URL (WR-C04).** The one-time token stays in the address bar when the browser already has a session.
5. **Server outage shown as an invalid link (WR-C05).** A network or 5xx error while checking a link shows "This link isn't valid".
6. **Weak e2e assertions (WR-C07, WR-C08).** Two assertions cannot fail as written. One of them hides that the "account disabled" banner can never appear.
7. **Typography (WR-C09).** The approved UI-SPEC rules are not met. The four pre-existing admin section titles (plus Pillars and Topics) were not restyled to 20px/600, and both 32px Display h1s are still weight 700.

## Warnings

### WR-C01: A tab left open as user A writes A's outbox as user B after B signs in elsewhere in the browser

**File:** `src/hooks/useWorkspaceSync.ts:33-52`, `src/utils/studioRequest.ts:57-61`, `src/components/StudioLogin.tsx:86-101`
**Issue:** The session cookie is shared by every tab. Tab 1 is signed in as A. Tab 2 signs out and signs in as B. B's login revokes A's presented session (fixation defence in `server/auth/authRoutes.ts`) and sets B's cookie. Tab 1 is never told:
- It keeps showing A's name, role and data.
- Its `WorkspaceSync`, which reads A's namespace, flushes A's queued and unsent writes with B's cookie. The server accepts them as B, so edits, logs and audit attribution are wrong.
- Every later action in tab 1 also runs as B.

Nothing in the client checks for this: no `storage` or `BroadcastChannel` listener, no expected-user header, no session re-check on focus. This is the remaining way one user's outbox can land under another identity. The namespacing itself is correct.
**Fix:** Bind each request to the user the tab believes it is, and fail closed on a mismatch:
```ts
// src/utils/studioRequest.ts
let expectedUserId: string | null = null;
export function setExpectedUser(id: string | null): void { expectedUserId = id; }
// in studioRequest headers:
...(expectedUserId ? { 'X-Studio-User': expectedUserId } : {}),

// src/components/SessionUserContext.tsx (SessionUserProvider)
useEffect(() => { setExpectedUser(user.id); return () => setExpectedUser(null); }, [user.id]);
```
On the server (cross-group), in `authenticate()`: if `X-Studio-User` is present and differs from `principal.userId`, set `sessionEnded = 'SESSION_ENDED'` and clear the principal. The existing 401 path then emits session-ended in tab 1. The outbox treats 401 as transient (`workspaceSync.ts:77-78`), so A's edits wait in A's namespace until A signs in again. Optionally also post `{userId}` on a `BroadcastChannel('mm-auth')` from `enterApp` and `handleSignOut` for an immediate UI switch.

### WR-C02: Idempotency keys on credential-minting writes are not honoured by the server, and they turn on automatic retries

**File:** `src/utils/accountApi.ts:40-48`, `src/utils/adminUsersApi.ts:31-40`, `src/utils/adminUsersApi.ts:68-72`
**Issue:** `createToken`, `createInvite`, `reissueInvite` and `createResetLink` send `Idempotency-Key`. The comments say this stops a retry from minting a second credential. None of the server routes use `idempotent()`: `server/auth/accountRoutes.ts:179`, `server/auth/adminUserRoutes.ts:106,130,221`. Because a key is present, `studioRequest` sets `mayRetry = true` (`studioRequest.ts:64`) and re-sends a POST up to twice after a network error. A dropped response after the server committed therefore causes one of these:
- a second MCP token whose secret is never shown. It stays active and counts toward `MAX_ACTIVE_TOKENS`.
- for `createInvite`, a `DUPLICATE_EMAIL` error even though the invite exists. The admin never sees the link.

Without the header these POSTs would not be retried at all. Do not fix this by adding `idempotent()` on the server: the stored replay body would keep the raw token secret or link in `studio.idempotency_keys`.
**Fix:** Remove the keys and make no-retry explicit. Then update the comments and the unit tests that assert the key (`accountApi.test.ts:35-42`, `adminUsersApi.test.ts:96-111`):
```ts
export function createToken(name: string): Promise<McpTokenCreated> {
  // Not retried: a lost response must not mint a second secret the user never sees.
  return studioRequest<McpTokenCreated>('/api/account/tokens', 'POST', { name }, { networkRetries: 0 });
}
export function createInvite(req: InviteRequest): Promise<UserLinkResponse> {
  return studioRequest<UserLinkResponse>('/api/admin/invites', 'POST', req, { networkRetries: 0 });
}
// same for reissueInvite / createResetLink; delete createTokenRequest
```

### WR-C03: The SSO reauth auto-reveal fires again on every credential-row remount

**File:** `src/App.tsx:92`, `src/App.tsx:114`, `src/App.tsx:911`, `src/components/AdminPanel.tsx:729-733`, `src/components/AdminCredentialRow.tsx:63-78`
**Issue:** `pendingReauthReveal` is set once after `?reauth=ok` and never cleared. `autoRevealed` is a per-mount ref. The row remounts when the admin switches sections in the rail or closes and reopens Admin, and each remount sends `POST /reveal {reauth:true}` again. The one-time reauth marker is already used, so each one:
- returns 401 `REAUTH_REQUIRED`,
- shows "We couldn't confirm it's you. Try again." on the row,
- writes a failed `credential.revealed` audit row (`server/adminAuth.ts:304-311`).

This pollutes the audit trail for an action the admin never took.
**Fix:** Consume the pending reveal once:
```tsx
// App.tsx
<AdminPanel pendingReauthReveal={pendingReauthReveal} onReauthRevealConsumed={() => setPendingReauthReveal(null)} ... />
// AdminPanel revealProps
autoReveal: pendingReauthReveal === id,
onAutoRevealStarted: onReauthRevealConsumed,
// AdminCredentialRow effect, right after autoRevealed.current = true:
onAutoRevealStarted?.();
```

### WR-C04: The one-time link token stays in the URL, and the link cannot be used, when the browser already has a session

**File:** `src/components/StudioLogin.tsx:58`, `src/components/StudioLogin.tsx:135-153`
**Issue:** `readLinkRoute()` captures `/invite/<token>` or `/reset/<token>`. When `session.authenticated` is true the app renders first and `OneTimeLinkPage` never mounts, so nothing calls `history.replaceState`. The secret token stays in the address bar, history and screenshots for the whole session. Every effect that does replace the URL (the reauth and SSO handlers) keeps `pathname`, so the token survives those too. This happens, for example, when an admin opens a link they just created to test it, or when someone opens a reset link in a signed-in browser. The UI-SPEC requires the token to be scrubbed. The link also silently does nothing, which confuses the person who clicked it.
**Fix:** Keep the token in state and strip the path on mount when a session exists. Then tell the user why the link was not applied:
```tsx
const [linkRoute] = useState(() => {
  const route = readLinkRoute();
  return route;
});
useEffect(() => {
  if (linkRoute && session?.authenticated) {
    history.replaceState(null, '', '/');
    pushToast('You opened a one-time link while signed in. Sign out, then open the link again.', 'default');
  }
}, [linkRoute, session?.authenticated]);
```

### WR-C05: A network error, 5xx or 429 while checking a link shows "This link isn't valid"

**File:** `src/components/OneTimeLinkPage.tsx:49-53`
**Issue:** Any failure that is not `LINK_EXPIRED` or `LINK_USED` becomes the terminal `invalid` state: server down, a gateway 502, rate limiting, or a transient storage error. When the server is unavailable, `StudioLogin` also falls back to `SIGNED_OUT` and still renders this page. The invitee is told a valid link is invalid, offered no retry, and asked to get a new link. Re-issuing then invalidates the link they already had.
**Fix:**
```tsx
.catch((failure: unknown) => {
  if (!alive) return;
  const code = failure instanceof StudioApiError ? failure.code : undefined;
  if (code === 'LINK_EXPIRED') setPhase('expired');
  else if (code === 'LINK_USED') setPhase('used');
  else if (code === 'LINK_INVALID') setPhase('invalid');
  else setPhase('unavailable'); // copy: "The studio server is unavailable. Try again when it is running." + Retry (re-run inspect)
});
```

### WR-C06: Token-name limits differ between client and server, and an invalid name shows the duplicate-name message

**File:** `src/components/AccountTokensSection.tsx:78-81`, `src/components/AccountTokensSection.tsx:199`
**Issue:** The input allows `maxLength={80}`. The server rejects trimmed names over 60 characters (`server/auth/mcpTokens.ts:30-32`) with HTTP 400 and code `DUPLICATE_TOKEN_NAME`; `accountRoutes.ts:184` does the same. The client checks the code first, so a 61–80 character name shows "You already have a token with that name." The `VALIDATION`/400 branch is never reached for this case. A real duplicate returns 409 with the same code.
**Fix:** Client: set `maxLength={60}` and branch on status:
```ts
const e = err as { code?: string; status?: number };
if (e.status === 409 && e.code === 'DUPLICATE_TOKEN_NAME') setNameError('You already have a token with that name.');
else if (e.status === 400) setNameError('Give the token a name.');
else setNameError(toErrorNotice(err, 'Could not create the token.').message);
```
Server (cross-group): return a distinct `TOKEN_NAME_INVALID` code for the 400 case.

### WR-C07: An e2e "Disabled" assertion cannot fail

**File:** `e2e/invite.spec.ts:97`
**Issue:** `page.getByText('Disabled', { exact: true }).first()` matches the always-visible "Disabled" filter radio in the Users toolbar (`AdminUsersSection.tsx:37,676-689`). The assertion passes even if the disable call failed or the row never updated.
**Fix:** Scope the check to the invitee's row, or assert on the success toast:
```ts
await expect(page.getByText('E2E Invitee disabled.')).toBeVisible();
await expect(page.getByRole('row', { name: /E2E Invitee/ }).getByText('Disabled', { exact: true })).toBeVisible();
```

### WR-C08: The "account disabled" banner can never appear, and the e2e regex hides it

**File:** `e2e/invite.spec.ts:102`, `src/components/StudioLogin.tsx:43-47`, `src/utils/studioRequest.ts:29` (root cause: `server/auth/sessions.ts:125-126`)
**Issue:** Disabling a user revokes all of their sessions. `resolveSessionToken` checks `revoked_at` before `u_status === 'disabled'`, so a disabled user's next request always yields `SESSION_ENDED`. The UI-SPEC row "Account disabled mid-session → same banner copy as Disabled account" is never met, and the client's `ACCOUNT_DISABLED` branch is dead for the disable flow. The e2e accepts `/This account is disabled|Your session ended/`, so it passes regardless.
**Fix:** In the server (cross-group), check user status first:
```ts
if (row.u_status === 'disabled') return { ok: false, reason: 'disabled' };
if (row.revoked_at) return { ok: false, reason: 'revoked' };
```
This discloses nothing new: only the holder of the session cookie sees it. Then tighten the e2e to `await expect(invitee.getByText('This account is disabled. Ask a studio admin to re-enable it.')).toBeVisible();`.

### WR-C09: UI-SPEC typography is not met: section titles are 28px/700, and the Display h1s are weight 700

**File:** `src/components/AdminPanel.tsx:959`, `src/components/AdminPanel.tsx:1503`, `src/components/AdminPanel.tsx:1915`, `src/components/AdminPanel.tsx:2174`, `src/components/AdminPillarsTopicsPanel.tsx:994`, `src/components/StudioLogin.tsx:159`, `src/components/OneTimeLinkPage.tsx:124`
**Issue:** This is a contract deviation, not a runtime bug, but it will fail UI verification. The approved UI-SPEC (Typography) says:
- the four existing admin section titles are set to 20px/600 in this phase, so the font-size set stays exactly 12/14/20/32;
- weight 700 is not used anywhere;
- the StudioLogin `Sign in` h1 is restyled to 600.

Confirmed unchanged: the four AdminPanel titles still use `text-[28px] leading-[36px] font-bold tracking-[-0.015em]`. So does the Pillars and Topics title, which is reachable through the same Admin rail. That leaves 28px as a fifth size beside the new 20px Users and Audit titles. Both 32px Display h1s (the new `OneTimeLinkPage` one included) still use `font-bold` (700).
**Fix:** Make these exact edits:
```
AdminPanel.tsx:959, 1503, 1915, 2174 and AdminPillarsTopicsPanel.tsx:994
- className="mt-1 text-[28px] leading-[36px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]"
+ className="mt-1 text-[20px] leading-[28px] font-semibold text-[var(--color-on-surface)]"

StudioLogin.tsx:159 and OneTimeLinkPage.tsx:124
- className="text-[32px] leading-[40px] font-bold tracking-[-0.015em] text-[var(--color-on-surface)]"
+ className="text-[32px] leading-[40px] font-semibold tracking-[-0.015em] text-[var(--color-on-surface)]"
```
These titles now match `AdminUsersSection.tsx:652` and `AdminAuditSection.tsx:231`. `e2e/visual.spec.ts` matches headings by name, so it is unaffected.

## Info

### IN-C01: Late 401s overwrite or add the session-ended banner after the user is already signed out

**File:** `src/components/StudioLogin.tsx:90-96`
**Issue:** `setBanner(bannerFor(reason))` runs even when the user is already unauthenticated. Two cases:
- After a deliberate sign-out, any request still in flight (a sync poll, a long pipeline call) shows "Your session ended" on the sign-in page.
- After an `ACCOUNT_DISABLED` event, the following `SIGN_IN_REQUIRED` responses (the cookie was cleared) downgrade the error banner to the warning.

`setEmail` is also called inside a `setSession` updater, which should stay pure.
**Fix:** Keep a ref to the current session. Only set the banner when the session was authenticated, and never replace an `ACCOUNT_DISABLED` banner with `SESSION_ENDED`. Move `setEmail` out of the updater.

### IN-C02: Role-gating props default to allowing the action

**File:** `src/components/Sidebar.tsx:57` (`canTransferWorkspace = true`), `src/components/AdminPillarsTopicsPanel.tsx:192` (`canDeleteArtifacts = true`), `src/components/AdminPanel.tsx:314` (`mode = 'admin'`), `src/components/TopBar.tsx:184` (`!user ||`)
**Issue:** A future caller that forgets the prop shows admin-only controls to editors. The server still refuses (403), but the UI-SPEC "no dead controls" rule breaks.
**Fix:** Make the props required, or default them to the least-privileged value (`false` / `'editor'` / hide when `user` is null).

### IN-C03: The "I've saved it" guard does nothing, and focus is lost after the shown-once dialog closes

**File:** `src/components/AccountTokensSection.tsx:58`, `src/components/AccountTokensSection.tsx:243-246`
**Issue:** The focus trap focuses `#token-secret` on open (`initialFocusRef`). Its `onFocus` sets `copied = true`, so `I've saved it` is enabled immediately. After closing, the trap's `previouslyFocused` was the removed Generate button, so focus falls to `<body>` instead of returning to `Create token`.
**Fix:** Count only user-initiated focus, for example by setting `copied` in `onPointerDown`/`onKeyDown` on the field, or by skipping the first programmatic focus with a ref. In `closeSecret`, focus the page-level `Create token` button.

### IN-C04: The invite/reset link-ready modal closes on Esc or a scrim click, and initial focus misses Copy

**File:** `src/components/AdminUsersSection.tsx:122`, `src/components/AdminUsersSection.tsx:129-131`, `src/components/AdminUsersSection.tsx:805-813`, `src/components/AdminUsersSection.tsx:176-179`
**Issue:** The link exists only in this state and cannot be retrieved later. A stray Esc or scrim click loses it, and re-issuing invalidates any copy already sent. The `useFocusTrap` rAF focuses the first focusable element (the read-only link input). That overrides `copyRef.focus()`, so focus does not land on `Copy invite link` as the UI-SPEC says.
**Fix:** Give `ModalShell` a `dismissible={false}` option for the link-ready state: inert Esc, no scrim handler, only `Done`. Pass `initialFocusRef={copyRef}`.

### IN-C05: The SSO `email` query parameter goes into trusted copy without validation

**File:** `src/utils/authApi.ts:56-57`, `src/components/StudioLogin.tsx:77-81`
**Issue:** `/?sso=not_invited&email=<any 254 chars>` is shown in the error alert ("…no invite for {email}…") and prefilled into the Email field. React escapes it, so there is no XSS, but anyone can put text of their choice into a link to the studio's sign-in page.
**Fix:** Only use it when it looks like an email address:
```ts
const email = params.get('email');
const safe = email && email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null;
```

### IN-C06: Audit date filters use the database time zone, while the table shows local time

**File:** `src/components/AdminAuditSection.tsx:176-199` (server: `server/auth/audit.ts:175-176`)
**Issue:** `from`/`to` are sent as `YYYY-MM-DD` and compared with `::date` in the DB session time zone (UTC). Rows show local time (`formatAuditTime`). For a US admin, evening events fall on the "wrong" day.
**Fix:** Send instants: `from: new Date(`${from}T00:00`).toISOString()` and `to: new Date(`${to}T00:00`).getTime() + 86_400_000` as ISO. The server should accept ISO timestamps.

### IN-C07: The role in the session context never changes, and 403s are reported twice

**File:** `src/components/StudioLogin.tsx:135-143`, `src/components/AdminUsersSection.tsx:370-373`, `src/App.tsx:644-646`
**Issue:** `session.user` is fixed at sign-in. If an admin demotes themselves (allowed when another admin exists), or another admin changes their role, the UI keeps admin controls until reload, and each click produces a "You don't have permission" toast. A 403 on a call with its own error UI also shows both the global toast and the local notice. Export, for example, shows the toast and the `importNotice` alert.
**Fix:** After a successful `changeRole` on `self.id`, and on the first `onForbidden` event, re-fetch `/api/auth/session` and update `session.user`. Skip the global toast when the caller handles the error, for example with an `options.silentForbidden` flag on `studioRequest`.

### IN-C08: Weak e2e assertions and coverage gaps

**File:** `e2e/invite.spec.ts:78`, `e2e/invite.spec.ts:89-94`, `e2e/sec04-assets.spec.ts:193-205`, `e2e/roles.spec.ts:117-139`
**Issue:**
- **`invite.spec.ts:78` is dead:** invite links have no `?`, so the expression always evaluates to `'no-token-marker'` and the check always passes. Line 79 is the real check.
- **`toPass` at 91-94 hides a product bug:** `MoreMenu` closes on any capture-phase `scroll` (`AdminUsersSection.tsx:453-455`), including the window scroll clamp when the filtered list shrinks. The menu visibly snaps shut under a real user too.
- **`sec04-assets` never checks the response status:** a renamed or 404 endpoint would pass the "does not contain canary" checks without testing anything.
- **Missing coverage:** no e2e shows that an editor still sees the Stage 5 / Catalogue publish controls, or that the "Delete render files" option is absent for editors.

**Fix:**
- Delete line 78.
- Close `MoreMenu` only on window scroll or scrolls of the table container. Then replace `toPass` with a wait for the filtered row (`await expect(page.getByRole('row')).toHaveCount(2)`).
- Add `expect(res.ok(), p).toBe(true)` before each canary check.
- Add one editor assertion on Stage 5 publish visibility and one on the Pillars delete modal showing "Render files are kept. An admin can delete them."

### IN-C09: Session lifetime copy is hard-coded, but the lifetimes come from environment variables

**File:** `src/components/AccountSessionsSection.tsx:77`
**Issue:** "Sessions end after 30 days idle or 90 days total" is fixed text. D-18 makes both lifetimes configurable through environment variables.
**Fix:** Return `sessionIdleDays`/`sessionAbsoluteDays` from `GET /api/account` and build the sentence from them.

### IN-C10: The local view cache always overwrites the server's per-user view preference

**File:** `src/hooks/useWorkspaceSync.ts:86-100`
**Issue:** If the local cache is non-empty, the hook PUTs it to the server on every load. A browser with an old cache therefore overwrites the position saved from another device. The per-user preference (D-17) only takes effect in browsers with no cache.
**Fix:** If this is intentional (cache wins), add a comment. Otherwise compare a `savedAt` stamp and keep the newer value.

### IN-C11: Other font sizes and weights outside the scale, and outdated MCP copy in files this phase touched

**File:** `src/components/AuthCardShell.tsx:33`, `src/components/AdminCredentialRow.tsx:144`, `src/components/AdminCredentialRow.tsx:251`, `src/components/AccountSettings.tsx:37`, `src/components/AdminPanel.tsx:2178`
**Issue:**
- **Off-scale sizes and weights:**
  - The AuthCardShell brand title is `text-xl md:text-[24px]`; 24px is not on the 12/14/20/32 scale. This was moved from the old StudioLogin, not introduced here.
  - AdminCredentialRow uses `text-[11px]` and `font-medium` (500); both predate this phase.
  - Profile values use `font-semibold`, but the spec gives field values 14/400.
  - Timestamps in sessions and tokens lack `tabular-nums`.
- **Outdated copy:** The Studio section lede still says "Configure Bearer authentication for external MCP agents", although auth is now per-user tokens.

**Fix:**
- AuthCardShell → `text-[20px] leading-[28px] font-semibold`.
- AdminCredentialRow → `text-xs` and `font-semibold`.
- Profile `<dd>` → `font-normal`.
- Add `tabular-nums` to the timestamp cells.
- Update the lede to describe personal MCP tokens.

### IN-C12: Error messages on the one-time link page are not announced or linked to their fields

**File:** `src/components/OneTimeLinkPage.tsx:167-169`, `src/components/OneTimeLinkPage.tsx:182-185`
**Issue:** The server password error `<p id={errorId}>` has no `role="alert"`. The mismatch message is not linked to the Confirm input with `aria-describedby`. The UI-SPEC accessibility section requires errors to use `role="alert"` and be linked with `aria-describedby`. The live length status is debounced but not marked `aria-live="polite"`. It uses `role="status"`, which implies polite, so that part is acceptable.
**Fix:** Add `role="alert"` to both error paragraphs, give the mismatch message an id, and set `aria-describedby` on `#link-confirm` when `mismatch` is true.

### IN-C13: Sync engine identity depends on App remounting when the user changes

**File:** `src/hooks/useWorkspaceSync.ts:33-52`, `src/components/StudioLogin.tsx:139`
**Issue:** `adoptLegacyKeys` is a side effect inside `useMemo`. `syncRef` captures the first `storage` and never rebuilds. Isolation is correct today only because every user change goes through the sign-in screen, which unmounts `App`. A future in-place account switch would keep writing to the previous user's namespace.
**Fix:** Mount with `<App key={session.user.id} onSignOut={handleSignOut} />` so a new user always gets a fresh sync engine. Move `adoptLegacyKeys` into a `useState` lazy initialiser or a layout effect.

---

_Reviewed: 2026-12-17T18:04:12Z_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
