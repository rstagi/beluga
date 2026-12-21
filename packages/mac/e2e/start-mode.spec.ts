import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * A new worktree's page starts as Settings says (Start new work in, its model and effort): what you
 * pick there is that worktree's alone. It keeps it; the next new worktree starts from Settings again.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const agentChip = (page: Page) => page.getByRole('button', { name: 'Agent, model and effort' });

async function newWorktree(page: Page, project: string): Promise<void> {
  await sidebar(page).getByRole('button', { name: project }).first().hover();
  await newWorktreeNoChat(page, project);
  await expect(page.getByRole('group', { name: 'New worktree' })).toBeVisible();
}

test('Plan First and an effort picked for one new worktree stay with it, never with the next', async ({ page }) => {
  await page.goto('/');
  await newWorktree(page, 'bob-api');
  await expect(page.getByRole('button', { name: 'Mode: Act' })).toBeVisible();
  const before = await agentChip(page).getAttribute('title');
  expect(before).not.toMatch(/Max/);

  // This one plans first, thinking at Max.
  await page.getByRole('button', { name: /^Mode: / }).click();
  await page.getByRole('menuitem', { name: /^Plan First/ }).click();
  await expect(page.getByRole('button', { name: 'Mode: Plan First' })).toBeVisible();
  await agentChip(page).click();
  await page.getByRole('radio', { name: 'Max' }).click();
  await page.keyboard.press('Escape');
  await expect(agentChip(page)).toHaveAttribute('title', /Max/);

  await page.getByLabel('Worktree name').fill('e2e-start-mode');
  await composer(page).fill('look around first');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  await expect(sidebar(page).getByRole('button', { name: /^e2e-start-mode/ })).toBeVisible({ timeout: 20_000 });

  // The next new worktree starts as Settings says: Act, and its effort.
  await newWorktree(page, 'bob-api');
  await expect(page.getByRole('button', { name: 'Mode: Act' })).toBeVisible();
  await expect(agentChip(page)).toHaveAttribute('title', before ?? '');

  // The worktree made keeps its own: it planned first (its plan waits for you), thinking at Max.
  await sidebar(page).getByRole('button', { name: /^e2e-start-mode · .*plan/ }).click();
  await expect(agentChip(page)).toHaveAttribute('title', /Max/);
});
