import { expect, test } from '@playwright/test';
import { openAdminFromMenu, openStage, signIn } from './support/studio';

test.describe('Calendar, Scheduling & Timeliness Analytics', () => {
  test('Admin Calendar policies, scheduling pipeline outputs, actual-time timeliness tracking, and live iCal feed', async ({
    page,
    request,
  }) => {
    await signIn(page, 'admin');

    // 1. Open Admin -> Calendar & Scheduling, configure timeliness grace & weekly cadence, and save
    await openAdminFromMenu(page);
    await page.getByRole('button', { name: /Calendar & Scheduling/i }).click();
    await expect(
      page.getByRole('heading', { name: /External calendar integrations, timeliness rules & auto-publish/i }),
    ).toBeVisible();

    // Verify Google & Outlook OAuth redirect URI cards render
    await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Microsoft Outlook / 365' })).toBeVisible();

    const cadenceInput = page.locator('#sched-cadence');
    await cadenceInput.fill('6');
    const lateGraceInput = page.locator('#sched-late-grace');
    await lateGraceInput.fill('45');
    await page.getByRole('button', { name: /Save scheduling policies/i }).click();
    await expect(page.getByText(/Calendar & scheduling policies saved/i).first()).toBeVisible();

    // Return to Studio
    await page.getByRole('button', { name: /Back to studio/i }).click();

    // 2. Open Schedule & Calendar workspace from Sidebar and verify preference persists across reload
    await openStage(page, 'Schedule & Calendar');
    await expect(page.getByRole('heading', { name: 'Schedule & Calendar' })).toBeVisible();
    await page.waitForTimeout(300);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Schedule & Calendar' })).toBeVisible();

    // Schedule a publication slot via the modal
    await page.getByRole('button', { name: /Schedule publication/i }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Pick a deterministic date/time in the near future
    const future = new Date(Date.now() + 2 * 86_400_000);
    future.setMinutes(0, 0, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    const estLocal = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T${pad(future.getHours())}:00`;
    await dialog.locator('#slot-estimated').fill(estLocal);
    await dialog.locator('#slot-notes').fill('E2E planned drop');
    // Turning auto-publish on asks for an explicit yes; this run then leaves it off so nothing can post
    const save = dialog.getByRole('button', { name: /Save schedule/i });
    const auto = dialog.getByRole('checkbox', { name: /Auto-publish/i }).first();
    await auto.check();
    await expect(dialog.getByTestId('confirm-auto-publish')).toBeVisible();
    await expect(save).toBeDisabled();
    await dialog.getByTestId('confirm-auto-publish').check();
    await expect(save).toBeEnabled();
    await auto.uncheck();
    await expect(dialog.getByTestId('confirm-auto-publish')).toHaveCount(0);
    await save.click();
    await expect(dialog).toBeHidden();

    // Switch to Agenda view and verify our scheduled item appears
    await page.getByRole('button', { name: 'Agenda', exact: true }).click();
    await expect(page.getByText(/Upcoming Publications/i)).toBeVisible();
    await expect(page.getByRole('button', { name: /Reschedule \/ Log/i }).first()).toBeVisible();

    // Edit slot to record an actual publish timestamp 15 minutes after estimated (on-time under 45m grace)
    await page.getByRole('button', { name: /Reschedule \/ Log/i }).first().click();
    const editDialog = page.getByRole('dialog');
    await expect(editDialog).toBeVisible();
    const act = new Date(future.getTime() + 15 * 60_000);
    const actLocal = `${act.getFullYear()}-${pad(act.getMonth() + 1)}-${pad(act.getDate())}T${pad(act.getHours())}:${pad(act.getMinutes())}`;
    await editDialog.locator('#slot-actual').fill(actLocal);
    await editDialog.locator('#slot-actual-note').fill('Published on time in E2E');
    await expect(editDialog.getByText(/ON TIME/i)).toBeVisible();
    await editDialog.getByRole('button', { name: /Save changes/i }).click();
    await expect(editDialog).toBeHidden();

    // 3. Open Timeliness Analytics tab and verify 100% On-Time Rate and ledger row
    await page.getByRole('button', { name: /Timeliness Analytics/i }).click();
    await expect(page.getByText(/Planned vs\. Actual Publication Ledger/i)).toBeVisible();
    await expect(page.getByText(/1\/1 met target/i)).toBeVisible();
    await expect(page.getByText(/15m late/i).first()).toBeVisible();

    // 4. Open Calendars & iCal drawer, generate a live .ics feed token, and verify unauthenticated .ics fetch
    await page.getByRole('button', { name: /Calendars & iCal/i }).click();
    const connDialog = page.getByRole('dialog');
    await expect(connDialog).toBeVisible();
    await connDialog.getByRole('button', { name: /iCal \/ Apple Subscribe/i }).click();
    await connDialog.getByRole('button', { name: /Generate feed URL/i }).click();

    const feedCode = connDialog.locator('code').first();
    await expect(feedCode).toContainText('/api/calendar/ical/mmcal_');
    const feedUrl = (await feedCode.textContent())?.trim() ?? '';
    expect(feedUrl).toContain('/api/calendar/ical/mmcal_');

    // Fetch public .ics feed without cookies
    const feedPath = new URL(feedUrl).pathname;
    const icsRes = await request.get(feedPath);
    expect(icsRes.status()).toBe(200);
    const icsText = await icsRes.text();
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('BEGIN:VEVENT');
    expect(icsText).toContain('E2E planned drop');

    await connDialog.getByRole('button', { name: /Close calendar connections/i }).click();

    // 5. Verify Studio Home shows Upcoming Schedule section & Stage 5 shows Publication Schedule card
    await openStage(page, 'Studio Home');
    await expect(page.getByRole('heading', { name: /Upcoming Schedule/i })).toBeVisible();

    await openStage(page, 'Publisher & Monitor');
    await expect(page.getByRole('heading', { name: /Publication Schedule & Timeliness/i })).toBeVisible();
  });
});
