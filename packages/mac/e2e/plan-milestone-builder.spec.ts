import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/**
 * BLG-1558: each milestone can have its own builder. The demo plan's Safe Payments is built by
 * Claude (Opus) and Refunds and Launch by Codex (GPT-5): each says it on its own milestone.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const main = (page: Page) => page.locator('main');

test('two milestones on two builders each name theirs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await openWork(page, 'Plans');
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  await main(page).getByRole('button', { name: /^Card checkout for launch,/ }).click();
  await expect(main(page).locator('[data-ready="true"]')).toBeVisible({ timeout: 20_000 });
  await expect(main(page).getByLabel(/^Built by Claude/).first()).toBeVisible();
  await expect(main(page).getByLabel(/^Built by Codex/).first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'blg-1558-milestone-builders.png') });
  // The same in dark (BLG-1595).
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'blg-1558-milestone-builders-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
});
