import { expect, test, type Page } from './fixtures.js';

/**
 * Work another device asked for (BLG-1342), against the demo's asked scene (BELUGA_DEMO_SCENE=asked,
 * src/demo.ts: a worktree your MacBook Air asked for). On this computer it sits under For Your Other
 * Devices, its toolbar says For MacBook Air, and its conversation is watch-only until Take Over
 * Here, which makes it this computer's own: back in its project, with the message box.
 */

test.skip(process.env.BELUGA_DEMO_SCENE !== 'asked', 'needs BELUGA_DEMO_SCENE=asked');

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The worktree the MacBook Air asked for, in bob-api: unfolded when the project is folded. */
async function askedRow(page: Page) {
  const row = sidebar(page).getByText('fix-login-redirect').first();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  return row;
}
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)');
const shot = (name: string): string => `../../.beluga/scratch/asked-work/${name}`;

async function both(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(200);
    await page.screenshot({ path: shot(`${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('asked work is watch-only here until Take Over Here', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  // It sits in its project, its row marked with who asked.
  const row = await askedRow(page);
  const mark = sidebar(page).getByLabel('For MacBook Air');
  await expect(mark).toBeVisible({ timeout: 30_000 });
  await row.click();

  const strip = page.getByRole('status', { name: 'Work for MacBook Air' });
  await expect(strip).toBeVisible();
  await expect(strip).toContainText('MacBook Air asked for this');
  await expect(page.locator('header').getByText('For MacBook Air')).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  // Nothing on the page sends: no starters.
  await expect(page.getByRole('button', { name: 'Explain This Project' })).toHaveCount(0);
  await both(page, 'watching');

  await strip.getByRole('button', { name: 'Take Over Here' }).click();
  await expect(strip).toHaveCount(0);
  await expect(composer(page).last()).toBeVisible();
  await expect(page.locator('header').getByText('For MacBook Air')).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await expect(row).toBeVisible();
  await both(page, 'taken-over');
});
