import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page, type Response } from '@playwright/test';
import { openStage, signIn } from './support/studio';

interface Editor {
  context: BrowserContext;
  page: Page;
}

async function newEditor(browser: Browser): Promise<Editor> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page);
  return { context, page };
}

function batchSaved(page: Page): Promise<Response> {
  return page.waitForResponse(
    (r) => r.url().endsWith('/api/workspace/batch') && r.request().method() === 'POST' && r.ok(),
    { timeout: 20_000 },
  );
}

async function openPlaybook(page: Page): Promise<void> {
  await openStage(page, 'Playbook & QA Rules');
  await expect(page.getByLabel('Add banned phrase')).toBeVisible();
}

async function addBanPhrase(page: Page, phrase: string): Promise<void> {
  const saved = batchSaved(page);
  await page.getByLabel('Add banned phrase').fill(phrase);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await saved;
}

async function removeBanPhrase(page: Page, phrase: string): Promise<void> {
  const saved = batchSaved(page);
  await page.getByRole('button', { name: `Remove banned term ${phrase}` }).click();
  await saved;
}

async function openMonetization(page: Page): Promise<void> {
  await openStage(page, 'Video Catalogue');
  await page.getByRole('button', { name: 'Update account metrics' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function readMonetization(page: Page, selector: string): Promise<string> {
  await openMonetization(page);
  const value = await page.locator(selector).inputValue();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  return value;
}

/** Sets one field and saves; resolves with the batch response. */
async function setMonetization(page: Page, selector: string, value: string): Promise<Response> {
  await openMonetization(page);
  await page.locator(selector).fill(value);
  const saved = batchSaved(page);
  await page.getByRole('button', { name: 'Save account metrics' }).click();
  const response = await saved;
  await expect(page.getByRole('dialog')).toBeHidden();
  return response;
}

const CHANGES_ROUTE = '**/api/workspace/changes**';

/** Status the server gave the monetization section in a batch response. */
async function monetizationStatus(response: Response): Promise<string | undefined> {
  const body = await response.json() as { results: Array<{ kind: string; id: unknown; status: string }> };
  return body.results.find((r) => r.kind === 'section' && r.id === 'monetization')?.status;
}

async function expectMonetization(page: Page, selector: string, value: string): Promise<void> {
  await openMonetization(page);
  await expect(page.locator(selector)).toHaveValue(value);
  await page.getByRole('button', { name: 'Cancel' }).click();
}

test.describe.serial('two editors on one workspace', () => {
  let a: Editor;
  let b: Editor;

  test.beforeAll(async ({ browser }) => {
    a = await newEditor(browser);
    b = await newEditor(browser);
  });

  test.afterAll(async () => {
    await a?.context.close();
    await b?.context.close();
  });

  test("both editors' ban-list additions are kept", async () => {
    const phraseA = `e2e-a-${randomBytes(3).toString('hex')}`;
    const phraseB = `e2e-b-${randomBytes(3).toString('hex')}`;
    await openPlaybook(a.page);
    await openPlaybook(b.page);

    await addBanPhrase(a.page, phraseA);
    await addBanPhrase(b.page, phraseB);

    for (const editor of [a, b]) {
      await editor.page.reload();
      await openPlaybook(editor.page);
      await expect(editor.page.getByRole('button', { name: `Remove banned term ${phraseA}` })).toBeVisible();
      await expect(editor.page.getByRole('button', { name: `Remove banned term ${phraseB}` })).toBeVisible();
    }

    await removeBanPhrase(a.page, phraseA);
    await removeBanPhrase(a.page, phraseB);
  });

  test('different monetization fields merge', async () => {
    const followers = '#mon-tt-followers';
    const views = '#mon-yt-views90d';
    await a.page.reload();
    await b.page.reload();
    const originalFollowers = await readMonetization(a.page, followers);
    const originalViews = await readMonetization(a.page, views);
    // B cannot refresh, so it still holds the pre-A copy when it saves: the server must merge the two fields.
    await b.page.route(CHANGES_ROUTE, (route) => route.abort());

    await setMonetization(a.page, followers, '1234');
    const merged = await setMonetization(b.page, views, '5678');
    await b.page.unroute(CHANGES_ROUTE);
    expect(await monetizationStatus(merged)).toBe('applied');

    for (const editor of [a, b]) {
      await editor.page.reload();
      await expectMonetization(editor.page, followers, '1234');
      await expectMonetization(editor.page, views, '5678');
    }

    await setMonetization(a.page, followers, originalFollowers);
    await setMonetization(a.page, views, originalViews);
  });

  test("a live editor sees the other editor's change after saving something else, without reloading", async () => {
    // Regression for CR-1: a batch response used to move the change-feed cursor past changes this browser never saw.
    const phrase = `e2e-live-${randomBytes(3).toString('hex')}`;
    const followers = '#mon-tt-followers';
    await a.page.reload();
    await b.page.reload();
    await openPlaybook(a.page);
    const original = await readMonetization(b.page, followers);

    // B does not poll between A's change and its own save: exactly the window the old cursor skipped.
    await b.page.route(CHANGES_ROUTE, (route) => route.abort());
    await addBanPhrase(a.page, phrase);
    expect(await monetizationStatus(await setMonetization(b.page, followers, '4242'))).toBe('applied');
    await b.page.unroute(CHANGES_ROUTE);

    await openPlaybook(b.page);
    const term = b.page.getByRole('button', { name: `Remove banned term ${phrase}` });
    await expect(async () => {
      await b.page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(term).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    await removeBanPhrase(b.page, phrase);
    await setMonetization(b.page, followers, original);
  });

  test('same field from both editors becomes a draft that can be re-applied or discarded', async () => {
    const followers = '#mon-tt-followers';
    await a.page.reload();
    await b.page.reload();
    const original = await readMonetization(a.page, followers);
    const drafts = b.page.getByTestId('conflict-draft');

    // B cannot refresh, so its next save is based on stale data and clashes with A's.
    await b.page.route(CHANGES_ROUTE, (route) => route.abort());
    await setMonetization(a.page, followers, '1111');
    await setMonetization(b.page, followers, '2222');

    const draft = b.page.locator('[data-testid="conflict-draft"][data-field="tiktokFollowers"]');
    await expect(draft).toBeVisible();
    await expect(draft).toHaveAttribute('data-kind', 'section');
    await expect(draft).toHaveAttribute('data-item-id', 'monetization');

    const reapplied = batchSaved(b.page);
    await b.page.getByTestId('reapply-draft').click();
    await reapplied;
    await b.page.unroute(CHANGES_ROUTE);
    await expect(drafts).toHaveCount(0);

    await a.page.reload();
    await expectMonetization(a.page, followers, '2222');

    // Second clash: B discards instead.
    await b.page.route(CHANGES_ROUTE, (route) => route.abort());
    await setMonetization(a.page, followers, '3333');
    await setMonetization(b.page, followers, '4444');
    await expect(draft).toBeVisible();
    await b.page.getByTestId('discard-draft').click();
    await expect(drafts).toHaveCount(0);
    await b.page.unroute(CHANGES_ROUTE);

    await b.page.reload();
    await expectMonetization(b.page, followers, '3333');

    await a.page.reload();
    await setMonetization(a.page, followers, original);
  });
});
