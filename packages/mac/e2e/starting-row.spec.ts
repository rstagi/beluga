import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { newWorktreeNoChat } from './helpers.js';

/**
 * Work starting on another computer (BLG-1435): going elsewhere leaves a "Being made on build-box"
 * row under its project that opens its page again; when it can't start, the row says so, and its
 * page keeps what you sent with Try Again.
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');

/** Holds `method`'s calls; `fail` answers each with an error, as a computer that can't make it. */
async function holdToFail(page: Page, method: string): Promise<{ held: () => number; fail: (error: string) => void }> {
  const waiting: Array<{ id: unknown; reply: (s: string) => void }> = [];
  await page.routeWebSocket(/.*/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      const frame = typeof message === 'string' && message.startsWith('{') ? (JSON.parse(message) as { t?: string; method?: string; id?: unknown }) : undefined;
      if (frame?.t === 'call' && frame.method === method) waiting.push({ id: frame.id, reply: (s) => ws.send(s) });
      else server.send(message);
    });
  });
  return { held: () => waiting.length, fail: (error) => waiting.splice(0).forEach((w) => w.reply(JSON.stringify({ t: 'result', id: w.id, ok: false, error }))) };
}

test('work starting on another computer keeps a sidebar row, and a failed start keeps your words', async ({ page }) => {
  const daemon = await holdToFail(page, 'workspaces.startWorktree');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await page.goto('/');
  await newWorktreeNoChat(page, 'bob-api');
  await page.getByRole('button', { name: /^Runs on / }).click();
  await page.getByRole('menu', { name: 'Runs on' }).getByRole('menuitem', { name: /^build-box/ }).click();
  await page.getByRole('textbox', { name: 'Worktree name' }).fill('rate-limits');
  await page.locator('textarea:not(.xterm-helper-textarea)').first().fill('Add rate limits to the public API');
  await page.getByRole('button', { name: /Create Worktree/ }).first().click();

  // Its page, while it's made there: add a message, then go elsewhere.
  const starting = page.getByLabel('Starting on build-box');
  await expect(starting).toBeVisible();
  await expect.poll(daemon.held, { timeout: 20_000 }).toBe(1);
  await starting.getByRole('textbox', { name: 'Add a message' }).fill('and log who hits them');
  await starting.getByRole('textbox', { name: 'Add a message' }).press('Enter');
  const other = sidebar.getByRole('button', { name: 'add-auth', exact: true });
  if (!(await other.isVisible())) await sidebar.getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await other.click();
  await expect(starting).toBeHidden();
  const row = sidebar.getByRole('button', { name: /^Add rate limits to the public API: Being made on build-box/ });
  await expect(row).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'blg-1435-being-made-row.png') });

  // It can't start there: the row says so, and opens its page with your words and Try Again.
  daemon.fail('No space left on device');
  const failed = sidebar.getByRole('button', { name: /^Add rate limits to the public API: Couldn’t start on build-box/ });
  await expect(failed).toBeVisible();
  await failed.click();
  await expect(starting.getByRole('alert')).toContainText('No space left on device');
  await expect(starting.getByText('Add rate limits to the public API')).toBeVisible();
  await expect(starting.getByText('and log who hits them')).toBeVisible();
  await expect(starting.getByRole('button', { name: 'Try Again' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'blg-1435-failed-start-kept.png') });

  // Back keeps it in its row; Discard lets it go.
  await starting.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(failed).toBeVisible();
  await failed.click();
  await starting.getByRole('button', { name: 'Discard' }).click();
  await expect(failed).toBeHidden();
});
