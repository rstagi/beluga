import { expect, test, type Page } from './fixtures.js';

/** A calm sidebar: conversations, and its places in a bar at the bottom; Search, Usage and the terminal elsewhere, one click or key away. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('Your Mac is pinned at the top, and Overview, Work, Sentinel and Files are a bar in the bottom card', async ({ page }) => {
  // Running plans keep a row under Your Mac (KLD-18, BLG-197); the places have none.
  const top = sidebar(page).locator('section').first();
  await expect(top.getByRole('button').first()).toHaveAccessibleName(/^Your Mac/);
  for (const gone of ['Overview', 'Work', 'Sentinel', 'Files', 'Search', 'Usage', 'Terminal']) await expect(top.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
  const places = sidebar(page).getByRole('group', { name: 'Places' });
  await expect(places.getByRole('button')).toHaveCount(4);
  // Each one opens its page and is marked while you're there, from the keyboard too.
  for (const [name, title] of [['Files', 'Files'], ['Sentinel', 'Sentinel'], ['Overview', 'Overview']] as const) {
    const place = places.getByRole('button', { name: new RegExp(`^${name}`) });
    await place.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('header').first()).toContainText(title);
    await expect(place).toHaveAttribute('aria-current', 'page');
  }
  await places.getByRole('button', { name: 'Work', exact: true }).click();
  await expect(page.getByRole('tablist', { name: 'Work' })).toBeVisible();
  await expect(places.locator('[aria-current="page"]')).toHaveCount(1);
});

test('Search from the toolbar, Usage from the icon in the sidebar’s bottom card, places by ⌘ key', async ({ page }) => {
  await page.getByRole('button', { name: 'Search', exact: true }).first().click();
  await expect(page.locator('header').first()).toContainText('Search');
  await sidebar(page).getByRole('button', { name: 'Usage', exact: true }).click();
  await expect(page.locator('header').first()).toContainText('Usage');
  await page.keyboard.press('Meta+Digit2');
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
  await page.keyboard.press('Meta+Digit1');
  await expect(page.locator('header').first()).toContainText('Overview');
});
