import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * A picture opened in full (BLG-1064): it is the file as it is now, not a copy read before it was
 * written again; and from a friend's shared worktree's Scratch it opens across the center too,
 * instead of putting the panel away with nothing in its place.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const tab = (page: Page, name: string) => panel(page).getByRole('tablist', { name: 'Panel' }).getByRole('tab', { name, exact: true });
const where = (page: Page) => page.getByRole('main').getByRole('navigation', { name: 'Path' });

// 2×2 PNGs, red and blue (of different sizes, so the bytes shown tell which one it is).
const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==', 'base64');
const BLUE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNkYPjPwMDAxMAAAA0GAQOqgnhHAAAAAElFTkSuQmCC', 'base64');

/** Saved the way screenshot tools and editors save: a new file put in its place. */
const replace = (file: string, body: Buffer): void => {
  writeFileSync(`${file}.tmp`, body);
  renameSync(`${file}.tmp`, file);
};

/** How many bytes the picture on screen was read from. */
const bytesOf = (img: Locator): Promise<number> => img.evaluate(async (el: HTMLImageElement) => (await (await fetch(el.src)).arrayBuffer()).byteLength);

test('a picture written again shows its new self when opened in full', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page).getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  const row = sidebar(page).getByRole('button', { name: 'webhook-retries', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /webhook-retries/);
  await page.keyboard.press('Meta+Alt+1');
  await expect(tab(page, 'Scratch')).toHaveAttribute('aria-selected', 'true');
  const dir = (await panel(page).getByRole('button', { name: 'Show in Finder' }).getAttribute('title'))!;
  expect(dir).toMatch(/\/\.beluga\/scratch$/);

  writeFileSync(path.join(dir, 'shot.png'), RED);
  const files = panel(page).getByRole('listbox', { name: 'Scratch files' });
  await files.getByRole('option', { name: /shot\.png/ }).click();
  const preview = panel(page).getByRole('region', { name: 'shot.png' });
  await preview.getByRole('button', { name: 'Open in full' }).click();
  await expect(where(page)).toContainText('shot.png');
  const full = page.getByRole('main').locator('img');
  await expect.poll(() => bytesOf(full)).toBe(RED.length);

  // Back, and the picture is saved again: a new file put in its place, twice (a live screenshot).
  await page.keyboard.press('Escape');
  replace(path.join(dir, 'shot.png'), BLUE);
  await page.waitForTimeout(600);
  replace(path.join(dir, 'shot.png'), RED);
  await page.waitForTimeout(600);
  replace(path.join(dir, 'shot.png'), BLUE);

  // Scratch shows the new one, and so does full size (not the copy read the first time).
  await files.getByRole('option', { name: /shot\.png/ }).click();
  await expect.poll(() => bytesOf(preview.locator('img'))).toBe(BLUE.length);
  await preview.getByRole('button', { name: 'Open in full' }).click();
  await expect(where(page)).toContainText('shot.png');
  await expect.poll(() => bytesOf(full)).toBe(BLUE.length);
});

test("a picture in a friend's shared worktree's Scratch opens in full, and Esc comes back", async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const payments = sidebar(page).getByRole('button', { name: 'payments' });
  await expect(payments.or(sidebar(page).getByRole('button', { name: 'bob-api, shared by bob' }))).toBeVisible({ timeout: 15_000 });
  if (!(await payments.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api, shared by bob' }).getByRole('button', { name: "Show what's in bob-api" }).click();
  await payments.click();
  await expect(page.getByText(/retries keep double-charging/)).toBeVisible();

  if (!(await tab(page, 'Scratch').isVisible())) await page.keyboard.press('Meta+Alt+1');
  await tab(page, 'Scratch').click();
  const files = panel(page).getByRole('listbox', { name: 'Scratch files' });
  await files.getByRole('option', { name: /checkout-error\.png/ }).click();
  await panel(page).getByRole('region', { name: 'checkout-error.png' }).getByRole('button', { name: 'Open in full' }).click();

  // Across the center, the picture itself, with the panel out of the way while it's there.
  await expect(where(page)).toContainText('checkout-error.png');
  await expect(page.getByRole('main').locator('img')).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await page.screenshot({ path: '../../.beluga/scratch/02-shared-full-size.png' });

  // Esc: back to the shared worktree, its panel where it was.
  await page.keyboard.press('Escape');
  await expect(where(page)).toHaveCount(0);
  await expect(page.getByText(/retries keep double-charging/)).toBeVisible();
  await expect(tab(page, 'Scratch')).toHaveAttribute('aria-selected', 'true');
});
