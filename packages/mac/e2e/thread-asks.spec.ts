import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * A chat answers what its threads ask (threads/ThreadAsks.tsx): a card above its box for each
 * question, plan or approval of a thread under it. The answer goes to the thread, the card goes,
 * and the chat is back in Working. Screenshots go to $BELUGA_SHOTS_DIR when it's set.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').first();
const cards = (page: Page) => page.getByTestId('thread-asks');
const shots = process.env.BELUGA_SHOTS_DIR;

/** A screenshot of the moment, once the "worktree is set up" toast no longer covers the card. */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.getByText(/worktree is set up/).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('a chat answers its thread’s question, plan and approval in a card above its box', async ({ page, demo }) => {
  test.setTimeout(150_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await client.api.session.setPrefs({ agentThreads: true, chatCategories: true });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().hover();
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByLabel('Worktree name').fill('e2e-lead');
  await composer(page).fill('start threads: kid-one=claude:keep working; kid-two=claude:finish now; kid-three=claude:finish now');
  await page.getByRole('button', { name: /Create Worktree/ }).click();
  const named = (name: string) => client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.name === name);
  for (const name of ['kid-two', 'kid-three']) await expect.poll(() => named(name)?.thread?.outcome?.state, { timeout: 40_000 }).toBe('done');
  const two = `ws:${named('kid-two')!.id}`;
  const three = `ws:${named('kid-three')!.id}`;
  const said = (channel: string) => client.store.getState().log.filter((l) => l.channel === channel && l.type === 'agent').map((l) => l.text).join('\n');
  const inbox = sidebar(page).getByRole('region', { name: 'Inbox' });
  const working = sidebar(page).getByRole('region', { name: 'Working' });
  const lead = (region: ReturnType<Page['getByRole']>) => region.getByRole('button', { name: /^e2e-lead · / });
  await expect(lead(working)).toBeVisible({ timeout: 20_000 });

  // A thread asks: the chat shows the question, with its thread, and its row says Input.
  await client.api.session.submit('pick the session store', { channel: two });
  await expect(cards(page)).toContainText('A thread needs you', { timeout: 30_000 });
  await expect(cards(page)).toContainText('kid-two');
  await expect(cards(page)).toContainText('Which session store should auth use?');
  await expect(lead(inbox)).toContainText('Input');
  await shot(page, '01-thread-question');

  // Answered here, it goes to the thread: the card goes, and the chat is back in Working.
  await cards(page).getByRole('radio', { name: /Redis/ }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect.poll(() => said(two), { timeout: 20_000 }).toContain('Going with **Redis**');
  await expect(lead(working)).toBeVisible({ timeout: 20_000 });

  // A thread's plan: Approve here approves it in the thread.
  await client.api.session.setPlanMode(three, true);
  await client.api.session.submit('add a login page', { channel: three });
  await expect(page.getByTestId('thread-plan')).toBeVisible({ timeout: 30_000 });
  await expect(cards(page)).toContainText('kid-three');
  await expect(lead(inbox)).toContainText('Plan');
  await shot(page, '02-thread-plan');
  await page.getByTestId('thread-plan').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByTestId('thread-plan')).toHaveCount(0);

  // A thread's approval: its own Allow once and Don't allow, here.
  await client.api.session.submit('read my ssh key', { channel: two });
  await expect(cards(page).getByRole('alertdialog', { name: 'Approval needed' })).toBeVisible({ timeout: 30_000 });
  await expect(cards(page)).toContainText('kid-two');
  await expect(lead(inbox)).toContainText('Approval');
  await shot(page, '03-thread-approval');
  await cards(page).getByRole('button', { name: 'Allow once' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect.poll(() => said(two), { timeout: 20_000 }).toContain('You allowed it once');
  client.close();
});
