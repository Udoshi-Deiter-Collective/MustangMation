# Orca Screen-Reader Pass Script (D-12, A11Y-02)

Run the whole script twice: Firefox + Orca, then Chrome + Orca. Record results in `06-ORCA-REPORT.md`.

## Setup

- Ubuntu desktop with Orca. Record `orca --version`, Firefox and Chrome versions.
- Orca modifier is Insert (desktop layout) or Caps Lock (laptop layout). Confirm every command once with Orca Learn mode (Orca+H), because key bindings differ by Orca version.
- Target: a scratch instance of the Phase 6 build with no provider keys: `npx tsx scripts/scratch-instance.ts start --label orca --mode production`. Claude starts it in 06-14 and hands over the URL, the admin email and the password file path. Stop it afterwards with `npx tsx scripts/scratch-instance.ts stop --label orca`.
- Work only on Topic 013 and on a topic created during the pass.

## Navigation vocabulary

Browse mode: H next heading, M next landmark (if unbound in the installed version use the Orca landmark list), F form field, B button, Tab / Shift+Tab, Orca+Alt+H heading list (verify with Learn mode).

## Pass criteria (from UI-SPEC)

- Every control is announced with a name and role.
- No text is announced twice for one event.
- Assertive announcements only for the listed failures.
- Nothing is announced on page load except the page title.
- Focus returns to the opener after every dialog, sheet and tray.

## Severity scale

- Critical: blocks completing sign-in to publish with a screen reader, or announces wrong state.
- Serious: task possible but with a missing name/role or a missed failure announcement.
- Moderate: duplicate or extra announcement.
- Minor: wording.

## Screens

### 1. Sign-in

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 1.1 | Load the sign-in page | Page title 'Sign in - MustangMation Studio' and nothing else | | |
| 1.2 | Open heading and landmark lists | One h1; landmarks listed | | |
| 1.3 | Tab to the fields | 'Email' and 'Password' announced as edit fields with labels | | |
| 1.4 | Submit a wrong password | One assertive error read once; fields announced 'invalid entry' | | |

### 2. Stage 1

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 2.1 | Sign in, open landmark list | Landmarks banner, navigation 'Pipeline stages', main | | |
| 2.2 | Open heading list | Exactly one h1 | | |
| 2.3 | Tab to a matrix cell | 'Pillar 02 topic 013: <title>, <status>, button' | | |
| 2.4 | Activate Topic 013 | Focus moves; 'AI Script Writer' heading announced | | |
| 2.5 | Check the page title | Title changes to reflect the stage | | |

### 3. Stage 2

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 3.1 | Move through hook variant buttons | Pressed state announced | | |
| 3.2 | Activate 'Add source' | Citation form opens with focus on the URL field | | |
| 3.3 | Enter an invalid URL and submit | Inline error announced once | | |
| 3.4 | Cancel | Focus returns to 'Add source' | | |

### 4. Stage 3

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 4.1 | Approve the storyboard | Status message read once | | |
| 4.2 | Re-check heading and button names | All controls named | | |

### 5. Stage 4

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 5.1 | Render Topic 013 (free local render) | "Master render started for topic 013." | | |
| 5.2 | Wait during render | Milestones at most every 25 percent, e.g. "Master render: encoding, 50 percent." | | |
| 5.3 | Render completes | "Master render finished for topic 013." exactly once | | |
| 5.4 | Check focus | Focus stays on the render button | | |
| 5.5 | File QA completes | "File QA finished: 11 of 11 checks passed." | | |
| 5.6 | Tab through the word-timing editor | Inputs announce 'Start of "<word>" in seconds' | | |
| 5.7 | Open the Jobs tray, press Esc | Announced as 'Jobs dialog'; Esc returns focus to the Jobs button | | |
| 5.8 | Open the job cancel dialog | Opens focused on 'Keep job'; Esc returns to opener | | |

### 6. Failure

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 6.1 | On a new topic with an unapproved storyboard, try to render (free, deterministic failure) | One assertive alert with the explanation and a Reference id | | |
| 6.2 | Listen for duplicates | No duplicate toast announcement | | |

### 7. Stage 5

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 7.1 | Open 'Review and sign off claims' | Sheet title announced | | |
| 7.2 | Use a `https://source.invalid/report` source and run the link check | "Link check finished: 0 reachable, 1 dead." once | | |
| 7.3 | Press Esc | Focus returns to 'Review and sign off claims' | | |
| 7.4 | Find 'Mark published' | Reachable and announced as unavailable with its reason | | |
| 7.5 | Check heading list | Stage 5 headings present once | | |

### 8. Toasts

| Step | Action | Expected announcement | Pass/Fail | Note |
|------|--------|-----------------------|-----------|------|
| 8.1 | Trigger a success toast | Read politely once | | |
| 8.2 | Trigger an error toast | Read assertively once, includes 'Reference' | | |

## Findings rule

Log each failure in the report with severity. Per D-16, Critical findings on the sign-in to publish path are fixed inside Phase 6; lower severities go to the backlog with their severity.
