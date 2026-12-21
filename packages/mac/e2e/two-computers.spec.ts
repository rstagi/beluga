import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * Two dev computers of one person (BLG-1426), on the demo's one-you scene: this Mac, your MacBook Air
 * and your Windows PC (src/machines/demo.ts demoPc). Walks each surface you use across them and
 * shoots it in light and dark into .beluga/scratch/two-computers/ for the walkthrough report.
 */

test.use({ demoScene: 'one-you' });

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/two-computers');
const PC = 'de30a1c0ffee0004';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The worktree the MacBook Air asked for, in bob-api: unfolded when the project is folded. */
async function askedRow(page: Page) {
  const row = sidebar(page).getByText('fix-login-redirect').first();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  return row;
}
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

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

async function yourComputers(page: Page) {
  await page.keyboard.press('Meta+,');
  const pane = settings(page);
  await pane.getByRole('button', { name: 'Your Computers', exact: true }).click();
  return pane;
}

test('the sidebar shows work your other devices asked for', async ({ page }) => {
  await page.goto('/');
  await settleCopy(page);
  await askedRow(page);
  await expect(sidebar(page).getByLabel('For MacBook Air').first()).toBeVisible({ timeout: 30_000 });
  await both(page, '01-sidebar');
});

test('Your Computers lists your Windows PC as one of your devices, with its kind and health', async ({ page }) => {
  await page.goto('/');
  await settleCopy(page);
  const pane = await yourComputers(page);
  const pc = pane.locator(`[data-machine="${PC}"]`);
  await expect(pc.getByText('Kayra’s PC', { exact: true }).first()).toBeVisible();
  await pc.scrollIntoViewIfNeeded();
  await both(page, '02-your-computers');
  await pane.getByRole('button', { name: 'Add a Computer…' }).click();
  await expect(pane.getByText('Add your other Mac or PC', { exact: true })).toBeVisible();
  await both(page, '03-add-a-computer');
});

test('new work in a project can run on the Windows PC', async ({ page }) => {
  await page.goto('/');
  await settleCopy(page);
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'bob-api' })).toBeVisible();
  await both(page, '04-project-home');
  const chip = page.getByRole('button', { name: /^Runs on / }).first();
  await chip.click();
  const menu = page.getByRole('menu', { name: 'Runs on' });
  await expect(menu.getByRole('menuitem', { name: /^Kayra’s PC/ })).toBeVisible();
  await both(page, '05-runs-on-menu');
  await page.keyboard.press('Escape');
});

test('work another device asked for opens to watch, and a message waits for a sleeping computer', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await settleCopy(page);
  await (await askedRow(page)).click();
  await expect(page.getByRole('status', { name: 'Work for MacBook Air' })).toBeVisible();
  await both(page, '06-asked-watching');
});
