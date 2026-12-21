import { expect, test, type Page } from './fixtures.js';

/**
 * Windows draws its own window buttons at the top right, over the panel's top row. A tab
 * opened by a key, in a narrow panel that slides in for it, shows whole and stays clear of them.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const panel = (page: Page) => page.getByRole('complementary', { name: 'Panel' });
const tab = (page: Page, name: string) => panel(page).getByRole('tab', { name, exact: true });
// 120: Windows' own buttons; 0: a Mac or Linux, where the tab you're on still scrolls into view.
for (const BUTTONS_W of [120, 0]) {
  test(`Info opened by its key in a narrow, closed panel shows whole, clear of ${BUTTONS_W}px of window buttons`, async ({ page }) => {
    await page.goto('/');
    await expect(sidebar(page)).toBeVisible();
    // The window's buttons take their room at the top right, as in the app on Windows.
    await page.evaluate((w) => document.documentElement.style.setProperty('--window-controls-w', `${w}px`), BUTTONS_W);
    const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
    if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
    await row.click();
    await expect(tab(page, 'Changes')).toBeVisible();
    // A narrow panel (360px): at that width, Info used to land under the buttons.
    const edge = page.getByRole('separator', { name: 'Resize the panel' });
    const box = (await edge.boundingBox())!;
    await page.mouse.move(box.x + 1, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(1080, box.y + 300, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('ControlOrMeta+Alt+3');
    await expect(tab(page, 'Files')).toHaveAttribute('aria-selected', 'true');
    // Closed, then Info's key opens it: the panel slides in with Info picked.
    await page.keyboard.press('ControlOrMeta+Alt+0');
    await expect(panel(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Alt+4');
    const info = tab(page, 'Info');
    await expect(info).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() =>
        info.evaluate((el, w) => {
          const r = el.getBoundingClientRect();
          const strip = el.closest('.dv-tabs-container')!.getBoundingClientRect();
          return r.left >= strip.left - 1 && r.right <= strip.right + 1 && r.right <= window.innerWidth - w + 1;
        }, BUTTONS_W),
      )
      .toBe(true);
  });
}
