import { expect, test, type Page } from './fixtures.js';

/**
 * The factory's main flow in one go (BLG-1544), against the demo's factory scene: nothing of a factory
 * shows at first; Theo's invite card in bob's DM joins build-box; a new chat runs there with its local
 * model picked in the model selector and shows in Work › Queue; Theo's Claimed add-auth is watch-only, and Knock asks him.
 */

test.use({ demoScene: 'factory' });
test.describe.configure({ mode: 'serial' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-main-flow/${name}.png`;

async function openQueue(page: Page): Promise<void> {
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Queue' }).click();
  await expect(page.locator('[data-factory-queue]')).toBeVisible();
}

test('join from the invite, run a chat there on its local model, see it queued, knock on a Claimed chat', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // At first: no factory in the sidebar, in Runs on or in Settings.
  await expect(sidebar(page).locator('[data-factory-row]')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
  await expect(page.getByText('Where new work runs').first()).toBeVisible();
  await expect(page.locator('[data-factory]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Theo's invite in bob's DM: Join… joins build-box.
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(sheet.getByText('You’re in build-box')).toBeVisible();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sidebar(page).locator('[data-factory-head]')).toContainText('build-box');
  await page.screenshot({ path: shot('01-joined') });

  // A new chat on build-box, with the factory's local model picked in Runs With.
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await page.getByRole('button', { name: /^Runs on / }).first().click();
  await page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^build-box/ }).click();
  const chip = page.getByRole('button', { name: 'Agent, model and effort' }).first();
  await chip.click();
  await page.getByRole('tab', { name: 'On build-box' }).click();
  await page.getByRole('radio', { name: /qwen3-coder:30b/ }).click();
  await expect(chip).toContainText('qwen3-coder:30b');
  await page.screenshot({ path: shot('02-runs-with') });
  const box = page.locator('main textarea:not(.xterm-helper-textarea)');
  await box.fill('Check the disk on the factory');
  await box.press('Enter');

  // It shows in build-box's queue, running, as yours with the local model.
  await openQueue(page);
  const mine = page.locator('[data-factory-queue] [data-queue-item]', { hasText: 'Check the disk on the factory' });
  await expect(mine).toBeVisible({ timeout: 30_000 });
  await expect(mine).toContainText('You · qwen3-coder:30b on build-box · running');
  await page.screenshot({ path: shot('03-queue') });

  // Theo's Claimed add-auth: watch-only; Knock asks him.
  await sidebar(page).getByRole('button', { name: /^Chats(,|$)/ }).last().click();
  // Others' under the factory's group in Factories (BLG-1629): every factory row in sight.
  await sidebar(page).locator('[data-factory-others]').first().click();
  await sidebar(page).getByRole('button', { name: 'add-auth, Theo’s, on build-box' }).click();
  const strip = page.getByRole('status', { name: 'Theo is working on this' });
  await expect(strip).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('main textarea:not(.xterm-helper-textarea)')).toHaveCount(0);
  await strip.getByRole('button', { name: 'Knock' }).click();
  await expect(strip.getByRole('button', { name: 'Knocked' })).toBeDisabled();
  await page.screenshot({ path: shot('04-knocked') });
});
