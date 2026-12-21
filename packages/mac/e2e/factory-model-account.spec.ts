import { expect, test, type Page } from './fixtures.js';

/**
 * The model selector picks the account on a factory (BLG-1589), against the demo's factory scene:
 * Claude's models under Mine and build-box's, Codex greyed with why and Sign In…, the local models
 * under On build-box; a pick sets model and account in one go, the chip shows a small account mark,
 * and no Runs With chip exists.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-model/${name}.png`;

async function join(page: Page): Promise<void> {
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
}

test('on a factory, the model selector lists models by account, light and dark', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await join(page);
  await sidebar(page).getByRole('button', { name: 'New chat (not tied to a project)' }).click();
  await page.getByRole('button', { name: /^Runs on / }).first().click();
  await page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^build-box/ }).click();
  await expect(page.locator('[data-runs-with]')).toHaveCount(0);

  const chip = page.getByRole('button', { name: 'Agent, model and effort' }).first();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await chip.click();
    const accounts = page.locator('[data-factory-accounts]');
    await expect(accounts.locator('[data-account="mine:claude"]')).toBeVisible();
    await expect(accounts.locator('[data-account="factory:runner-claude"]')).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: shot(`01-claude-accounts-${scheme}`) });
    await page.getByRole('tab', { name: 'Codex' }).click();
    await expect(page.locator('[data-account="mine:codex"][data-account-off]')).toContainText('Not signed in on build-box');
    await expect(page.locator('[data-account="mine:codex"]').getByRole('button', { name: 'Sign In…' })).toBeVisible();
    await page.screenshot({ path: shot(`02-codex-greyed-${scheme}`) });
    await page.getByRole('tab', { name: 'On build-box' }).click();
    await expect(page.locator('[data-factory-local]')).toContainText('qwen3-coder:30b');
    await page.screenshot({ path: shot(`03-local-${scheme}`) });
    await page.keyboard.press('Escape');
  }

  // A pick under build-box's account sets both: the chip carries the factory's mark.
  await chip.click();
  await page.locator('[data-account="factory:runner-claude"]').getByRole('radio').first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-account-mark="factory"]').first()).toBeVisible();
  // A local model: the chip says it.
  await chip.click();
  await page.getByRole('tab', { name: 'On build-box' }).click();
  await page.getByRole('radio', { name: /qwen3-coder:30b/ }).click();
  await expect(chip).toContainText('qwen3-coder:30b');
  await page.screenshot({ path: shot('04-chip-local') });
});
