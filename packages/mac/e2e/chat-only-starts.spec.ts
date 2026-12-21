import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat, showChats } from './helpers.js';

/**
 * Only chats are started by hand: a chat's agent gets worktrees itself when it needs to change files
 * (work_in_project). New Chat is the one main action on a project's row, home and Overview; a worktree
 * with no chat stays in the project's ••• menu and the palette. BELUGA_SHOTS_DIR=<folder> saves screenshots.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shots = process.env.BELUGA_SHOTS_DIR;
const projectRow = (page: Page, name = 'bob-api') => sidebar(page).getByRole('button', { name, exact: true }).and(page.locator('[aria-expanded]')).first();

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
});

test('a project’s row offers New chat on hover, and no New worktree', async ({ page }) => {
  const row = projectRow(page);
  await row.hover();
  await expect(sidebar(page).getByRole('button', { name: 'New chat in bob-api', exact: true })).toBeVisible();
  if (shots) {
    const box = (await row.boundingBox())!;
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${shots}/sidebar-row.png`, clip: { x: 0, y: Math.max(0, box.y - 40), width: box.x + box.width + 8, height: box.height + 80 } });
  }
  await expect(sidebar(page).getByRole('button', { name: 'New worktree in bob-api', exact: true })).toHaveCount(0);
});

test('a project’s home starts a chat: no New Worktree there', async ({ page }) => {
  await projectRow(page).click();
  await expect(page.getByRole('heading', { level: 1, name: 'bob-api' })).toBeVisible();
  const section = page.getByRole('region', { name: 'Start something' });
  await expect(section.getByRole('tab', { name: 'New Chat' })).toHaveAttribute('aria-selected', 'true');
  if (shots) {
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/project-home.png` });
  }
  await expect(section.getByRole('tab', { name: 'New Worktree' })).toHaveCount(0);
  await expect(section.getByRole('button', { name: /^Start Chat/ })).toBeVisible();
});

test('a worktree with no chat is still there: the project’s ••• menu and the palette', async ({ page }) => {
  await newWorktreeNoChat(page, 'bob-api');
  await expect(page.getByRole('group', { name: 'New worktree' })).toBeVisible();
  await page.keyboard.press('Meta+K');
  await page.keyboard.type('New worktree (no chat) in bob-api');
  await expect(page.getByRole('option', { name: /New worktree \(no chat\) in bob-api/ }).first()).toBeVisible();
});

test('the Overview’s project heading starts a chat in that project', async ({ page }) => {
  await page.goto('/');
  const group = page.getByRole('region', { name: 'bob-api' }).or(page.locator('section[aria-label="bob-api"]')).first();
  await expect(group.getByRole('button', { name: 'New Chat' })).toBeVisible();
  await expect(group.getByRole('button', { name: 'New Worktree' })).toHaveCount(0);
});
