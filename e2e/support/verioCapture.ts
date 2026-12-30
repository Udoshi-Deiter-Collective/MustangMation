import { type Page, type TestInfo } from '@playwright/test';

export function guideCamera(page: Page, info: TestInfo) {
  const capture = process.env.VERIO_CAPTURE_GUIDES === '1';
  return {
    capture,
    prepare: async () => {
      if (!capture) return;
      if (process.env.E2E_BASE_URL) throw new Error('Guide captures use an isolated test workspace.');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    },
    take: async (name: string) => {
      if (!capture) return;
      for (const button of await page.getByRole('button', { name: /^Dismiss (message|notification)$/ }).all()) {
        if (await button.isVisible()) await button.click({ timeout: 800 }).catch(() => undefined);
      }
      await page.mouse.move(2, 2);
      await page.evaluate(async () => {
        await document.fonts.ready;
        const stages = document.querySelector<HTMLElement>('.studio-rail nav');
        if (stages) {
          // Keep the selected stage in view without clipping the first link.
          stages.scrollTop = 0;
          const active = stages.querySelector<HTMLElement>('[aria-current=page]');
          if (active && active.getBoundingClientRect().bottom > stages.getBoundingClientRect().bottom)
            active.scrollIntoView({block:'nearest', behavior:'instant'});
        }
        await Promise.all(
          Array.from(document.images)
            .filter((img) => img.loading !== 'lazy' || img.getBoundingClientRect().top < innerHeight)
            .map((img) => img.decode().catch(() => undefined)),
        );
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (/@example\.test|e2e (?:admin|editor)|why ice floats|mustangmation/i.test(document.body.innerText))
          throw new Error('Unexpected fixture text on a guide screen.');
      });
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
    },
  };
}
