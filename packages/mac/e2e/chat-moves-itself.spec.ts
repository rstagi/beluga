import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test, type Page } from './fixtures.js';
import { showChats } from './helpers.js';

/**
 * A chat gets a worktree of the project it needs to change, and stays the same chat: its history,
 * its place in Chats, a chip for the project, and the worktree's row in that project opens it. Asking
 * where when the project isn't clear is a Beluga card (with New project). BELUGA_SHOTS_DIR=<folder> saves screenshots.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The chat a message of yours went to (startChat answers nothing over the socket). */
async function chatOf(client: SocketClient, text: string): Promise<string> {
  let id = '';
  await expect.poll(() => (id = client.store.getState().log.find((l) => l.type === 'chat' && l.text === text)?.channel.replace(/^ws:/, '') ?? ''), { timeout: 15_000 }).not.toBe('');
  return id;
}
const shots = process.env.BELUGA_SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('a chat with no project gets a worktree of the project it names, and stays the same chat', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README of bob-api');
  const id = await chatOf(client, 'Fix the typo in the README of bob-api');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README of bob-api', exact: true }).first().click();
  await expect(page.getByRole('main').getByText(/Working in bob-api · branch /)).toBeVisible({ timeout: 30_000 });
  // The same chat: what you asked is still there, and it is bob-api's now.
  await expect(page.getByRole('main').getByText('Fix the typo in the README of bob-api').first()).toBeVisible();
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.chat === id), { timeout: 15_000 }).toBe(true);
  // Its row in Chats wears the project's chip; the worktree's row in bob-api opens the chat.
  await expect(sidebar(page).locator('[data-works-in="bob-api"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-worktree]').first()).toBeVisible();
  await shot(page, '01-chat-with-a-worktree');
  client.close();
});

test('when the project isn’t clear, Beluga asks where, and your pick gives it a worktree there', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README');
  const id = await chatOf(client, 'Fix the typo in the README');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README', exact: true }).first().click();
  await expect(page.getByText('Where do you want to work on this?')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('alertdialog', { name: 'Beluga asks' }).getByRole('button', { name: /^New project/ })).toBeVisible();
  await shot(page, '02-where-card');
  await page.getByRole('alertdialog', { name: 'Beluga asks' }).getByRole('button', { name: /^bob-api/ }).click();
  await expect(page.getByRole('main').getByText(/Working in bob-api · branch /)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => client.store.getState().projects.find((p) => p.name === 'bob-api')?.workspaces.some((w) => w.chat === id), { timeout: 15_000 }).toBe(true);
  client.close();
});

test('Work in a Project… in a chat’s ⋯ gives it a worktree by hand: the project, the task, the branch', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'What is in landing?');
  const id = await chatOf(client, 'What is in landing?');
  await sidebar(page).getByRole('button', { name: 'What is in landing?', exact: true }).first().click();
  await page.getByRole('main').locator('header').getByRole('button', { name: 'More for this workspace' }).click();
  await page.getByRole('menuitem', { name: /Work in a Project…/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Work in a Project' });
  await expect(sheet.getByLabel('Project')).toBeVisible();
  await shot(page, '03-work-in-a-project-sheet');
  await sheet.getByLabel('Task').fill('Add a footer');
  await sheet.getByRole('button', { name: 'Start' }).click();
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).some((w) => w.chat === id), { timeout: 30_000 }).toBe(true);
  await shot(page, '04-after-work-in-a-project');
  client.close();
});

test('Info lists the chat’s worktrees: project, branch, state and next step (light and dark)', async ({ page, demo }) => {
  test.setTimeout(90_000);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await showChats(page);
  await client.api.workspaces.startChat('chats', 'Fix the typo in the README of bob-api');
  const id = await chatOf(client, 'Fix the typo in the README of bob-api');
  await sidebar(page).getByRole('button', { name: 'Fix the typo in the README of bob-api', exact: true }).first().click();
  await expect.poll(() => client.store.getState().projects.flatMap((p) => p.workspaces).some((w) => w.chat === id), { timeout: 30_000 }).toBe(true);
  await page.getByRole('tab', { name: 'Info', exact: true }).click();
  const row = page.locator('[data-worktree-row]').first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText('bob-api ·');
  await shot(page, '05-info-worktrees-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, '05-info-worktrees-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  client.close();
});
