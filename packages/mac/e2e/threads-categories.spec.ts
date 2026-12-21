import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * Child threads with the sidebar categories on (BLG-332, BLG-333): a chat's category speaks for the
 * threads it started, which have no row, and Remind Me Later puts them off with it until one asks. Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
const shots = process.env.BELUGA_SHOTS_DIR;

/** A screenshot, and a beat on it so that the recording shows the same moment. */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.screenshot({ path: `${shots}/${name}.png` });
  await page.waitForTimeout(1500);
}

test.use({ video: shots ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });

test('a chat’s category row speaks for its threads, and Remind Me Later takes them along', async ({ page, demo }) => {
  test.setTimeout(120_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await client.api.session.setPrefs({ agentThreads: true, chatCategories: true });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().hover();
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByLabel('Worktree name').fill('e2e-lead');
  await composer(page).fill('start threads: kid-one=claude:keep working; kid-two=claude:finish now; kid-three=codex:finish now');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  const named = (name: string) => client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === name);
  for (const name of ['kid-two', 'kid-three']) await expect.poll(() => named(name)?.thread?.outcome?.state, { timeout: 40_000 }).toBe('done');

  // It works while a thread does, in Working, and no thread has a row in any category.
  const working = sidebar(page).getByRole('region', { name: 'Working' });
  const unfold = async (region: ReturnType<Page['getByRole']>): Promise<void> => {
    const head = region.locator('[aria-expanded]').first();
    if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  };
  await expect(working).toBeVisible({ timeout: 20_000 });
  await unfold(working);
  const lead = (region: ReturnType<Page['getByRole']>) => region.getByRole('button', { name: /^e2e-lead · / });
  await expect(lead(working)).toBeVisible({ timeout: 20_000 });
  await expect(lead(working).locator('[data-harness="claude"]')).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^kid-(one|two|three)/ })).toHaveCount(0);
  await shot(page, 'c1-category-speaks');

  // Put off till later, the chat takes its threads along.
  await lead(working).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remind Me Later' }).hover();
  await page.getByRole('menuitem', { name: /^In 1 Hour/ }).click();
  const later = sidebar(page).getByRole('region', { name: 'Later' });
  await expect(later).toBeVisible();
  await unfold(later);
  await expect(lead(later)).toBeVisible();
  await expect(sidebar(page).getByRole('button', { name: /^kid-(one|two|three)/ })).toHaveCount(0);
  await shot(page, 'c2-later-takes-them');

  // A thread that asks brings the chat back.
  await client.api.session.submit('pick the session store', { channel: `ws:${named('kid-two')!.id}` });
  const inbox = sidebar(page).getByRole('region', { name: 'Inbox' });
  await expect(lead(inbox)).toHaveAttribute('data-signal-row', 'needs', { timeout: 30_000 });
  await shot(page, 'c3-a-thread-asks');
  client.close();
});
