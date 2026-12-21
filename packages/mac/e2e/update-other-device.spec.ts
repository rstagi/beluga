import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * Update It for your other device with the app (BLG-1433), on the demo's one-you scene: your Windows
 * PC runs an older Beluga (src/machines/demo.ts pcUpdating), so it's read-only. Update It here runs
 * its app's own updater there, shows how it goes, and the PC comes back in Runs on. Shots go to
 * .beluga/scratch/update-other-device/.
 */

test.use({ demoScene: 'one-you' });

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/update-other-device');
const PC = 'de30a1c0ffee0004';
const OLDER = (): string => path.join(process.env.BELUGA_HOME!, 'demo-pc-older');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function settleCopy(page: Page): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  const sheet = page.getByTestId('copy-sheet');
  await page.waitForTimeout(500);
  if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Make It One of My Devices' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
}

test.afterEach(() => rmSync(OLDER(), { force: true }));

test('Update It on your PC with an older Beluga runs its updater there and brings it back in Runs on', async ({ page }) => {
  test.setTimeout(90_000);
  writeFileSync(OLDER(), '');
  await page.goto('/');
  await settleCopy(page);
  await page.keyboard.press('Meta+,');
  const pane = page.getByRole('dialog', { name: 'Settings' });
  await pane.getByRole('button', { name: 'Your Computers', exact: true }).click();
  const pc = pane.locator(`[data-machine="${PC}"]`);
  await pc.scrollIntoViewIfNeeded();
  const updateIt = pc.getByRole('button', { name: 'Update It' });
  await expect(updateIt).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS, '01-update-it.png') });

  await updateIt.click();
  const said = pc.getByTestId('update-said');
  await expect(said).toContainText(/Kayra’s PC is downloading Beluga 0\.6\.2: \d+%/, { timeout: 10_000 });
  await page.screenshot({ path: path.join(SHOTS, '02-downloading.png') });
  await expect(said).toContainText('Kayra’s PC is up to date and back in Runs on.', { timeout: 30_000 });
  await expect(updateIt).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOTS, '03-back.png') });

  // Back in Runs on.
  await page.keyboard.press('Escape');
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  await page.getByRole('button', { name: /^Runs on / }).first().click();
  const item = page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^Kayra’s PC/ });
  await expect(item).toBeVisible();
  await expect(item).toBeEnabled();
  await page.screenshot({ path: path.join(SHOTS, '04-runs-on.png') });
});
