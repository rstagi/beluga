import { expect, test, type Page } from './fixtures.js';

/**
 * Every factory screen in the demo's factory scene, light and dark (BLG-1590): Join and Sign In
 * There, someone else's Claimed chat, your Private chat, a waiting item in Work › Queue, the
 * factory's Settings pane as an admin and as a member, Set Up, Upkeep (with the mailbox switch and
 * the lock's line) and your mailbox. Screenshots go to the scratch folder; the checks are light.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-screens/${name}.png`;
const settle = (page: Page) => page.waitForTimeout(350);

async function snap(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: shot(`${name}-${scheme}`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

async function openPane(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  await expect(page.locator('[data-factory-settings]')).toBeVisible();
}

async function sheetFromPane(page: Page, row: string, button: string, name: string): Promise<void> {
  await page.locator('[data-factory-settings]').locator(`[data-setting]`, { hasText: row }).getByRole('button', { name: button }).click();
  await snap(page, name);
  await page.keyboard.press('Escape');
}

test('every factory screen, light and dark', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/');

  // Join, and Sign In There.
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await snap(page, '01-join');
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(sheet.getByText('You’re in build-box')).toBeVisible();
  await snap(page, '02-sign-in-there');
  await sheet.getByRole('button', { name: 'Done' }).click();

  // Everyone's work, projects unfolded.
  await sidebar(page).getByRole('button', { name: /^Filter chats/ }).click();
  const menu = page.getByRole('dialog', { name: 'Filter chats' });
  await menu.getByRole('option', { name: /^Whose/ }).click();
  await menu.getByRole('listbox', { name: 'Whose' }).getByRole('option', { name: 'Everyone’s', exact: true }).click();
  await page.keyboard.press('Escape');
  for (const name of ['bob-api', 'landing']) await sidebar(page).getByRole('button', { name: `Show what's in ${name}`, exact: true }).first().click();

  // Someone else's Claimed chat, then your own made Private.
  await sidebar(page).getByRole('button', { name: 'add-auth, Theo’s, on build-box' }).click();
  await expect(page.getByRole('status', { name: 'Theo is working on this' })).toBeVisible({ timeout: 20_000 });
  await snap(page, '03-claimed-chat');
  await sidebar(page).getByRole('button', { name: 'How do deploys work?, yours, on build-box' }).click();
  const own = page.locator('[data-factory-owner]');
  await expect(own).toBeVisible({ timeout: 20_000 });
  await own.getByRole('radio', { name: 'Private' }).or(own.getByRole('tab', { name: 'Private' })).click();
  await snap(page, '04-private-chat');

  // A waiting item: Work › Queue.
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Queue' }).click();
  await expect(page.locator('[data-factory-queue] [data-queue-item]').first()).toBeVisible();
  await snap(page, '05-work-queue-waiting');

  // Settings pane as an admin, and its sheets.
  await openPane(page);
  await snap(page, '06-settings-admin');
  await page.locator('[data-factory-settings]').evaluate((el) => el.closest('[class*="scroll"]')?.scrollBy(0, 2000));
  await snap(page, '07-settings-admin-controls');
  await sheetFromPane(page, 'Set Up', 'Set Up…', '08-set-up');
  await openPane(page);
  await sheetFromPane(page, 'Upkeep', 'Change…', '09-upkeep-mailbox-lock');
  await openPane(page);
  await sheetFromPane(page, 'Mailbox for Outside Friends', 'Change…', '10-my-mailbox');

  // As a member: Theo makes no difference here; you step down (Theo stays an admin).
  await openPane(page);
  const pane = page.locator('[data-factory-settings]');
  await pane.getByRole('button', { name: /^More for Ada/ }).click();
  await page.getByRole('menuitem', { name: 'Make Member' }).click();
  await expect(pane.getByRole('button', { name: 'Invite People…' })).toBeDisabled();
  await snap(page, '11-settings-member');
});
