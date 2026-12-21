import { expect, test } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * Straight to main (BLG-973): the New Worktree page (the project's ••• › New worktree (no chat)…) has
 * a When done pop-up, Stay on its branch or Straight to main, remembered for the project.
 */

const SHOTS = process.env.BELUGA_SHOTS;

test('a new worktree can go straight to main, and the project remembers it', async ({ page }) => {
  await page.goto('/');
  await newWorktreeNoChat(page, 'bob-api');
  const draft = page.getByRole('group', { name: 'New worktree' });
  const then = draft.getByRole('combobox', { name: 'When done' });
  await expect(then).toHaveText(/On its branch/);
  await then.click();
  const menu = page.getByRole('listbox', { name: 'When done' });
  await expect(menu.getByRole('option')).toHaveText([/Stay on its branch/, /Straight to main/]);
  if (SHOTS) await draft.screenshot({ path: `${SHOTS}/01-draft-then-menu.png` });
  await menu.getByRole('option', { name: /Straight to main/ }).click();
  await expect(then).toHaveText(/Straight to main/);

  // The next New Worktree page in the same project starts the same way.
  await page.goto('/');
  await newWorktreeNoChat(page, 'bob-api');
  await expect(page.getByRole('group', { name: 'New worktree' }).getByRole('combobox', { name: 'When done' })).toHaveText(/Straight to main/);
  if (SHOTS) await page.getByRole('group', { name: 'New worktree' }).screenshot({ path: `${SHOTS}/02-draft-straight-to-main.png` });

  // Back to its own branch: remembered too.
  await page.getByRole('group', { name: 'New worktree' }).getByRole('combobox', { name: 'When done' }).click();
  await page.getByRole('listbox', { name: 'When done' }).getByRole('option', { name: /Stay on its branch/ }).click();
  await page.goto('/');
  await newWorktreeNoChat(page, 'bob-api');
  await expect(page.getByRole('group', { name: 'New worktree' }).getByRole('combobox', { name: 'When done' })).toHaveText(/On its branch/);
});
