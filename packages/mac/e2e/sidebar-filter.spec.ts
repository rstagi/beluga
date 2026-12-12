import { expect, test, type Page } from './fixtures.js';

/** The sidebar's chat filter: a button beside the search, chips for what's on, rows that don't pass hidden. */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

test('the filter opens from the keyboard, hides the rows that fail, and its chips take it off', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  const unfold = sidebar(page).getByRole('button', { name: "Show what's in bob-api" }).first();
  if (await unfold.isVisible()) await unfold.click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  const button = sidebar(page).getByRole('button', { name: 'Filter chats', exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: 'Filter chats' });
  await expect(card.getByRole('group', { name: 'Type' })).toBeVisible();
  await card.getByRole('group', { name: 'Type' }).getByRole('checkbox', { name: 'Project question' }).check();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  // A question asked in bob-api stays; its worktrees go, and so does a project with nothing left.
  await expect(sidebar(page).getByRole('button', { name: 'Filter chats, 1 on' })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: 'How do deploys work?', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toHaveCount(0);
  await expect(sidebar(page).getByRole('button', { name: 'landing', exact: true })).toHaveCount(0);
  await sidebar(page).getByRole('group', { name: 'Filters on' }).getByRole('button', { name: 'Remove the filter Project question' }).click();
  await expect(sidebar(page).getByRole('button', { name: 'add-auth', exact: true })).toBeVisible();
  await expect(sidebar(page).getByRole('group', { name: 'Filters on' })).toHaveCount(0);
});
