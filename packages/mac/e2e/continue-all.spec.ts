import { expect, test, type Page } from './fixtures.js';

/**
 * The connection to Anthropic dropped in several chats at once (BLG-1273): the failed card offers
 * Continue All N Chats and Continue This Chat. The demo's
 * Claude fails this way when told "connection lost" (src/agent/mock.ts).
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').first();
const SHOTS = process.env.BELUGA_SHOTS;
const LOST = 'Claude Code lost its connection to Anthropic';

async function open(page: Page, name: string): Promise<void> {
  const row = sidebar(page).getByRole('button', { name, exact: true });
  // new-hero is in the landing project, the others in bob-api: open the one it's in.
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: name === 'new-hero' ? 'landing' : 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

async function dropIn(page: Page, name: string): Promise<void> {
  await open(page, name);
  await composer(page).fill('connection lost');
  await composer(page).press('Enter');
  await expect(page.getByText(LOST).last()).toBeVisible({ timeout: 30_000 });
}

test('an outage in several chats continues them all in one click', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await dropIn(page, 'new-hero');
  // One chat stopped: plain Continue.
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  await dropIn(page, 'webhook-retries');
  await dropIn(page, 'add-auth');

  const all = page.getByRole('button', { name: 'Continue All 3 Chats' });
  await expect(all).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue This Chat' })).toBeVisible();
  await expect(page.getByText('2 other chats stopped too')).toBeVisible();
  if (SHOTS) await page.locator('[data-turn="error"]').last().screenshot({ path: `${SHOTS}/continue-all-card.png` });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/continue-all.png` });

  await all.click();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/continue-all-sent.png` });
});
