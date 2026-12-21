import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { openWork } from './helpers.js';

/**
 * A plan on your other computer (BLG-1447), on the demo's one-you scene: your Windows PC runs the
 * demo's plan (src/machines/demo.ts). It's listed under Plans with the PC's mark, opens on the PC's
 * page with its milestones, and Move To offers your computers. Light and dark shots go to
 * .beluga/scratch/plan-other-computer/ for the task.
 */

test.use({ demoScene: 'one-you' });

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/plan-other-computer');
const PC = 'de30a1c0ffee0004';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function both(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function settleCopy(page: Page): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  const sheet = page.getByTestId('copy-sheet');
  await page.waitForTimeout(500);
  if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Make It One of My Devices' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
}

test('a plan running on the Windows PC is listed here and opens with its milestones on the PC’s page', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await settleCopy(page);
  await openWork(page, 'Plans');
  if (!(await page.getByRole('button', { name: 'Project: bob-api' }).isVisible())) {
    await page.getByRole('button', { name: /^Project: / }).click();
    await page.getByRole('menuitem', { name: /bob-api/ }).click();
  }
  const onPc = page.getByRole('region', { name: 'Plans on your computers' }).getByRole('button', { name: 'Card checkout for launch on Kayra’s PC' });
  await expect(onPc).toBeVisible({ timeout: 30_000 });
  await both(page, '01-plans-list');
  await onPc.click();
  const pane = page.locator(`[data-machine-pane="${PC}"]`);
  await expect(pane).toBeVisible({ timeout: 30_000 });
  await expect(pane.getByRole('textbox', { name: 'Plan name' })).toHaveValue('Card checkout for launch');
  await expect(pane.locator('[data-ready="true"]')).toBeVisible({ timeout: 20_000 });
  await expect(pane.locator('.react-flow__node').filter({ hasText: 'Test-mode foundations' })).toContainText('Passed');
  await both(page, '02-plan-on-pc');
  // Its ••• moves it: your computers, This Mac among them.
  await pane.getByRole('button', { name: 'Plan Options' }).click();
  const moveTo = page.getByRole('menuitem', { name: /Move To/ });
  await expect(moveTo).toBeVisible();
  await moveTo.hover();
  await expect(page.getByRole('menuitem', { name: /This Mac|MacBook/ }).first()).toBeVisible();
  await both(page, '03-move-to');
  await page.keyboard.press('Escape');
});
