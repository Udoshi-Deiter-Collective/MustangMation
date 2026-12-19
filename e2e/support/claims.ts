import { expect, type Page } from '@playwright/test';
import { openStage } from './studio';

/** The Claims node of the Stage 4 approval chain. */
export function claimsNode(page: Page) {
  return page
    .locator('section[aria-labelledby="approval-chain-heading"] li')
    .filter({ has: page.getByText('Claims', { exact: true }) })
    .last();
}

/**
 * Idempotent: acknowledges every open claim flag with a fixture reason and signs claims off.
 * Never depends on link-check results (dead links never block sign-off).
 */
export async function ensureClaimsSignedOff(page: Page): Promise<void> {
  await openStage(page, 'Video Producer');
  const node = claimsNode(page);
  await expect(node).toBeVisible();
  // A stale node still carries "Approved by" meta text, so decide from the state badge wording.
  const text = await node.innerText();
  if (text.includes('Approved') && !/Needs re-sign-off|Not signed off/.test(text)) return;

  await node.getByRole('button', { name: 'Review claims' }).click();
  const sheet = page.getByTestId('claims-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('claims-signoff')).toBeVisible();
  await expect(sheet.getByText('Loading claims…')).toBeHidden();

  const flags = sheet.getByTestId('claims-flag');
  await expect(flags.first()).toBeVisible();
  // Each acknowledgement removes its own button, so re-query until none are left.
  for (let guard = 0; guard < 20; guard += 1) {
    const open = sheet.getByRole('button', { name: 'Acknowledge flag…' });
    if ((await open.count()) === 0) break;
    await open.first().click();
    await sheet.getByLabel('Why is this wording acceptable?').fill('E2E fixture wording accepted for test.');
    await sheet.getByRole('button', { name: 'Save acknowledgement' }).click();
    await expect(sheet.getByRole('button', { name: 'Save acknowledgement' })).toBeHidden();
  }

  const signoff = sheet.getByTestId('claims-signoff');
  await expect(signoff).toBeEnabled();
  await signoff.click();
  await expect(page.getByText('Claims signed off.').first()).toBeVisible();
  await expect(claimsNode(page)).toContainText('Approved');
}
