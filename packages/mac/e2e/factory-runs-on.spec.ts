import { expect, test, type Page } from './fixtures.js';

/**
 * A factory in Runs on and the sidebar (BLG-1530), against the demo's build-box: Runs on lists it under
 * Factory with its line, and a chat started there shows in the sidebar with the factory's mark. Before
 * joining, neither Runs on nor the sidebar says anything of a factory.
 */

test.describe.configure({ mode: 'serial' });

const shot = (name: string): string => `../../.beluga/scratch/factory-runs-on/${name}.png`;
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

async function newChatRunsOn(page: Page): Promise<void> {
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await page.getByRole('button', { name: /^Runs on / }).first().click();
}

test('Runs on lists build-box under Factory, and a chat started there shows with the factory’s mark', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // Before joining: no Factory anywhere.
  await newChatRunsOn(page);
  const menu = page.getByRole('menu', { name: 'Runs on' });
  await expect(menu.getByRole('menuitem', { name: /^build-box: AWS/ })).toBeVisible();
  await expect(menu.getByText('Factory', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sidebar(page).locator('[data-factory-row]')).toHaveCount(0);

  // Join with the code.
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await page.getByRole('button', { name: 'Add a Computer…' }).click();
  await page.getByRole('button', { name: 'More ways to add a computer' }).click();
  await page.getByRole('menuitem', { name: 'Join a Factory…' }).click();
  await page.getByLabel('The factory’s link or code').fill('BUILDBOX2468');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('Escape');

  // The sidebar (BLG-1629): your chat there in the factory's group under Factories, with its online count. Not a friend.
  await expect(sidebar(page).locator('[data-factory-group]').getByRole('button', { name: 'How do deploys work?, yours, on build-box' })).toBeVisible();
  await expect(sidebar(page).locator('[data-factory-head]')).toHaveAccessibleName(/^build-box, \d of 3 online$/);
  const side = sidebar(page).locator('[data-factory-row]');

  // Runs on: build-box under Factory, with its line.
  await newChatRunsOn(page);
  await expect(menu.getByText('Factory', { exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^build-box: Ubuntu 24\.04 · 3 people · 4 in the queue/ })).toBeVisible();
  await page.screenshot({ path: shot('01-runs-on-factory') });
  await menu.getByRole('menuitem', { name: /^build-box/ }).click();

  // A chat started there shows under the factory.
  const rowsBefore = await side.count();
  const box = page.locator('main textarea:not(.xterm-helper-textarea)');
  await box.fill('Check the disk on the factory');
  await box.press('Enter');
  await expect(side).toHaveCount(rowsBefore + 1, { timeout: 30_000 });
  await page.screenshot({ path: shot('02-sidebar-factory') });
});
