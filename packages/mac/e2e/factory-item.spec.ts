import { expect, test, type Page } from './fixtures.js';

/**
 * In a chat on a factory (BLG-1529), against the demo's build-box: Theo's Claimed add-auth is
 * watch-only with Knock; his Open webhook-retries takes a message; your own chat switches to Private;
 * the model selector lists models under your sign-in and the factory's own, and its local model.
 * Items open from the factory's group in the sidebar, Others' opened (BLG-1629).
 */

test.describe.configure({ mode: 'serial' });

const shot = (name: string): string => `../../.beluga/scratch/factory-item/${name}.png`;
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)');

async function joinAndOpen(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('BUILDBOX2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('Escape');
  // Others' under the factory's group in Factories (BLG-1629): every factory row in sight.
  await sidebar(page).locator('[data-factory-others]').first().click();
}

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function openItem(page: Page, title: string): Promise<void> {
  await sidebar(page).locator('[data-factory-row]').getByText(title, { exact: true }).first().click();
  await expect(page.locator('[data-factory-owner]')).toBeVisible({ timeout: 20_000 });
}

test('Knock, an open chat, Private and the model selector’s accounts', async ({ page }) => {
  test.setTimeout(120_000);
  await joinAndOpen(page);

  // Theo's Claimed worktree: watch-only, Knock.
  await openItem(page, 'add-auth');
  await expect(page.locator('[data-factory-owner]')).toContainText('Theo’s on build-box');
  const strip = page.getByRole('status', { name: 'Theo is working on this' });
  await expect(strip).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await page.screenshot({ path: shot('01-claimed-watch-only') });
  await strip.getByRole('button', { name: 'Knock' }).click();
  await expect(strip.getByRole('button', { name: 'Knocked' })).toBeDisabled();

  // Theo's Open worktree: the box works.
  await openItem(page, 'webhook-retries');
  await expect(page.locator('[data-factory-owner]')).toContainText('Open');
  await composer(page).fill('Can I help with the retry tests?');
  await composer(page).press('Enter');
  await expect(page.getByRole('main').getByText('Can I help with the retry tests?').first()).toBeVisible();

  // The model selector: models under Mine and build-box's own; its local model under On build-box. No Runs With chip.
  await expect(page.locator('[data-runs-with]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Agent, model and effort' }).first().click();
  await expect(page.locator('[data-account="mine:claude"]')).toBeVisible();
  await expect(page.locator('[data-account="factory:runner-claude"]')).toBeVisible();
  await page.getByRole('tab', { name: 'On build-box' }).click();
  await expect(page.locator('[data-factory-local]')).toContainText('qwen3-coder:30b');
  await page.screenshot({ path: shot('02-model-accounts') });
  await page.keyboard.press('Escape');

  // Your own chat: Private.
  await openItem(page, 'How do deploys work?');
  const own = page.locator('[data-factory-owner]');
  await expect(own).toContainText('Yours on build-box');
  // One button with its access now; its menu has the three (BLG-1630).
  const priv = page.getByRole('menuitem', { name: /^Private/ }).or(page.getByRole('menuitemcheckbox', { name: /^Private/ }));
  // The strip draws again as the factory's view refreshes: open the menu until it stays.
  await expect(async () => {
    if (!(await priv.isVisible())) await own.getByRole('button', { name: /^Who may work on it: Open/ }).click();
    await expect(priv).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await priv.click();
  await expect(own.getByRole('button', { name: /^Who may work on it: Private/ })).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: shot('03-own-private') });
});
