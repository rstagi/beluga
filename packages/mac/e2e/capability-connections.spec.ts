import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type OAuthFixture, oauthFixture } from '../../../tests/mcp-oauth-fixture.js';
import { expect, test, type Locator, type Page } from './fixtures.js';

/**
 * Beluga's own connections (Settings › Agent, BLG-10): each server once, a sign-in to a real
 * (fixture) OAuth server, a second account beside it, and the sign-ins removed. The other servers are the demo's made-up ones.
 */

let web: OAuthFixture;
test.beforeAll(async () => void (web = await oauthFixture()));
// Where the demo's Claude keeps its servers (src/capabilities/launch.ts). It takes the demo: this file's home is only known once it runs.
test.beforeEach(({ demo }) => {
  const home = path.join(demo.home, 'demo-agents');
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { notes: { type: 'http', url: web.url } } }));
});
test.afterAll(() => web.close());

const settingsOf = (page: Page): Locator => page.getByRole('dialog', { name: 'Settings' });
const server = (page: Page, name: string): Locator => settingsOf(page).getByRole('group', { name, exact: true });

async function openConnections(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Sidebar' }).waitFor();
  await page.keyboard.press('Meta+,');
  const settings = settingsOf(page);
  await settings.getByRole('combobox', { name: 'Search settings' }).fill('own connections');
  await page.keyboard.press('Enter');
  await expect(settings.getByText('MCP servers through Beluga', { exact: true })).toBeVisible();
}
/** The page opens in your browser, the server sends it back to Beluga, and it says so. */
async function inBrowser(page: Page, press: () => Promise<void>): Promise<void> {
  const [tab] = await Promise.all([page.context().waitForEvent('page'), press()]);
  await expect(tab.getByText('Signed in.')).toBeVisible();
  await tab.close();
}

test('sign in, add an account, and remove all sign-ins', async ({ page }) => {
  await openConnections(page);
  const settings = settingsOf(page);
  // One entry for what Claude and Codex both have, and why one doesn't connect.
  await expect(server(page, 'context7')).toHaveCount(1);
  await expect(server(page, 'context7')).toContainText('Claude and Codex');
  await expect(server(page, 'linear')).toContainText('Connected · 3 tools');
  await expect(server(page, 'sentry')).toContainText('wasn’t found');
  // Which agent goes through Beluga, and why another keeps its own copy.
  await expect(server(page, 'linear')).toContainText('Claude: through Beluga');
  await expect(server(page, 'github')).toContainText('Codex: its own copy. Beluga gets other tools than the agent: only the agent gets merge_pull_request');
  await expect(server(page, 'notes')).toContainText('Claude: its own copy. Beluga needs you to sign in');

  await inBrowser(page, () => server(page, 'notes').getByRole('button', { name: 'Sign In…' }).click());
  await expect(server(page, 'notes')).toContainText('ann@example.com · Connected · 2 tools');

  web.user = 'bob@example.com';
  await inBrowser(page, async () => {
    await server(page, 'notes').getByRole('button', { name: 'More for notes' }).click();
    await page.getByRole('menuitem', { name: 'Add Another Account…' }).click();
  });
  const bob = server(page, 'notes (bob@example.com)');
  await expect(bob).toContainText('Connected');
  await expect(server(page, 'notes (ann@example.com)')).toContainText('Connected');

  await bob.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await bob.getByRole('textbox').fill('Work');
  await page.keyboard.press('Enter');
  const work = server(page, 'notes (Work)');
  await expect(work).toContainText('Connected');
  await work.getByRole('button', { name: /^More for/ }).click();
  await page.getByRole('menuitem', { name: 'Remove Account' }).click();
  await expect(server(page, 'notes')).toContainText('ann@example.com · Connected');

  await expect(settings).toContainText('1 account kept on this computer');
  await settings.getByRole('button', { name: 'Remove All…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove All' }).click();
  await expect(settings).not.toContainText('kept on this computer');
});
