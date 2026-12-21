import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { termText } from './helpers.js';

/** Select text in a terminal: Add to Chat puts it over the message box as a chip that shows the lines on hover (BLG-1236). */

const SHOTS = process.env.E2E_SHOTS ?? path.join(import.meta.dirname, '../../../.beluga/scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

test('a terminal selection waits as a chip and goes with the message', async ({ page }) => {
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await page.keyboard.press('Meta+J');
  const term = page.getByRole('complementary', { name: 'Panel' }).getByRole('region', { name: 'Terminal' });
  await expect(term).toBeVisible();
  await term.locator('.xterm').click();
  await page.keyboard.type("clear; printf 'FAIL tests/auth.test.ts\\n  TypeError: token is undefined\\n    at verify (src/auth.ts:42:9)\\n'\n");
  await expect.poll(() => termText(term), { timeout: 15_000 }).toContain('at verify');

  // Drag across the three lines of the error.
  const screen = (await term.locator('.xterm-screen').boundingBox())!;
  const rows = await page.evaluate(() => Object.values((window as unknown as { __belugaTerms: Record<string, { element?: Element; rows: number }> }).__belugaTerms).find((t) => t.element?.closest('[aria-label="Terminal"]'))!.rows);
  const rowH = screen.height / rows;
  const lines = await termText(term);
  const first = lines.split('\n').findIndex((l) => l.startsWith('FAIL'));
  const top = screen.y + rowH * (first + 0.5);
  await page.mouse.move(screen.x + 2, top);
  await page.mouse.down();
  await page.mouse.move(screen.x + 300, top + rowH * 2, { steps: 8 });
  await page.mouse.up();

  const bar = page.getByRole('toolbar', { name: 'Selected text' });
  await expect(bar.getByRole('button', { name: 'Add to Chat' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-01-bar.png') });

  await bar.getByRole('button', { name: 'Add to Chat' }).click();
  await expect(bar).toBeHidden();
  // A chip over the box, not words in it.
  const chip = page.getByRole('list', { name: 'Files to send' }).getByRole('listitem').filter({ hasText: 'Terminal · 3 lines' });
  await expect(chip).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await composer(page).pressSequentially('why does this fail?');

  // Hover shows the lines it holds.
  await chip.hover();
  const peek = page.getByRole('tooltip', { name: 'Terminal · 3 lines' });
  await expect(peek).toContainText('TypeError: token is undefined');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-02-chip.png') });

  // Sent: the lines go with the message as a code block.
  await page.mouse.move(10, 10);
  await expect(peek).toBeHidden();
  await composer(page).press('Enter');
  await expect(chip).toBeHidden();
  const sent = page.locator('[data-mine="true"]').filter({ hasText: 'why does this fail?' }).last();
  await expect(sent).toContainText('at verify (src/auth.ts:42:9)');
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-03-sent.png') });
});

test('a long text chip shows only its start on hover, and says how much more there is', async ({ page }) => {
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  // 2,000 lines pasted: a chip that goes as a file, its hover cut short.
  const text = Array.from({ length: 2000 }, (_, i) => `log line ${i + 1}: request handled in ${i % 97} ms`).join('\n');
  await composer(page).evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  const chip = page.getByRole('list', { name: 'Files to send' }).getByRole('listitem').first();
  await expect(chip).toContainText('2,000 lines');
  // Kept as a file first: the kept chip is drawn anew, so a hover from before would see its peek go.
  await expect(chip).toHaveAttribute('aria-busy', 'false');
  await chip.hover();
  const peek = page.getByRole('tooltip');
  await expect(peek).toContainText('log line 1:');
  await expect(peek).toContainText('1,600 more lines, all sent with the message');
  await expect(peek).not.toContainText('log line 401:');
  const box = (await peek.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(330);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, 'term-add-04-long.png') });
});
