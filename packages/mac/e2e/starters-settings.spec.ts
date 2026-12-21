import path from 'node:path';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test } from './fixtures.js';

/**
 * Settings › Starter Prompts: "Add a project" opens a menu of the projects not listed yet (Return
 * opens it, Escape closes it, a pick adds that project's section). In the box, a starter prompt is a
 * toggle button: pressed when it's sent, not when it's left out.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

test('Add a project opens a menu from the keyboard and adds its section', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('combobox', { name: 'Search settings' }).fill('Starter Prompts');
  await page.keyboard.press('Enter');

  const adder = dialog.getByRole('button', { name: 'Add starter prompts for a project' });
  await expect(adder).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'starters-1-add-project.png') });

  await adder.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Add starter prompts for a project' });
  await expect(menu).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'starters-2-menu.png') });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(dialog).toBeVisible();

  await adder.focus();
  await page.keyboard.press('Space');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: /bob-api/ }).click();
  await expect(dialog.locator('[data-starter-scope="p:bob-api"]')).toBeVisible();
});

test('a starter prompt in the box is a toggle button', async ({ page, demo }) => {
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await client.api.session.setPrefs({ starters: [{ id: 'rule-1', title: 'A test rule', body: 'Run the tests before you say it works.', scope: { kind: 'all' }, on: true }] });
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
  await page.keyboard.press('Meta+n');

  const chip = page.getByRole('button', { name: /^A test rule: sent/ }).first();
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  const box = page.locator('[data-starters]').first();
  const on = await chip.boundingBox();
  await box.screenshot({ path: path.join(SHOTS, 'starters-3-chip-on.png') });

  await chip.click();
  const off = page.getByRole('button', { name: /^A test rule: left out/ }).first();
  await expect(off).toHaveAttribute('aria-pressed', 'false');
  await page.mouse.move(0, 0);
  await box.screenshot({ path: path.join(SHOTS, 'starters-4-chip-off.png') });
  // Same size either way: nothing moves when it flips.
  expect((await off.boundingBox())?.height).toBe(on?.height);

  await off.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^A test rule: sent/ }).first()).toHaveAttribute('aria-pressed', 'true');
  await box.screenshot({ path: path.join(SHOTS, 'starters-5-chip-focus.png') });
});
