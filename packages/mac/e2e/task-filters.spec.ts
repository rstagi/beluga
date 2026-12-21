import { expect, test, type Page } from './fixtures.js';

/** Tasks by label (only bugs, only features), quieter list rows, and what a task waits on up with its properties (BLG-1205). */

const SHOTS = process.env.TASK_FILTER_SHOTS;

async function openTasks(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'bob-api', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('Go to Tasks');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tablist', { name: 'Show' })).toBeVisible();
  await page.getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: /^All/ }).click();
}

test('the Labels filter shows only the tasks with the labels picked, and is kept', async ({ page }) => {
  await openTasks(page);
  const list = page.getByRole('grid', { name: 'Tasks' });
  await expect(list.getByRole('row', { name: /Rate-limit the login endpoint/ })).toBeVisible();
  // A row's labels are their icons alone (the name on hover).
  await expect(list.getByRole('row', { name: /Rate-limit the login endpoint/ }).getByText('Security', { exact: true })).toHaveCount(0);
  if (SHOTS) {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/01-list-quiet.png` });
  }

  // Every label starts ticked: unticking one hides its tasks, ticking it again brings them back.
  await page.getByRole('button', { name: 'Labels: All labels' }).click();
  await expect(page.getByRole('menuitem', { name: /^Bug/ })).toHaveAttribute('data-checked', 'true');
  await page.getByRole('menuitem', { name: /^Bug/ }).click();
  await expect(page.getByRole('button', { name: 'Labels: All but Bug' })).toBeVisible();
  await expect(list.getByRole('row', { name: /Idempotent webhook retries/ })).toHaveCount(0);
  await expect(list.getByRole('row', { name: /Rate-limit the login endpoint/ })).toBeVisible();
  await page.getByRole('menuitem', { name: /^Bug/ }).click();
  await expect(page.getByRole('button', { name: 'Labels: All labels' })).toBeVisible();
  // Only This leaves that one label ticked.
  await page.getByRole('menuitem', { name: /^Bug/ }).hover();
  await page.getByRole('button', { name: 'Only This: Bug' }).click();
  if (SHOTS) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/02-labels-menu.png` });
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Labels: Bug' })).toBeVisible();
  await expect(list.getByRole('row', { name: /Idempotent webhook retries/ })).toBeVisible();
  await expect(list.getByRole('row', { name: /Rate-limit the login endpoint/ })).toHaveCount(0);
  if (SHOTS) {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/03-only-bugs.png` });
  }

  // Kept: the page opens on bugs again.
  await openTasks(page);
  await expect(page.getByRole('button', { name: 'Labels: Bug' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Labels: Bug' }).click();
  await page.getByRole('menuitem', { name: 'All Labels', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Labels: All labels' })).toBeVisible();
});

test('a task shows what it waits on with its properties, and a blocker opens on a click', async ({ page }) => {
  await openTasks(page);
  const epic = page.getByRole('row', { name: /Payments API v1/ });
  await epic.getByRole('button', { name: /^Show its/ }).click();
  await page.getByRole('row', { name: /Refund endpoint/ }).click();
  const props = page.getByRole('complementary', { name: 'Properties' });
  await expect(props.getByText('Blocked By')).toBeVisible();
  await expect(props.getByRole('button', { name: /BOB-3 Add auth to the payment routes/ })).toBeVisible();
  await expect(props.getByRole('button', { name: /BOB-4 Idempotent webhook retries/ })).toBeVisible();
  if (SHOTS) {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/04-blocked-by.png` });
  }
  await props.getByRole('button', { name: /BOB-3 Add auth to the payment routes/ }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Add auth to the payment routes');
});
