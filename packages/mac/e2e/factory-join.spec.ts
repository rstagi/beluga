import { expect, test, type Page } from './fixtures.js';

/**
 * Joining a factory (BLG-1527) against the demo's factory scene (src/core/network-demo.ts: bob's DM
 * carries Theo's invite to build-box). Before joining, nothing of the factory shows in Settings; the
 * invite card's Join… walks through to Sign In There; Settings › Your Computers then lists build-box
 * under Factories; Leave takes all of it away again.
 */

test.use({ demoScene: 'factory' });
test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-join/${name}.png`;

async function computersSettings(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await expect(page.getByText('Where new work runs').first()).toBeVisible();
}

test('the invite card joins build-box, and Leave takes it away again', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // Before: Settings has no Factories group.
  await computersSettings(page);
  await page.waitForTimeout(500);
  await expect(page.locator('[data-setting-group="factories"], [data-factory]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Bob's DM carries the invite: its card opens Join a Factory with the link filled in.
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('01-invite-card') });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await expect(sheet.getByLabel('The factory’s link or code')).toHaveValue(/^beluga:\/\/factory#/);
  await page.screenshot({ path: shot('02-join-sheet') });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();

  // Joined: Sign In There, with your Claude already signed in on build-box.
  await expect(sheet.getByText('You’re in build-box')).toBeVisible();
  await expect(sheet.getByText('Sign In There')).toBeVisible();
  await expect(sheet.getByText('Signed in there')).toBeVisible();
  await page.screenshot({ path: shot('03-sign-in-there') });
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(card).toContainText('You’re in build-box');

  // Settings › Your Computers lists it under Factories.
  await computersSettings(page);
  const row = page.locator('[data-factory]');
  await expect(row).toContainText('build-box', { timeout: 15_000 });
  await expect(row).toContainText('Ubuntu 24.04 · 3 people · 4 in the queue');
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: shot('04-settings-factories') });

  // Leave: everything of the factory is gone again.
  await row.getByRole('button', { name: 'More for build-box' }).click();
  await page.getByRole('menuitem', { name: 'Leave build-box…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Leave' }).click();
  await expect(page.locator('[data-factory]')).toHaveCount(0);
  await expect(page.getByText('Factories', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: shot('05-after-leave') });
});
