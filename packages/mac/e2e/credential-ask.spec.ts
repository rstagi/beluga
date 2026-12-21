import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * Your own agent wants a credential file (BLG-1251): the card says in plain words what it is and what
 * yes means, offers only Allow once / Don't allow, and a command that names one folds to one line.
 * BELUGA_SHOTS_DIR keeps a screenshot of each card. The demo agent reads nothing.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const shots = process.env.BELUGA_SHOTS_DIR;

test('a credential file asks Allow once, in plain words', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().hover();
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByLabel('Worktree name').fill('e2e-keys');
  await composer(page).fill('read my ssh key');
  await page.getByRole('button', { name: /Create Worktree/ }).click();

  // 1. One key: what it is, what yes means, and only once.
  const approval = page.getByRole('alertdialog', { name: 'Approval needed' });
  await expect(approval).toContainText('Your agent wants to read your private SSH key id_ed25519', { timeout: 20_000 });
  await expect(approval).toContainText('sign in to your servers and GitHub as you');
  await expect(approval.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(approval.getByRole('button', { name: /^Always/ })).toHaveCount(0);
  if (shots) await approval.screenshot({ path: `${shots}/credential-01-key-card.png` });
  await approval.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.getByText('You allowed it once').last()).toBeVisible({ timeout: 20_000 });

  // 2. A command that names one: the name it matched, why, and the command on one line.
  await composer(page).fill('check my npm login');
  await composer(page).press('Enter');
  await expect(approval).toContainText('names a credential file: “.npmrc”', { timeout: 20_000 });
  await expect(approval).toContainText('nothing secret is read');
  if (shots) await approval.screenshot({ path: `${shots}/credential-02-command-card.png` });
  await approval.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(page.getByText('You said no, so I did not look at your npm login').last()).toBeVisible({ timeout: 20_000 });
});
