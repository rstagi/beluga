import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';

/**
 * Turns in the main folder (BLG-1068), as someone who picked Work in the Main Folder sees it: the
 * project's box says New Task and where it will work, the first task takes the main folder, the next
 * waits in line, and giving it back returns the folder to you. Each step is pictured (E2E_SHOTS).
 */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

async function shot(page: Page, el: Locator, name: string): Promise<void> {
  await page.waitForTimeout(400);
  await el.screenshot({ path: path.join(SHOTS, `${name}-light.png`) });
}

test('Work in the Main Folder: tasks take turns there, one at a time', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();

  // 1. The choice, from What's a Dev Drive? (as Windows asks it once).
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await page.getByRole('button', { name: 'Project Settings…' }).click();
  const settings = page.getByRole('dialog', { name: 'bob-api Settings' });
  await settings.evaluate(async () => {
    const sheets = (await import('/src/lib/sheets.ts')) as typeof import('../src/lib/sheets.js');
    const id = (sheets.currentSheet?.() as { projectId?: string } | undefined)?.projectId ?? '';
    sheets.openSheet({ kind: 'dev_drive', projectId: id });
  });
  await page.getByRole('dialog', { name: 'Make worktrees instant with a Dev Drive' }).getByRole('button', { name: 'Work in the Main Folder' }).click();
  await shot(page, page.locator('body'), 'turns-1-chosen');

  // 2. The project's box: New Task, where it will work, Start Task.
  await expect(page.getByRole('tab', { name: 'New Task' })).toBeVisible();
  await expect(page.getByText('Tasks take turns in the main folder, one at a time')).toBeVisible();
  await expect(page.getByText('In the main folder · starts now')).toBeVisible();
  await expect(page.getByRole('button', { name: /Start Task/ })).toBeVisible();
  await shot(page, page.locator('body'), 'turns-2-box');

  // 3. The first task gets the main folder at once.
  await composer(page).first().fill('add a health check');
  await page.getByRole('button', { name: /Start Task/ }).click();
  const holding = page.getByRole('note', { name: 'Has the main folder' });
  await expect(holding).toBeVisible({ timeout: 20_000 });
  await expect(holding).toContainText('on its own branch');
  await shot(page, page.locator('body'), 'turns-3-holding');

  // 4. The next waits in line, and says who has it; nothing runs until it gets it.
  await sidebar(page).getByRole('button', { name: 'bob-api', exact: true }).first().click();
  await expect(page.getByText(/In the main folder · waits for add-health-check/)).toBeVisible();
  await composer(page).first().fill('rate-limit the login endpoint');
  await page.getByRole('button', { name: /Start Task/ }).click();
  const waiting = page.getByRole('note', { name: 'Waiting for the main folder' });
  await expect(waiting).toBeVisible({ timeout: 20_000 });
  await expect(waiting).toContainText('this task is next');
  await expect(waiting.getByRole('button', { name: 'Take It Now' })).toBeVisible();
  await expect(page.getByText('Agent working')).toHaveCount(0);
  await expect(page.getByText(/is starting…/)).toHaveCount(0);
  await shot(page, page.locator('body'), 'turns-4-waiting');

  // 5. The first gives it back once its agent is done: the main folder is yours again.
  await sidebar(page).getByRole('button', { name: 'add-health-check', exact: true }).first().click();
  const back = page.getByRole('note', { name: 'Has the main folder' }).getByRole('button', { name: 'Give It Back' });
  await expect(back).toBeEnabled({ timeout: 30_000 });
  await back.click();
  await expect(page.getByRole('note', { name: 'Waiting for the main folder' })).toBeVisible({ timeout: 20_000 });
  await shot(page, page.locator('body'), 'turns-5-given-back');
});
