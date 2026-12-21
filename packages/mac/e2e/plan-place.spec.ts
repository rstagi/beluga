import { openWork, showChats } from './helpers.js';
import { expect, test, type Page } from './fixtures.js';

/**
 * A plan's row in the chats reopens it the way you last saw it there: its whole conversation (the
 * right panel open or closed as you left it), or its page opened full size. Back doesn't change it
 * (BLG-1270), and opening the plan from Work always shows its page without changing it.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
// Hidden, the panel is out of the accessibility tree too, so it's found by its label here.
const aside = (page: Page) => page.locator('aside[aria-label="Panel"]');
const planTab = (page: Page) => panel(page).getByRole('tab', { name: 'Plan', exact: true });
const wholePlan = (page: Page) => page.getByRole('complementary', { name: 'Conversation' });
const box = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)').last();
const bobApi = (page: Page) => sidebar(page).getByRole('button', { name: 'bob-api' }).first();

/** Another chat (a worktree of bob-api), where the panel is shown or hidden for the window. */
async function elsewhere(page: Page): Promise<void> {
  await showChats(page);
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await bobApi(page).click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(box(page)).toHaveAttribute('placeholder', /add-auth/);
}

async function setPanel(page: Page, open: boolean): Promise<void> {
  if ((await aside(page).getAttribute('aria-hidden')) === String(open)) await page.keyboard.press('ControlOrMeta+Alt+0');
  await expect(aside(page)).toHaveAttribute('aria-hidden', String(!open));
}

test('a plan reopens from its row the way you last saw it in the chats, and from Work always on its page', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Chat plans' });
  if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  const chat = sidebar(page).getByRole('button', { name: 'How do deploys work?' });
  if (!(await chat.isVisible())) await bobApi(page).click({ position: { x: 60, y: 10 } });
  await chat.click();
  await box(page).fill('Turn this into a plan');
  await box(page).press('Enter');
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  await expect(panel(page).getByRole('button', { name: 'Approve Plan' })).toBeVisible({ timeout: 30_000 });
  const row = sidebar(page).locator('[data-plan-row][data-chat-row^="ws:chat-"]').filter({ hasText: /deploy/i });

  // Made in its chat, last seen there: the row opens the chat.
  await elsewhere(page);
  await row.click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(wholePlan(page)).toHaveCount(0);

  // Full size, then Back to the chat (its Plan tab): the row still opens the whole plan (BLG-1270).
  await panel(page).getByRole('button', { name: 'Open the Whole Plan' }).click();
  await expect(wholePlan(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+[');
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(wholePlan(page)).toHaveCount(0);
  await row.click();
  await expect(wholePlan(page)).toBeVisible();

  // Back in the chat with its right panel hidden: the row opens it hidden, though the panel shows elsewhere.
  await page.getByRole('button', { name: 'Open the Whole Conversation' }).click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await setPanel(page, false);
  await elsewhere(page);
  await setPanel(page, true);
  await row.click();
  await expect(page.getByRole('main').getByText('Turn this into a plan').first()).toBeVisible();
  await expect(aside(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(wholePlan(page)).toHaveCount(0);

  // And shown again: it opens shown, on its Plan tab, though the panel is hidden elsewhere.
  await setPanel(page, true);
  await elsewhere(page);
  await setPanel(page, false);
  await row.click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');

  // From Work: always the plan's page, and the row still opens the chat after.
  await openWork(page, 'Plans');
  await page.getByRole('main').getByRole('button', { name: /deploy/i }).first().click();
  await expect(wholePlan(page)).toBeVisible();
  await elsewhere(page);
  await row.click();
  await expect(planTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(wholePlan(page)).toHaveCount(0);

  // Its page from the message box's Open Plan (where a worktree, with no Plan tab, has it): the row opens the page again, not the chat.
  await setPanel(page, false);
  await page.getByRole('main').getByRole('button', { name: 'Open Plan', exact: true }).click();
  await expect(wholePlan(page)).toBeVisible();
  await elsewhere(page);
  await row.click();
  await expect(wholePlan(page)).toBeVisible();
});
