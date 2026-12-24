import { expect, type Locator, type Page } from '@playwright/test';

/** `tag#id[aria-label]` description of the focused element, for failure messages. */
async function describeActive(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return 'none';
    const id = el.id ? `#${el.id}` : '';
    const label = el.getAttribute('aria-label') ?? (el.textContent ?? '').trim().slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}[${label}]`;
  });
}

/** Asserts the focused element draws a visible focus indicator (outline >= 2px, or a box shadow). */
export async function expectFocusVisible(page: Page, label: string): Promise<void> {
  const result = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { ok: false, reason: 'nothing focused' };
    if (el.matches('h1[tabindex="-1"], h2[tabindex="-1"], main[tabindex="-1"]')) return { ok: true, reason: 'programmatic heading' };
    const style = getComputedStyle(el);
    const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
    // A decorative shadow is not a focus ring: require a visible spread (>= 2px) on a non-transparent layer.
    const shadow = style.boxShadow
      .split(/,(?![^(]*\))/)
      .some((layer) => {
        if (layer.trim() === 'none' || /rgba?\([^)]*,\s*0\)/.test(layer) || /transparent/.test(layer)) return false;
        const lengths = layer.replace(/rgba?\([^)]*\)/g, '').match(/-?\d*\.?\d+px/g) ?? [];
        return lengths.length >= 4 && parseFloat(lengths[3]) >= 2;
      });
    return { ok: outline || shadow, reason: `outline ${style.outlineStyle} ${style.outlineWidth}, shadow ${style.boxShadow}` };
  });
  expect(result.ok, `${label}: focus indicator not visible on ${await describeActive(page)} (${result.reason})`).toBe(true);
}

/** Asserts focus is on `target` (polled for 2 s) and shows a visible indicator. */
export async function expectFocusOn(page: Page, target: Locator, label: string): Promise<void> {
  const isFocused = async () => {
    try {
      return await target.evaluate((el) => el === document.activeElement);
    } catch {
      return false;
    }
  };
  try {
    await expect.poll(isFocused, { timeout: 2_000 }).toBe(true);
  } catch {
    // Described after polling so the message names where focus actually ended up.
    throw new Error(`${label}: expected focus on target but it is on ${await describeActive(page)}`);
  }
  await expectFocusVisible(page, label);
}

/** Presses Tab (or Shift+Tab, or ArrowDown inside a menu) until `target` is focused; fails with the trail of focused elements. */
export async function pressUntilFocused(
  page: Page,
  target: Locator,
  opts: { key?: 'Tab' | 'Shift+Tab' | 'ArrowDown'; max?: number } = {},
): Promise<void> {
  const key = opts.key ?? 'Tab';
  const max = opts.max ?? 80;
  const trail: string[] = [];
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press(key);
    const focused = await target.evaluate((el) => el === document.activeElement).catch(() => false);
    if (focused) {
      await expectFocusVisible(page, 'pressUntilFocused');
      return;
    }
    trail.push(await describeActive(page));
  }
  throw new Error(`Target not focused after ${max} ${key} presses. Last focused: ${trail.slice(-10).join(' -> ')}`);
}
