import { expect, test, type Page } from './fixtures.js';

/**
 * Chats side by side (BLG-1498): open one beside another, each live with its own message box; the
 * focused one is the window's page (the toolbar follows it); closing one goes back to one chat.
 * SPLIT_SHOTS=1 saves screenshots of each step (for a look by eye).
 */
const SHOTS = process.env.SPLIT_SHOTS ? '../../.beluga/scratch/split' : undefined;
// A film of the motion (SPLIT_VIDEO=1): a row dragged in, a double-click, a pane closing.
const FILM = Boolean(process.env.SPLIT_VIDEO);
test.use({ video: FILM ? { mode: 'on', size: { width: 1440, height: 900 } } : 'off' });
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panes = (page: Page) => page.locator('[data-chat-pane]');
const title = (page: Page) => page.locator('header').first();

test('chats side by side: open beside, focus, type, close', async ({ page }) => {
  if (SHOTS) test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page).getByRole('button', { name: /^(Show what's in|Fold) bob-api$/ }).first()).toBeVisible();
  const unfold = sidebar(page).getByRole('button', { name: `Show what's in bob-api` }).first();
  if (await unfold.isVisible()) await unfold.click();
  await sidebar(page).getByText('add-auth', { exact: true }).click();
  await expect(panes(page)).toHaveCount(0);

  // The toolbar's Split: ⌘K's list, its chats opening beside.
  await page.getByRole('button', { name: 'Open a chat beside this one' }).click();
  await expect(page.getByPlaceholder('Open a chat beside this one…')).toBeFocused();
  await shot(page, '01-picker');
  await page.keyboard.type('deploys');
  await page.keyboard.press('Enter');
  await expect(panes(page)).toHaveCount(2);
  // The new one has the focus: the window's page (the toolbar says so).
  await expect(panes(page).nth(1)).toHaveAttribute('data-pane-focus', 'true');
  await expect(title(page)).toContainText('How do deploys work?');
  await shot(page, '02-split');

  // A click in the other gives it the focus; each has its own message box.
  const left = panes(page).nth(0).getByRole('textbox', { name: 'Tell Claude what to do in add-auth' });
  await left.click();
  await expect(panes(page).nth(0)).toHaveAttribute('data-pane-focus', 'true');
  await expect(title(page)).toContainText('add-auth');
  await left.fill('only here');
  await expect(panes(page).nth(1).locator('textarea:not(.xterm-helper-textarea)').first()).toHaveValue('');
  await shot(page, '03-focus-left');

  // Full Screen: no sidebar, no toolbar; and back.
  await page.keyboard.press('Shift+Meta+Enter');
  await expect(sidebar(page)).toBeHidden();
  await shot(page, '04-full');
  await page.getByRole('button', { name: 'Exit Full Screen' }).click();
  await expect(sidebar(page)).toBeVisible();

  // Close the focused one: the other is the page again, alone.
  await panes(page).nth(0).getByRole('button', { name: /^Close add-auth here/ }).click();
  await expect(panes(page)).toHaveCount(0);
  await expect(title(page)).toContainText('How do deploys work?');

  // A double-click on a row: the chat that was there stays, the row's opens beside it.
  await sidebar(page).getByText('add-auth', { exact: true }).dblclick();
  await expect(panes(page)).toHaveCount(2);
  await expect(panes(page).nth(0)).toContainText('How do deploys work?');
  await expect(panes(page).nth(1)).toHaveAttribute('data-pane-focus', 'true');
  await panes(page).nth(1).getByRole('button', { name: /^Close add-auth here/ }).click();
  await expect(panes(page)).toHaveCount(0);

  if (!SHOTS) return;
  // ⌥-click a row: beside.
  await sidebar(page).getByText('add-auth', { exact: true }).click({ modifiers: ['Alt'] });
  await expect(panes(page)).toHaveCount(2);
  await shot(page, '05-alt-click');
  await panes(page).nth(1).getByRole('button', { name: /^Close/ }).click();
  // A row dragged to the center's right edge.
  const row = sidebar(page).getByText('webhook-retries', { exact: true }).first();
  const box = (await row.boundingBox())!;
  const center = (await page.locator('[data-region="center"]').boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 20 + ((center.x + center.width - 40 - box.x - 20) * i) / 12, box.y + 200 * (i / 12));
  await page.waitForTimeout(200);
  await shot(page, '06-drag-edge');
  await page.mouse.up();
  await expect(panes(page)).toHaveCount(2);
  await shot(page, '07-dropped');
  // Both live: a message in each, answered side by side.
  await panes(page).nth(0).locator('textarea:not(.xterm-helper-textarea)').first().fill('Explain how this project is organized');
  await panes(page).nth(0).locator('textarea:not(.xterm-helper-textarea)').first().press('Enter');
  await panes(page).nth(1).locator('textarea:not(.xterm-helper-textarea)').first().fill('Add rate limiting to the login endpoint and write tests');
  await panes(page).nth(1).locator('textarea:not(.xterm-helper-textarea)').first().press('Enter');
  await page.waitForTimeout(4000);
  await shot(page, '08-live');
  // Another chat alone: the split waits (its row at the sidebar's top).
  const landing = sidebar(page).getByRole('button', { name: `Show what's in landing` }).first();
  if (await landing.isVisible()) await landing.click();
  await sidebar(page).getByText('new-hero', { exact: true }).first().click();
  await expect(panes(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  await shot(page, '14-alone-split-waits');
  // Two projects side by side: each pane wears its own; the split before waits too.
  await sidebar(page).getByText('add-auth', { exact: true }).click({ modifiers: ['Alt'] });
  await expect(panes(page)).toHaveCount(2);
  await page.waitForTimeout(900);
  await shot(page, '13-two-projects');
  // Back to a chat of the first split: the whole split again.
  await sidebar(page).getByText('webhook-retries', { exact: true }).first().click();
  await expect(panes(page)).toHaveCount(2);
  await page.waitForTimeout(600);
  await shot(page, '15-back-together');
  // The sidebar's selection: ⌘-click two rows, then Actions.
  await sidebar(page).getByText('add-auth', { exact: true }).click({ modifiers: ['Meta'] });
  await sidebar(page).getByText('How do deploys work?', { exact: true }).click({ modifiers: ['Meta'] });
  await page.getByRole('button', { name: 'Actions for the selection' }).click();
  await page.waitForTimeout(400);
  await shot(page, '11-selection-actions');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await sidebar(page).getByText('add-auth', { exact: true }).click({ button: 'right' });
  await page.waitForTimeout(400);
  await shot(page, '12-row-menu');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(500);
  await shot(page, '09-live-dark');
  await page.keyboard.press('Shift+Meta+Enter');
  await page.waitForTimeout(800);
  await shot(page, '10-full-dark');
});

test('film: chats coming in and going out', async ({ page }) => {
  test.skip(!FILM, 'Only to film the motion (SPLIT_VIDEO=1)');
  test.setTimeout(120_000);
  await page.goto('/');
  await expect(sidebar(page).getByRole('button', { name: /^(Show what's in|Fold) bob-api$/ }).first()).toBeVisible();
  const unfold = sidebar(page).getByRole('button', { name: `Show what's in bob-api` }).first();
  if (await unfold.isVisible()) await unfold.click();
  await sidebar(page).getByText('add-auth', { exact: true }).click();
  // Room for three: the panel put away.
  await page.getByRole('button', { name: 'Hide the panel' }).click();
  await page.waitForTimeout(900);
  // A worktree's row, carried slowly to the right edge, and dropped.
  const row = sidebar(page).getByText('webhook-retries', { exact: true }).first();
  const box = (await row.boundingBox())!;
  const center = (await page.locator('[data-region="center"]').boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  const to = { x: center.x + center.width - 70, y: center.y + center.height * 0.42 };
  for (let i = 1; i <= 40; i++) {
    const t = i / 40;
    const ease = 1 - (1 - t) ** 3;
    await page.mouse.move(box.x + 30 + (to.x - box.x - 30) * ease, box.y + box.height / 2 + (to.y - box.y - box.height / 2) * ease);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.waitForTimeout(1400);
  // A double-click: beside too.
  await sidebar(page).getByText('How do deploys work?', { exact: true }).dblclick();
  await page.waitForTimeout(1500);
  // The focus moves with a click (the toolbar and its rail follow), and back.
  await panes(page).nth(0).click({ position: { x: 160, y: 300 } });
  await page.waitForTimeout(1100);
  await panes(page).nth(2).click({ position: { x: 160, y: 300 } });
  await page.waitForTimeout(1100);
  await panes(page).nth(1).click({ position: { x: 160, y: 300 } });
  await page.waitForTimeout(1100);
  // One closes: it shrinks away, the others take its room.
  await panes(page).nth(1).locator('header').hover();
  await page.waitForTimeout(400);
  await panes(page).nth(1).getByRole('button', { name: /^Close/ }).click();
  await page.waitForTimeout(1400);
});
