import { expect, test, type Page } from './fixtures.js';

/**
 * BLG-61: ⌘K finds chats as you type (mock-up B, Find). Keyboard only: open, type, move with the
 * arrows, Enter opens the chat at its message, Esc closes. Nothing found offers Ask. The sidebar's
 * field opens it too. SHOTS=<folder>: save screenshots there.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const overlay = (page: Page) => page.getByRole('dialog', { name: 'Find or do anything' });
const box = (page: Page) => overlay(page).getByPlaceholder('Find a chat, or go to, do or start anything…');
const chats = (page: Page) => overlay(page).getByRole('group', { name: 'Chats' }).getByRole('option');
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const jumped = (page: Page) => page.locator('[data-jumped="true"]');
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('⌘K, a word, Enter: the chat opens at the message that says it; Esc closes', async ({ page }) => {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().waitFor();
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await composer(page).fill('remember the tamarind key');
  await composer(page).press('Enter');
  await expect(page.getByText('remember the tamarind key').last()).toBeVisible();
  await sidebar(page).getByText(/^Your (Mac|Windows|Linux)$/).click();

  await page.keyboard.press('ControlOrMeta+K');
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('tamarind');
  await expect(chats(page).first()).toContainText('remember the tamarind key');
  await expect(chats(page).first()).toHaveAttribute('aria-selected', 'true');
  await shot(page, 'find-typed');
  if (process.env.SHOTS) {
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await shot(page, 'find-typed-dark');
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  }
  // The arrows go round the rows: the only row stays selected.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(chats(page).first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(overlay(page)).toBeHidden();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await expect(jumped(page)).toContainText('remember the tamarind key');

  await page.keyboard.press('ControlOrMeta+K');
  await expect(overlay(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay(page)).toBeHidden();
});

test('nothing found offers Ask; the commands still run from ⌘K', async ({ page }) => {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().waitFor();
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('zzqxv nobody said this');
  await expect(overlay(page).getByText('No chat says “zzqxv nobody said this”')).toBeVisible();
  await expect(overlay(page).getByRole('button', { name: /Ask/ })).toBeVisible();
  await shot(page, 'find-none');
  // The arrows move between commands.
  await box(page).fill('usage');
  const options = overlay(page).getByRole('option');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  if ((await options.count()) > 1) {
    await page.keyboard.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowUp');
  }
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 }).or(page.getByText('in worktrees')).first()).toBeVisible();
});

test("a click in the sidebar's field opens ⌘K's Find", async ({ page }) => {
  await page.goto('/');
  await sidebar(page).getByRole('textbox', { name: 'Search chats and messages' }).click();
  await expect(box(page)).toBeFocused();
});
