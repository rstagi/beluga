import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * BLG-63: the sidebar search's last row asks about the query in a new Ask chat of Your Mac. Its agent
 * only reads chats, and answers with the chips of the chats it used: on demo data, the "Webhook tests
 * fail on CI" and "CI keeps going red" chats, where flaky tests were fixed. A follow-up works there too.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const field = (page: Page) => sidebar(page).getByRole('textbox', { name: 'Search chats and messages' });
const results = (page: Page) => sidebar(page).getByRole('listbox', { name: 'Search results' });
const box = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');
/** SHOTS=<folder>: save screenshots there. */
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('the sidebar search’s last row asks about the query, and the answer cites the right chats with chips', async ({ page }) => {
  await page.goto('/');
  await field(page).fill('how did we fix the flaky tests?');
  const ask = results(page).getByRole('option').last();
  await expect(ask).toContainText('Ask about “how did we fix the flaky tests?”');
  await shot(page, '01-ask-row');
  await ask.click();

  // A new chat of Your Mac, open now, titled by the question.
  const tab = page.getByRole('tablist', { name: /^Your (Mac|Windows|Linux)’s chats$/ }).getByRole('tab', { selected: true });
  await expect(tab).toContainText('how did we fix');
  const answer = page.locator('main [data-md]').filter({ hasText: 'about it' }).last();
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(answer.getByRole('button', { name: /Webhook tests fail on CI/ })).toBeVisible();
  await expect(answer.getByRole('button', { name: /CI keeps going red/ })).toBeVisible();
  await expect(answer).toContainText('fake timers');
  await shot(page, '02-answer');

  // A follow-up in the same chat.
  await box(page).fill('and the e2e one?');
  await box(page).press('Enter');
  await expect(page.locator('main [data-md]').filter({ hasText: 'about it' })).toHaveCount(2, { timeout: 30_000 });
  await shot(page, '03-follow-up');
});

test('the Sources tab lists the cited chats in order, with excerpt, project, date and archived mark; Open jumps to the message', async ({ page }) => {
  await page.goto('/');
  await field(page).fill('how did we fix the flaky tests?');
  await results(page).getByRole('option').last().click();
  await expect(page.locator('main [data-md]').filter({ hasText: 'about it' }).last()).toBeVisible({ timeout: 30_000 });

  const rows = page.getByRole('list', { name: 'Sources' }).getByRole('listitem');
  await expect(rows).toHaveCount(2);
  // In the order the answer cites them.
  await expect(rows.nth(0)).toContainText('CI keeps going red');
  await expect(rows.nth(0)).toContainText('landing');
  await expect(rows.nth(0)).toContainText('archived');
  await expect(rows.nth(0)).toContainText('The sign-in e2e test was flaky');
  await expect(rows.nth(1)).toContainText('Webhook tests fail on CI');
  await expect(rows.nth(1)).toContainText('bob-api');
  await shot(page, '04-sources');

  await rows.nth(1).getByRole('button', { name: 'Open Webhook tests fail on CI' }).click();
  await expect(page.locator('[data-jumped="true"]')).toContainText('fake timers');
  await shot(page, '05-opened');
});

const overlay = (page: Page) => page.getByRole('dialog', { name: 'Find or do anything' });
const findBox = (page: Page) => overlay(page).getByPlaceholder('Find a chat, or go to, do or start anything…');
const askTab = (page: Page) => page.getByRole('tablist', { name: /^Your (Mac|Windows|Linux)’s chats$/ }).getByRole('tab', { selected: true });

async function find(page: Page, words: string): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'bob-api' }).first().waitFor();
  await page.keyboard.press('ControlOrMeta+K');
  await findBox(page).fill(words);
}

test('⌘K: Tab with a query starts an Ask chat with it and closes the overlay (BLG-71)', async ({ page }) => {
  await find(page, 'how did we fix the flaky tests?');
  await expect(overlay(page).getByText('Ask your agent')).toBeVisible();
  await shot(page, '06-overlay-tab');
  await page.keyboard.press('Tab');
  await expect(overlay(page)).toBeHidden();
  await expect(askTab(page)).toContainText('how did we fix');
  const answer = page.locator('main [data-md]').filter({ hasText: 'about it' }).last();
  await expect(answer.getByRole('button', { name: /CI keeps going red/ })).toBeVisible({ timeout: 30_000 });
  await shot(page, '07-overlay-answer');
});

test('⌘K: nothing found, the Ask button and Enter start an Ask chat (BLG-71)', async ({ page }) => {
  await find(page, 'zzqxv nobody said this');
  await overlay(page).getByRole('button', { name: /Ask/ }).click();
  await expect(overlay(page)).toBeHidden();
  await expect(askTab(page)).toContainText('zzqxv nobody');
  await expect(page.locator('main [data-md]').filter({ hasText: 'I found nothing' }).last()).toBeVisible({ timeout: 30_000 });

  await page.keyboard.press('ControlOrMeta+K');
  await findBox(page).fill('qqzzxwv');
  await expect(overlay(page).getByText('No chat says “qqzzxwv”')).toBeVisible();
  await findBox(page).press('Enter');
  await expect(overlay(page)).toBeHidden();
  await expect(askTab(page)).toContainText('qqzzxwv');
});
