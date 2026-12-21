import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * One you on every device (BLG-1351), against the demo's one-you scene (src/demo.ts seedDemoOneYou,
 * src/machines/demo.ts): this Beluga was copied from Kayra’s iMac, your MacBook Air is a peer that
 * asked for a worktree here, and the build-box is offline with a message waiting for it. Each surface
 * is opened, its main action done, and shot in light and dark into .beluga/scratch/one-you/.
 * Settings › Account and the signed-out screen are walked by account.spec.ts.
 */

test.use({ demoScene: 'one-you' });

const SHOTS = path.join(import.meta.dirname, '../../../.beluga/scratch/one-you');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

/** The worktree the MacBook Air asked for, in bob-api: unfolded when the project is folded. */
async function askedRow(page: Page) {
  const row = sidebar(page).getByText('fix-login-redirect').first();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  return row;
}
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
const composer = (page: Page) => page.locator('main textarea:not(.xterm-helper-textarea)');

/** The page as it is now, in light and in dark. */
async function both(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(300);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The tests share one daemon: the first one answered the copy sheet; answer it here only if it still asks. */
async function settleCopy(page: Page): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  const sheet = page.getByTestId('copy-sheet');
  await page.waitForTimeout(500);
  if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Make It One of My Devices' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
}

test('the copy sheet asks once, and Make It One of My Devices makes this Beluga one of your devices', async ({ page }) => {
  await page.goto('/');
  const sheet = page.getByTestId('copy-sheet');
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await expect(sheet.getByText('This Beluga was copied from Kayra’s iMac')).toBeVisible();
  await expect(sheet.getByText(/never a second you/)).toBeVisible();
  await both(page, 'copy-sheet');
  await sheet.getByRole('button', { name: 'Make It One of My Devices' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await both(page, 'copy-made-mine');
});

test('Your Computers lists your MacBook Air as a peer beside your computers', async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  await settleCopy(page);
  await page.keyboard.press('Meta+,');
  const pane = settings(page);
  await pane.getByRole('button', { name: 'Your Computers', exact: true }).click();
  const air = pane.locator('[data-machine="de30a1c0ffee0003"]');
  await expect(air.getByText('MacBook Air', { exact: true }).first()).toBeVisible();
  await expect(pane.locator('[data-machine="de30a1c0ffee0002"]')).toBeVisible();
  await air.scrollIntoViewIfNeeded();
  await both(page, 'your-computers-peer');
  // Its main action: new work runs on the peer from here.
  await expect(pane.getByText('Run New Work On', { exact: true })).toBeVisible();
});

test('work your MacBook Air asked for is in its project with a laptop mark, watch-only until Take Over Here', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await settleCopy(page);
  const row = await askedRow(page);
  await expect(sidebar(page).getByLabel('For MacBook Air')).toBeVisible({ timeout: 30_000 });
  await both(page, 'for-other-devices');
  await row.click();
  const strip = page.getByRole('status', { name: 'Work for MacBook Air' });
  await expect(strip).toContainText('MacBook Air asked for this');
  await expect(composer(page)).toHaveCount(0);
  await both(page, 'asked-watching');
  await strip.getByRole('button', { name: 'Take Over Here' }).click();
  await expect(strip).toHaveCount(0);
  await expect(composer(page).last()).toBeVisible();
  await both(page, 'asked-taken-over');
});

test('a message for the build-box, offline now, waits above its box, and Cancel takes it back', async ({ page }) => {
  await page.goto('/');
  await settleCopy(page);
  // Its conversation, open from its project, tagged with the computer.
  const remote = sidebar(page).getByRole('button', { name: 'webhook-retries on build-box' });
  if (!(await remote.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await remote.click();
  await expect(page.getByTitle('Runs on build-box')).toBeVisible();
  // The build-box goes to sleep meanwhile (the demo reads this file in its home).
  writeFileSync(path.join(process.env.BELUGA_HOME!, 'demo-offline'), '');
  const waiting = page.getByTestId('waiting-to-send');
  await expect(waiting).toBeVisible({ timeout: 20_000 });
  await expect(waiting).toContainText('Also retry when the webhook answers 503.');
  await expect(waiting).toContainText(/build-box/);
  await both(page, 'waiting-for-offline');
  await waiting.getByRole('button', { name: 'Cancel' }).click();
  await expect(waiting).toHaveCount(0);
});

test('Runs on in a started worktree lists the sleeping build-box; Send wakes it, and keeps the message when it does not answer (BLG-1431)', async ({ page }) => {
  test.setTimeout(90_000);
  writeFileSync(path.join(process.env.BELUGA_HOME!, 'demo-offline'), '');
  await page.goto('/');
  await settleCopy(page);
  if (!(await sidebar(page).getByRole('button', { name: 'add-auth', exact: true }).isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await sidebar(page).getByRole('button', { name: 'add-auth', exact: true }).click();
  await page.getByRole('button', { name: /^Runs on / }).first().click();
  const menu = page.getByRole('menu', { name: 'Runs on' });
  const box = menu.getByRole('menuitem', { name: 'build-box: Asleep · woken when you send' });
  await expect(box).toBeVisible({ timeout: 20_000 });
  await both(page, 'switch-asleep-listed');
  await box.click();
  await composer(page).last().fill('Carry on there.');
  await composer(page).last().press('Enter');
  await expect(page.getByRole('button', { name: /^Moving to build-box/ })).toBeVisible();
  await both(page, 'switch-waking');
  const stays = page.getByRole('button', { name: /^Stays on .*build-box/ });
  await expect(stays).toBeVisible({ timeout: 45_000 });
  await expect(composer(page).last()).toHaveValue('Carry on there.');
  await both(page, 'switch-no-answer');
});
