import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { termText } from './helpers.js';

/** What the page asked the browser to open (lib/system.ts's openExternal, outside the app: window.open). */
async function recordOpens(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __opened: string[] };
    w.__opened = [];
    window.open = ((url?: string | URL) => (w.__opened.push(String(url)), null)) as typeof window.open;
  });
}
const opened = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);

/** ⌘ on a Mac, Ctrl elsewhere: the key other apps open a link with. */
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

/**
 * Where on the page the line `text` starts, on the line the program wrote (the whole line, not the
 * one typed). Terminals draw with the GPU, so the place comes from the terminal's own buffer.
 */
const cellOf = (scope: Locator, text: string): Promise<[number, number]> =>
  scope.locator('.xterm').evaluate((el, text) => {
    type T = { element?: Element; rows: number; cols: number; buffer: { active: { viewportY: number; length: number; getLine: (y: number) => { translateToString: (trim: boolean) => string } | undefined } } };
    const t = Object.values((window as unknown as { __belugaTerms: Record<string, T> }).__belugaTerms).find((x) => x.element === el)!;
    const buf = t.buffer.active;
    let y = buf.length - 1;
    while (y >= 0 && buf.getLine(y)?.translateToString(true) !== text) y--;
    const box = el.querySelector('.xterm-screen')!.getBoundingClientRect();
    const cell = { w: box.width / t.cols, h: box.height / t.rows };
    return [box.left + cell.w * 3.5, box.top + cell.h * (y - buf.viewportY + 0.5)] as [number, number];
  }, text);

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)');

test('a link in a message opens on a plain click and on a Ctrl/⌘-click', async ({ page }) => {
  await recordOpens(page);
  await page.goto('/');
  // "Your Mac", or "Your Windows" there.
  await sidebar(page).getByRole('button', { name: /^Your (Mac|Windows|Linux)/ }).first().click();
  await composer(page).fill('[plain one](https://example.com/plain) and [modified one](https://example.com/modified)');
  await composer(page).press('Enter');

  await page.getByRole('link', { name: 'plain one' }).first().click();
  await expect.poll(() => opened(page)).toEqual(['https://example.com/plain']);
  await page.getByRole('link', { name: 'modified one' }).first().click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(() => opened(page)).toEqual(['https://example.com/plain', 'https://example.com/modified']);
});

test('a link in a task’s text opens on a plain click and on a Ctrl/⌘-click', async ({ page }) => {
  await recordOpens(page);
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
  await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Tasks' }).click();
  await page.getByRole('tablist', { name: 'Show' }).getByRole('tab', { name: /^All/ }).click();
  await page.getByRole('tablist', { name: 'Display' }).getByRole('tab', { name: 'Board' }).click();
  const column = page.getByRole('list', { name: 'Board' }).getByRole('listitem', { name: /^Backlog/ });
  await column.getByRole('button', { name: 'New Task in Backlog' }).click();
  const sheet = page.getByRole('dialog', { name: 'New Task' });
  await sheet.getByRole('textbox', { name: 'Describe the task' }).fill('link the release notes');
  await sheet.getByRole('button', { name: 'Create Task' }).click();
  await column.getByRole('button', { name: /link the release notes/ }).click();
  const goal = page.getByRole('region', { name: 'Goal' });
  await expect(goal).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Edit Goal' }).click();
  await goal.getByRole('textbox', { name: 'Goal' }).fill('See [the notes](https://example.com/notes) and [the plan](https://example.com/plan).');
  await goal.getByRole('button', { name: 'Save' }).click();

  await goal.getByRole('link', { name: 'the notes' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://example.com/notes']);
  await goal.getByRole('link', { name: 'the plan' }).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(() => opened(page)).toEqual(['https://example.com/notes', 'https://example.com/plan']);
});

test('a link in a terminal opens on a plain click and on a Ctrl/⌘-click', async ({ page }) => {
  await recordOpens(page);
  await page.goto('/');
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  await expect(sidebar(page).getByRole('button', { name: 'bob-api' }).first()).toBeVisible();
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /add-auth/);
  await page.keyboard.press('ControlOrMeta+J');
  const term = page.getByRole('complementary', { name: 'Panel' }).getByRole('region', { name: 'Terminal' });
  const start = term.getByRole('button', { name: 'Start Shell' });
  if (await start.isVisible()) await start.click();
  await expect(term.locator('.xterm')).toBeVisible();
  await term.locator('.xterm').click();
  // A long folder path makes the prompt several rows: start from an empty screen, so the two links never depend on how long the temp folder's path is on this computer.
  await page.keyboard.type('clear\n');
  await page.keyboard.type('echo https://example.com/one\n');
  await page.keyboard.type('echo https://example.com/two\n');
  await expect.poll(() => termText(term), { timeout: 15_000 }).toMatch(/^https:\/\/example\.com\/two\s*$/m);

  await page.mouse.click(...(await cellOf(term, 'https://example.com/one')));
  await expect.poll(() => opened(page)).toEqual(['https://example.com/one']);
  // Back to plain, then the other link with the modifier held.
  await page.keyboard.down(mod);
  await page.mouse.click(...(await cellOf(term, 'https://example.com/two')));
  await page.keyboard.up(mod);
  await expect.poll(() => opened(page)).toEqual(['https://example.com/one', 'https://example.com/two']);
});
